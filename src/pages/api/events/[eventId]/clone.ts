// Next.js API route support: https://nextjs.org/docs/api-routes/introduction
import { canHost } from "@/lib/event-hosts"
import { generateRandomId, sendResponse } from "@Jetzy/lib/helpers"
import { ResCode } from "@Jetzy/lib/responseCodes"
import type { NextApiRequest, NextApiResponse } from "next"
import { Events } from "@/models/events"
import { ensureDbConnected } from "@/configs/database"
import { getServerSession } from "next-auth"
import { authOptions } from "../../auth/[...nextauth]"
import Stripe from "stripe"
import { ticketMemberships, ticketMembershipFreeMonths, ticketMembershipFreePeriod } from "@/lib/premium-bundle"
import { ticketQuantityLimit } from "@/lib/ticket-quantity"
import { ticketBidFields } from "@/lib/ticket-bid"
import { buildUniqueSlug } from "@/lib/event-slug"
import { seedDefaultReferralCodes } from "@/lib/default-referral-codes"
import { Types } from "mongoose"

// create stripe instance
const stripe = new Stripe(process.env.NEXT_STRIPE_SECRET_KEY as string)

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
	// POST only. A route with no method check answers a GET, and NextAuth's session cookie is
	// SameSite=Lax, which a top-level navigation carries — so the bare URL was a working
	// "create an event" link that a signed-in admin could fire by clicking it in an email. Same
	// lesson as `delete.ts`, which was a working delete link for the same reason.
	if (req.method !== "POST") {
		return sendResponse(res, null, "Method not allowed", false, ResCode.METHOD_NOT_ALLOWED)
	}

	await ensureDbConnected()
	const session = await getServerSession(req, res, authOptions)

	try {
		// make sure user is logged-in before cloning events
		if (!session) return sendResponse(res, null, "You need to be logged in to perform this action.", false, ResCode.UNAUTHORIZED)

		// Get the event id from the request
		const { eventId } = req.query
		// A malformed id is a 400, not the CastError 500 `findById` used to throw.
		if (!eventId || typeof eventId !== "string" || !Types.ObjectId.isValid(eventId)) {
			return sendResponse(res, null, "Valid event ID is required", false, ResCode.BAD_REQUEST)
		}

		// Find the source event. `$ne: true` and never `isDeleted: false` — rows written to this
		// shared collection by the mobile app may carry no such field at all.
		const source = await Events.findOne({ _id: new Types.ObjectId(eventId), isDeleted: { $ne: true } }).select("+coHostRoles")
		if (!source) return sendResponse(res, null, "Event not found", false, ResCode.NOT_FOUND)

		// Ownership check — admin can clone any event, user can only clone their own
		const userRole = (session.user as any)?.role
		const isAdmin = userRole === "admin" || userRole === "super admin"
		const userId = (session.user as any)?._id?.toString()
		if (!isAdmin && !canHost(source, (session as any)?.user, "details")) {
			return sendResponse(res, null, "Forbidden. You can only clone your own events.", false, ResCode.FORBIDDEN)
		}

		// Tickets need fresh stripe prices — products can't be shared across events safely
		const sourceTickets = source.tickets ?? []
		const stripeProducts = await Promise.all(
			sourceTickets.map((ticket) =>
				stripe.prices.create({
					unit_amount: Math.round(Number(ticket.price) * 100),
					currency: "usd",
					product_data: { name: ticket.name },
				}),
			),
		)

		// Through buildUniqueSlug so the random id can't land on a slug that's already
		// spoken for — including a retired one that still holds a live redirect.
		const cloneSlug = await buildUniqueSlug(Events, generateRandomId(10) as string)

		// Build the clone — copy content, reset anything booking/state related
		const newEvent = await Events.create({
			slug: cloneSlug,
			ownerId: userId,
			name: `Copy of ${source.name}`,
			location: source.location,
			venueName: source.venueName,
			// Arrival instructions. Dropped by the copy before this, so a cloned event sent guests
			// to the right address with no idea which door to use.
			entrance: source.entrance,
			coordinates: source.coordinates,
			desc: source.desc,
			// An active date poll is mutually exclusive with fixed dates — don't copy dates when the source has a live poll
			...(!source.datePoll?.isActive && source.startsOn ? { startsOn: source.startsOn, hasStartTime: source.hasStartTime } : {}),
			...(!source.datePoll?.isActive && source.endsOn ? { endsOn: source.endsOn, hasEndTime: source.hasEndTime } : {}),
			timezone: source.timezone,
			isPaid: source.isPaid,
			privacy: source.privacy,
			// Same rule as create.ts. Left to the schema default ("approved"), a clone of a public
			// event skipped admin review entirely — publishing it (update.ts) never re-triggers
			// pending. The clone is a draft, so the host's "submitted for review" email goes out
			// from update.ts when they publish it, not here.
			adminApprovalStatus: source.privacy === "private" ? "approved" : "pending",
			images: source.images,
			videos: source.videos,
			// `images` and `videos` cannot express order BETWEEN them — `mediaOrder` is what carries
			// the host's arrangement, so the three move as a unit. Copying the first two alone reset
			// the clone's banner to the legacy images-then-videos order.
			mediaOrder: source.mediaOrder,
			capacity: source.capacity,
			requireApproval: source.requireApproval,
			tickets: sourceTickets.map((ticket, index) => ({
				name: ticket.name,
				desc: ticket.desc,
				price: Number(ticket.price).toFixed(2),
				stripeProductId: stripeProducts[index].id,
				// Carry per-ticket approval overrides; unset stays unset so the clone inherits.
				...(ticket.requireApproval !== undefined ? { requireApproval: ticket.requireApproval } : {}),
				// Per-ticket capacity comes across as the host's intended cap. A clone starts with
				// nothing sold, so it is the limit — not the remainder — that should be copied.
				...(ticketQuantityLimit(ticket as any) !== null ? { quantity: ticketQuantityLimit(ticket as any) } : {}),
				// A bundled ticket stays bundled in the copy.
				memberships: ticketMemberships(ticket as any),
				// These two were silently dropped before, so a cloned annual ticket came back
				// monthly and a cloned gift of free months came back with none — the clone charged
				// a different amount from the ticket it was copied from.
				...(ticket.membershipInterval !== undefined ? { membershipInterval: ticket.membershipInterval } : {}),
				...(ticketMembershipFreeMonths(ticket as any) > 0
					? { membershipFreeMonths: ticketMembershipFreeMonths(ticket as any) }
					: {}),
				...(ticketMembershipFreePeriod(ticket as any).days
					? { membershipFreeDays: ticketMembershipFreePeriod(ticket as any).days }
					: {}),
				includesPremium: ticketMemberships(ticket as any).includes("premium"),
				// A ticket that takes bids still takes them in the copy (v1 min/max not carried).
				...((ticket as any).pricingMode === "bid" ? { pricingMode: "bid", ...ticketBidFields(ticket as any) } : {}),
			})),
			// Re-pointed below: a question scoped to tickets must name the CLONE's tickets.
			questions: source.questions,
			benefits: source.benefits,
			locationDisclosedAfterBooking: source.locationDisclosedAfterBooking,
			showOnMobile: source.showOnMobile,
			// Curation tag — badge + filter. ADMIN-ONLY, like create.ts: a host cloning an
			// event an admin tagged would otherwise mint a second Premium event nobody chose.
			premiumEvent: isAdmin ? source.premiumEvent ?? false : false,
			feedbackFormUrl: source.feedbackFormUrl,
			interests: source.interests,
			// reset votes on every poll option so the clone starts clean
			datePoll: source.datePoll?.isActive
				? {
						isActive: true,
						question: source.datePoll.question || "",
						...(typeof source.datePoll.pollOptionConfigurableByJoinees === "boolean"
							? { pollOptionConfigurableByJoinees: source.datePoll.pollOptionConfigurableByJoinees }
							: {}),
						options: (source.datePoll.options ?? []).map((opt) => ({
							id: opt.id,
							date: opt.date,
							time: opt.time,
							label: opt.label || "",
							votes: [],
						})),
				  }
				: undefined,
			// clones start as drafts so they can be reviewed before going live
			status: "draft",
		})

		if (!newEvent) return sendResponse(res, null, "Failed to clone event.", false, ResCode.INTERNAL_SERVER_ERROR)

		// Questions scoped to tickets named the SOURCE's ticket ids, which match nothing on the
		// clone. Re-point them by ticket position — the clone's tickets are built in the same order.
		const ticketIdMap = new Map<string, string>(
			sourceTickets.map((t: any, i: number) => [String(t._id), String((newEvent as any).tickets?.[i]?._id || "")]),
		)
		const scopedQuestions = ((newEvent as any).questions || []).some((q: any) => Array.isArray(q.ticketIds) && q.ticketIds.length > 0)
		if (scopedQuestions) {
			const questions = ((newEvent as any).questions || []).map((q: any) => {
				const plain = typeof q.toObject === "function" ? q.toObject() : { ...q }
				if (!Array.isArray(plain.ticketIds) || plain.ticketIds.length === 0) return plain
				const mapped = plain.ticketIds.map((id: string) => ticketIdMap.get(String(id))).filter(Boolean)
				// Every one of its tickets was gone on the source too: keep it asked for nothing.
				return { ...plain, ticketIds: mapped.length ? mapped : plain.ticketIds }
			})
			await Events.updateOne({ _id: newEvent._id }, { $set: { questions } })
		}

		// Create event tracker for the clone
		await newEvent.createEventTracker(source.capacity ?? 0)

		// A clone by an admin is a new admin-created event: it starts with JETZY-ME and 1M-OFF.
		if (isAdmin) await seedDefaultReferralCodes(newEvent._id, userId)

		return sendResponse(res, newEvent, "Event cloned successfully.", true, ResCode.CREATED)
	} catch (error: any) {
		console.log("Error:", error.message)
		return sendResponse(res, null, error.message, false, ResCode.INTERNAL_SERVER_ERROR)
	}
}
