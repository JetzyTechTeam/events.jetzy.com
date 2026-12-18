// Next.js API route support: https://nextjs.org/docs/api-routes/introduction
import { generateRandomId, sendResponse } from "@Jetzy/lib/helpers"
import { bidSuggestedProblem, ticketBidFields } from "@/lib/ticket-bid"
import { ResCode } from "@Jetzy/lib/responseCodes"
import type { NextApiRequest, NextApiResponse } from "next"
import { Events } from "@/models/events"
import { ensureDbConnected } from "@/configs/database"
import { getServerSession } from "next-auth"
import { authOptions } from "../auth/[...nextauth]"
import { CreateEventFormData } from "@/types"
import { DEFAULT_EVENT_IMAGE } from "@/types/const"
import { ticketQuantityLimit } from "@/lib/ticket-quantity"
import { ticketMemberships, ticketMembershipFreeMonths, ticketMembershipFreePeriod, MAX_MEMBERSHIP_FREE_MONTHS } from "@/lib/premium-bundle"
import { MAX_FREE_DAYS } from "@/lib/free-period"
import { buildUniqueSlug, slugifyFromName, validateEventSlug } from "@/lib/event-slug"
import { isBelowStripeMinimum, BELOW_MIN_PRICE_MESSAGE } from "@/lib/ticket-pricing"
import { isAdminRole, seedDefaultReferralCodes } from "@/lib/default-referral-codes"
import { mediaLimitRefusal } from "@/lib/event-media-limit"
import { isAwaitingAdminReview } from "@/lib/event-approval"
import { notifyOwnerEventSubmitted } from "@/lib/event-approval-notify"
import {
	BENEFITS_RAW_LIMIT,
	DATE_POLL_OPTION_LABEL_LIMIT,
	DATE_POLL_QUESTION_LIMIT,
	EVENT_DESC_LIMIT,
	EVENT_ENTRANCE_LIMIT,
	EVENT_ENTRANCE_WORD_LIMIT,
	EVENT_FIELD_MESSAGES,
	EVENT_LOCATION_LIMIT,
	EVENT_LOCATION_WORD_LIMIT,
	EVENT_TIMEZONE_LIMIT,
	EVENT_VENUE_NAME_LIMIT,
	benefitChipsWithinLimit,
	benefitCountWithinLimit,
	withinWordLimit,
} from "@/lib/event-field-limits"
import zod from "zod"
import Stripe from "stripe"
import dayjs from 'dayjs'
import utc from 'dayjs/plugin/utc'
import timezone from 'dayjs/plugin/timezone'

dayjs.extend(utc)
dayjs.extend(timezone)

// create validation schema

const datePollOptionSchema = zod.object({
	id: zod.string().min(1, EVENT_FIELD_MESSAGES.pollOptionNeedsId),
	date: zod.string().min(1, EVENT_FIELD_MESSAGES.pollOptionNeedsDate),
	time: zod.string().optional(),
	label: zod.string().max(DATE_POLL_OPTION_LABEL_LIMIT, EVENT_FIELD_MESSAGES.pollOptionLabelTooLong).optional(),
	votes: zod.array(zod.string()).optional(),
})

const schema = zod.object({
	startDate: zod.string().optional(),
	startTime: zod.string().optional(),
	endDate: zod.string().optional(),
	endTime: zod.string().optional(),
	name: zod.string().nonempty("Give your event a name."),
	// Host-chosen event URL. Blank/omitted derives one from the event name.
	slug: zod.string().optional(),
	// The real rule is WORDS; the character cap is only the paste backstop (see
	// event-field-limits.ts). A host writes directions here, with a map link in the middle.
	location: zod
		.string()
		.max(EVENT_LOCATION_LIMIT, EVENT_FIELD_MESSAGES.locationRawTooLong)
		.refine((v) => withinWordLimit(v, EVENT_LOCATION_WORD_LIMIT), EVENT_FIELD_MESSAGES.locationTooLong)
		.optional(),
	// The venue on its own, from the Places selection. The schema has always had the field;
	// nothing used to write it, which is why `event-helpers.ts` carries a hardcoded
	// event-id → venue map as a manual stand-in.
	venueName: zod.string().max(EVENT_VENUE_NAME_LIMIT, EVENT_FIELD_MESSAGES.venueNameTooLong).optional(),
	// Arrival instructions. Email-only; see the schema comment.
	entrance: zod
		.string()
		.max(EVENT_ENTRANCE_LIMIT, EVENT_FIELD_MESSAGES.entranceRawTooLong)
		.refine((v) => withinWordLimit(v, EVENT_ENTRANCE_WORD_LIMIT), EVENT_FIELD_MESSAGES.entranceTooLong)
		.optional(),
	// `null` is what the form sends once the host types the address by hand instead of picking
	// it — there is nothing to clear on a brand-new event, but the payload is the same shape.
	longitude: zod.number().nullable().optional(),
	latitude: zod.number().nullable().optional(),
	placeId: zod.string().nullable().optional(),
	// Real sentences, not zod's defaults — these surface straight to the host in a toast.
	// Kept identical to update.ts so the same mistake reads the same on both forms.
	capacity: zod.number().int(EVENT_FIELD_MESSAGES.capacityNotWhole).nonnegative(EVENT_FIELD_MESSAGES.capacityNegative),
	requireApproval: zod.boolean(),
	images: zod.array(
		zod.object({
			id: zod.string().nonempty(),
			file: zod.string().nonempty(),
		}),
	),
	videos: zod.array(
		zod.object({
			id: zod.string().nonempty(),
			file: zod.string().nonempty(),
		}),
	).optional(),
	// Banner order across images + videos (urls). See IEvent.mediaOrder.
	mediaOrder: zod.array(zod.string()).optional(),
	tickets: zod.array(
		zod.object({
			id: zod.string().nonempty(),
			title: zod.string().nonempty("Give this ticket a name."),
			// Free ($0) is fine; anything between a cent and 49c is not, because Stripe
			// refuses the charge and the host would only find out at a buyer's checkout.
			price: zod
				.number({ invalid_type_error: "Enter a price, or 0 to make this ticket free." })
				.nonnegative("Price can't be negative. Use 0 to make this ticket free.")
				.refine((p) => !isBelowStripeMinimum(p), BELOW_MIN_PRICE_MESSAGE),
			description: zod.string().optional(),
			// `.optional()` and never `.default(false)` — undefined must stay undefined so the
			// ticket inherits the event-level requireApproval.
			requireApproval: zod.boolean().optional(),
			// Per-ticket capacity. `undefined` = unlimited (what every ticket saved before this
			// field existed means), `0` = none available, `null` = clear an existing limit back
			// to unlimited. Nullable AND optional because those are three different answers —
			// unlike `membershipFreeMonths`, where 0 IS the "none" state.
			quantity: zod
				.number({ invalid_type_error: "Enter a whole number of tickets, or leave it blank for unlimited." })
				.int("Ticket quantity must be a whole number.")
				.min(0, "Ticket quantity can't be negative. Leave it blank for unlimited.")
				.nullable()
				.optional(),
			// Which memberships this ticket sells — Jetzy Premium, Full Concierge, or both.
			// Loosely typed then narrowed by `sanitizeMembershipKeys`, so an unknown key from an
			// older client is dropped rather than rejecting the whole event.
			memberships: zod.array(zod.string()).optional(),
			// Billing interval the bundled membership is sold at. Omitted means monthly, which is
			// what every ticket saved before annual existed resolves to.
			membershipInterval: zod.enum(["month", "year"]).optional(),
			// Free months of the bundled membership, given with no code typed. Same 0-12 range as
			// a referral code's `freeMembershipMonths` — the two are alternative sources of the
			// same gift and must not have different ceilings.
			membershipFreeMonths: zod.number().int().min(0).max(MAX_MEMBERSHIP_FREE_MONTHS).optional(),
			membershipFreeDays: zod.number().int().min(0).max(MAX_FREE_DAYS).optional(),
			/** @deprecated Superseded by `memberships`; still accepted from older clients. */
			includesPremium: zod.boolean().optional(),
			// Bid ticket ("name your price") — `src/lib/ticket-bid.ts`. Absent = unchanged / fixed.
			pricingMode: zod.enum(["bid", "fixed"]).optional(),
			bidMin: zod.number().optional(),
			bidMax: zod.number().optional(),
			// Optional, and `null` CLEARS it (absent = unchanged).
			bidSuggested: zod.number().nullable().optional(),
			bidShowSuggested: zod.boolean().optional(),
		}).superRefine((t, ctx) => {
			if (t.pricingMode !== "bid") return
			const problem = bidSuggestedProblem(t.bidSuggested)
			if (problem) ctx.addIssue({ code: zod.ZodIssueCode.custom, message: `"${t.title}": ${problem}`, path: ["bidSuggested"] })
		}),
	),
	isPaid: zod.boolean(),
	desc: zod.string().max(EVENT_DESC_LIMIT, EVENT_FIELD_MESSAGES.descTooLong).optional(),
	privacy: zod.enum(['public', 'private']).optional().default('public'),
	// The 23-char cap is PER CHIP, never for the whole stored value — `benefits` is ONE
	// comma-separated string, so a second chip used to make the event unsaveable.
	benefits: zod
		.string()
		.max(BENEFITS_RAW_LIMIT, EVENT_FIELD_MESSAGES.benefitsTooLong)
		.optional()
		.refine(benefitChipsWithinLimit, { message: EVENT_FIELD_MESSAGES.benefitTooLong })
		.refine(benefitCountWithinLimit, { message: EVENT_FIELD_MESSAGES.tooManyBenefits }),
	locationDisclosedAfterBooking: zod.boolean().optional(),
	showOnMobile: zod.boolean().optional().default(true),
	// Curation tag only — badge + filter. Not the deprecated `premium` below.
	premiumEvent: zod.boolean().optional(),
	// DEPRECATED — the "Premium Event" concept was retired. Still accepted so an older mobile
	// client posting them doesn't fail validation, but both are ignored.
	premium: zod.boolean().optional(),
	premiumMemberDiscountPercentage: zod.number().min(0).max(100).optional(),
	status: zod.enum(['draft', 'published']).optional().default('published'),
	interests: zod.array(zod.string()).optional().default([]),
	datePoll: zod.object({
		isActive: zod.boolean(),
		question: zod.string().max(DATE_POLL_QUESTION_LIMIT, EVENT_FIELD_MESSAGES.pollQuestionTooLong).optional(),
		options: zod.array(datePollOptionSchema),
		pollOptionConfigurableByJoinees: zod.boolean().optional(),
	}).optional(),
})

// create stripe instance
const stripe = new Stripe(process.env.NEXT_STRIPE_SECRET_KEY as string)

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
	await ensureDbConnected()
	const session = await getServerSession(req, res, authOptions)

	try {
		// make sure user is logged-in before creating events
		if (!session) return sendResponse(res, null, "You need to be logged in to create an event.", false, ResCode.UNAUTHORIZED)

		// get the request body
		const body = req?.body as { payload: string }
		const params: CreateEventFormData = JSON.parse(body.payload) as CreateEventFormData

		// validate the request body
		const data = schema.safeParse(params)
		if (!data.success) return sendResponse(res, data.error.errors, "Your request could not be complete, please check your input and try again.", false, ResCode.BAD_REQUEST)

		// Desctructure the request body
		let { startDate, startTime, endDate, endTime, name, slug: requestedSlug, location, venueName, entrance, longitude, latitude, placeId, capacity, requireApproval, images, videos, mediaOrder, tickets, isPaid, desc, privacy, timezone, showParticipants, benefits, locationDisclosedAfterBooking, showOnMobile, premiumEvent, datePoll, status, interests } = params

		// Banner media is capped for non-admin hosts. Enforced here as well as in the form
		// because the form's cap is an affordance — this route is reachable directly, and the
		// two arrays are counted together since that is what the banner shows.
		const mediaRefusal = mediaLimitRefusal({
			isAdmin: isAdminRole((session.user as any)?.role),
			nextCount: (images?.length ?? 0) + (videos?.length ?? 0),
		})
		if (mediaRefusal) return sendResponse(res, null, mediaRefusal, false, ResCode.BAD_REQUEST)

		// Resolve the event URL. A host-supplied slug is validated and made unique; a blank
		// one is derived from the event name, falling back to a random id when the name has
		// nothing usable in it (e.g. emoji only).
		let resolvedSlug: string
		if (requestedSlug && requestedSlug.trim()) {
			const check = validateEventSlug(requestedSlug)
			if (!check.ok) return sendResponse(res, null, check.reason, false, ResCode.BAD_REQUEST)
			resolvedSlug = await buildUniqueSlug(Events, check.slug)
		} else {
			const derived = slugifyFromName(name)
			// The random fallback goes through buildUniqueSlug too — it has to dodge retired
			// slugs as well as live ones, and those are no longer visible from the id alone.
			resolvedSlug = await buildUniqueSlug(Events, derived || (generateRandomId(10) as string))
		}

		// The "Premium Event" hosting gate is gone along with the member-discount model —
		// anyone may create any event. Membership is now sold per ticket instead.

		if (!tickets || tickets.length === 0) {
			tickets = [{
				id: generateRandomId(8),
				title: "General Admission",
				price: 0,
				description: "Free ticket for this event."
			}]
		}

		// Require Approval now works for paid tickets too (the card is authorized at checkout
		// and only captured on approval), so the old "force off when every ticket is paid"
		// rule has been removed. `requireApproval` is the event-level default; individual
		// tickets may override it.

		// The old "private Premium Events always require approval" rule is gone with the
		// Premium Event concept. It would also have collided head-on with bundled tickets,
		// which cannot require approval at all (no manual capture in subscription mode).

		const effectiveTimezone = timezone && timezone.trim() !== '' ? timezone : 'UTC'
		const extractedTimeZone = effectiveTimezone.split(') ')[1] || effectiveTimezone
		let start: Date | undefined
		let end: Date | undefined

		// An end time with no end date means the event ends that time on the start date (same-day end)
		const resolvedEndDate = endDate || (endTime ? startDate : undefined)

		// Time is optional — default to midnight when only a date is provided
		if (startDate) {
			start = dayjs.tz(`${startDate} ${startTime || '00:00'}`, 'YYYY-MM-DD HH:mm', extractedTimeZone).utc().toDate()
		}
		if (resolvedEndDate) {
			end = dayjs.tz(`${resolvedEndDate} ${endTime || '00:00'}`, 'YYYY-MM-DD HH:mm', extractedTimeZone).utc().toDate()
		}

		// An active date poll is mutually exclusive with fixed dates — poll wins, drop the dates
		const datePollActive = !!(datePoll?.isActive && datePoll.options.length > 0)
		if (datePollActive) {
			start = undefined
			end = undefined
		}

		// A date-only end spans the whole day — compare against end-of-day so a same-day
		// all-day event (both midnight) isn't wrongly rejected.
		const endForCompare = end && !endTime
			? dayjs.tz(`${resolvedEndDate} 00:00`, 'YYYY-MM-DD HH:mm', extractedTimeZone).endOf('day').utc().toDate()
			: end
		if (start && endForCompare && start >= endForCompare) return sendResponse(res, null, "Start date must be less than end date.", false, ResCode.BAD_REQUEST)

		// A ticket that takes bids keeps its normal price and its own approval flag (a bid is forced
		// to approval at checkout) and sells no membership (`src/lib/ticket-bid.ts`).
		tickets = tickets.map((t: any) =>
			t.pricingMode === "bid"
				? { ...t, memberships: [], includesPremium: false, membershipInterval: undefined, membershipFreeMonths: undefined, membershipFreeDays: undefined }
				: t,
		)

		// check if the event has tickets
		if (isPaid && tickets.length === 0) return sendResponse(res, null, "You need to add at least one ticket to a paid event.", false, ResCode.BAD_REQUEST)

		// If event is paid and has tickets, lets format the tickets and create stripe prices for each ticket
		const formattedTickets: Stripe.PriceCreateParams[] = tickets.map((ticket) => ({
			// Math.round, not `* 100` alone: 19.99 * 100 is 1998.9999999999998 in floating
			// point, and Stripe rejects a non-integer unit_amount. Matches clone.ts.
			unit_amount: Math.round(ticket.price * 100),
			currency: "usd",
			product_data: {
				name: ticket.title,
			},
		}))

		// create stripe products for each ticket
		const stripeProducts = await Promise.all(formattedTickets.map((ticket) => stripe.prices.create(ticket)))
		if (!stripeProducts) return sendResponse(res, null, "Failed to create event tickets.", false, ResCode.INTERNAL_SERVER_ERROR)

		// create event
		const newEvent = await Events.create({
			slug: resolvedSlug,
			ownerId: (session.user as any)._id,
			name,
			location,
			...(venueName ? { venueName } : {}),
			...(entrance ? { entrance } : {}),
			// Written only for a real dropdown pick. A typed address stores NO coordinates, which
			// is what tells every reader (`locationWasPicked`) not to offer a map link nobody chose.
			...(typeof longitude === "number" && typeof latitude === "number"
				? { coordinates: { long: longitude, lat: latitude, placeId: placeId || undefined } }
				: {}),
			desc: desc ?? "",
			...(start ? { startsOn: start } : {}),
			...(end ? { endsOn: end } : {}),
			hasStartTime: !!(start && startTime),
			hasEndTime: !!(end && endTime),
			isPaid,
			privacy,
			// Public events need admin review before they're publicly visible; private events are always auto-approved.
			adminApprovalStatus: privacy === "private" ? "approved" : "pending",
			images: images.length > 0 ? images.map((image) => image.file) : [DEFAULT_EVENT_IMAGE],
			videos: videos?.map((v) => v.file) ?? [],
			// Banner order the host arranged; absent means images-then-videos.
			...(mediaOrder !== undefined ? { mediaOrder } : {}),
			capacity,
			requireApproval,
			showParticipants,
			timezone: effectiveTimezone,
			tickets: tickets.map((ticket, index) => ({
				name: ticket.title,
				desc: ticket.description,
				price: ticket.price.toFixed(2),
				stripeProductId: stripeProducts[index].id,
				// Only persist an explicit override; leaving it unset means "inherit the event".
				...((ticket as any).requireApproval !== undefined ? { requireApproval: (ticket as any).requireApproval } : {}),
				// Per-ticket capacity. Written only when the host gave a number — an absent key IS
				// how the schema spells unlimited, so `null`/blank must leave it out rather than
				// store a value. `0` is a real limit and is written.
				...(ticketQuantityLimit(ticket as any) !== null ? { quantity: ticketQuantityLimit(ticket as any) } : {}),
				// The array is the authority; `includesPremium` is written alongside it purely so
				// the mobile app and any older reader still see a bundled Premium ticket.
				memberships: ticketMemberships(ticket as any),
				// Only persisted when the host picked one — unset resolves to monthly.
				...((ticket as any).membershipInterval ? { membershipInterval: (ticket as any).membershipInterval } : {}),
				// Only persisted when the host actually gave months — unset resolves to none.
				// Through the resolver rather than raw, so the stored value is already clamped.
				...(ticketMembershipFreeMonths(ticket as any) > 0
					? { membershipFreeMonths: ticketMembershipFreeMonths(ticket as any) }
					: {}),
				// Or free DAYS — only when no months were given (the units are exclusive).
				...(ticketMembershipFreePeriod(ticket as any).days
					? { membershipFreeDays: ticketMembershipFreePeriod(ticket as any).days }
					: {}),
				includesPremium: ticketMemberships(ticket as any).includes("premium"),
				// Takes bids: the suggestion only when set, the visibility only when hidden.
				...((ticket as any).pricingMode === "bid" ? { pricingMode: "bid", ...ticketBidFields(ticket as any) } : {}),
			})),
			benefits,
			locationDisclosedAfterBooking: locationDisclosedAfterBooking ?? false,
			showOnMobile: showOnMobile ?? true,
			// ADMIN-ONLY. The Premium tag is Jetzy's curation, not something a host awards
			// their own event. Ignored rather than refused for a non-admin, so a stale tab
			// that still shows the old toggle creates its event instead of failing.
			premiumEvent: isAdminRole((session.user as any)?.role) ? premiumEvent ?? false : false,
			status: status ?? 'published',
			interests: interests ?? [],
			datePoll: datePoll?.isActive && datePoll.options.length > 0
				? {
					isActive: true,
					question: datePoll.question || "",
					// Omitted when the client didn't say — absent already means "guests may add".
					...(datePoll.pollOptionConfigurableByJoinees !== undefined ? { pollOptionConfigurableByJoinees: datePoll.pollOptionConfigurableByJoinees } : {}),
					options: datePoll.options.map((opt) => ({
						id: opt.id,
						date: opt.date,
						time: opt.time || "",
						label: opt.label || "",
						votes: [],
					})),
				}
				: undefined,
		})

		if (!newEvent) return sendResponse(res, null, "Failed to create event.", false, ResCode.INTERNAL_SERVER_ERROR)

		// Create event tracker
		await newEvent.createEventTracker(capacity)

		// Admin-created events start with JETZY-ME and 1M-OFF. Best-effort — never fails the create.
		if (isAdminRole((session.user as any)?.role)) {
			await seedDefaultReferralCodes(newEvent._id, (session.user as any)?._id)
		}

		// A public event published straight away is now in the admin review queue — tell the
		// host. A draft isn't submitted yet; update.ts sends this when it is published.
		if (isAwaitingAdminReview(newEvent)) await notifyOwnerEventSubmitted(newEvent)

		return sendResponse(res, newEvent, "Event created successfully.", true, ResCode.CREATED)
	} catch (error: any) {
		// Slug uniqueness is pre-checked, but a concurrent create can still lose the race.
		// Surface that as a usable message instead of leaking Mongo's E11000 text.
		if (error?.code === 11000) {
			return sendResponse(res, null, "That event URL was just taken. Please choose another.", false, ResCode.BAD_REQUEST)
		}
		console.log("Error:", error.message)
		return sendResponse(res, null, error.message, false, ResCode.INTERNAL_SERVER_ERROR)
	}
}
