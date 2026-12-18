import { isPendingAdminApproval } from "@/lib/event-approval"
import { answersForQuestions, questionsForSelection } from "@/lib/question-ticket-scope"
import { buildTicketPricing, isBelowStripeMinimum, STRIPE_MIN_CHARGE_USD } from "@/lib/ticket-pricing"
import { sendResponse } from "@Jetzy/lib/helpers"
import { ResCode } from "@Jetzy/lib/responseCodes"
import { uniqueId } from "@Jetzy/lib/utils"
import { NextApiRequest, NextApiResponse } from "next"
import { getServerSession } from "next-auth"
import { authOptions } from "../auth/[...nextauth]"
import { heldMemberships } from "@/lib/premium-eligibility"
import { findOrderUpgrades, type MembershipUpgrade } from "@/lib/membership-upgrade"
import { eventUrl as buildEventUrl } from "@/lib/event-slug"
import {
	premiumAllowanceMessage,
	premiumOrderCapMessage,
	PREMIUM_TICKET_MAX_PER_ORDER,
	resolveBundlePlan,
	resolveFreePeriodForKey,
	selectionMemberships,
	ticketIncludesMembership,
	ticketMemberships,
	ticketMembershipFreePeriod,
	ticketMembershipInterval,
	type BundlePlan,
} from "@/lib/premium-bundle"
import { getMembershipTicketAllowances } from "@/lib/premium-ticket-limit"
import { findMembershipPriceForInterval, getMembershipPrice, hasActiveMembershipSubscription, hasEverHadMembershipByEmail, resolveStripeCustomerForUser } from "@/lib/premium"
import { freePeriodEndsAt, freePeriodFromRow, freePeriodLabel, freePeriodRowFields, hasFreePeriod, largerFreePeriod, type FreePeriod } from "@/lib/free-period"
import { MEMBERSHIPS, membershipLabelList, membershipsIncluding, type MembershipKey } from "@/lib/memberships"
import { validateReferralCodeForEvent, type ReferralCodeData } from "@/lib/referral-validation"
import { REFERRAL_NOT_FOR_SELECTION_MESSAGE, referralCoversTicket, referralEligibleSubtotal } from "@/lib/referral-ticket-scope"
import Stripe from "stripe"
import { BID_LIMIT_MESSAGE, BID_LIMIT_PER_TICKET, BID_ONLY_REFUSAL, isBidOnlyTicket, isBidOrderRow, isBidTicket, validateBidAmount } from "@/lib/ticket-bid"
import { countBidsOnTicket } from "@/lib/bid-limit"
import { ticketApprovalFlag } from "@/lib/ticket-approval"
import { CHECKOUT_VERIFY_MESSAGE, sessionMayBookAs } from "@/lib/checkout-identity"

type BodyParams = {
	tickets: Array<{
		id: string
		name: string
		price: number
		quantity: number
		isSelected: boolean
		desc: string
		eventId: string
		priceId: string
	}>
	user: {
		firstName: string
		lastName: string
		email: string
		phone: string
	}
	referralCode?: string
	customAnswers?: any[]
}

/**
 * Stripe's per-value metadata ceiling. Exceeding it on ANY key rejects the whole
 * `sessions.create` call, which reaches the buyer as a generic 500 with no way through.
 */
const STRIPE_METADATA_MAX = 500

/**
 * `metadata.eventDetails` — the event fields `success.tsx` falls back to, guaranteed to serialize
 * inside Stripe's limit.
 *
 * `name` and `location` are the only unbounded strings in here. The event title is capped at 150
 * characters that are NOT whitespace (`@/lib/event-title`), which permits up to 500 RAW, and
 * `location` is a `String` with no `maxlength` holding "<venue>, <full address>". `startsOn`,
 * `timezone` and `slug` are all bounded, `slug` by `MAX_SLUG_LENGTH`.
 *
 * Shrinking loops instead of slicing to a fixed budget because JSON ESCAPING is what makes a fixed
 * budget wrong: a name full of `"` or backslashes doubles in length once stringified, so a
 * nominally safe 140-character slice can still overflow. `name` gives way before `location` — a
 * clipped title is still recognisable, while a clipped address stops being findable.
 *
 * Trimming is safe because nothing depends on the full value: `checkout-fulfillment.ts` re-loads
 * the event from Mongo and never reads this, and `success.tsx` uses it only as the fallback behind
 * a freshly fetched event, inside a try/catch. Keeping it PARSEABLE is the part that matters, which
 * is why the fields are trimmed and never the serialized blob.
 */
function buildEventDetailsMetadata(event: any): {
	name: string
	location: string
	startsOn: any
	timezone: any
	slug: any
} {
	const base = {
		startsOn: event?.startsOn,
		timezone: event?.timezone,
		slug: event?.slug,
	}
	// Code POINTS, not UTF-16 units — the same rule `clampEventTitle` follows. A `.slice()` can cut
	// an emoji's surrogate pair in half and leave a lone surrogate, which renders as a tofu box in
	// the very place this value is displayed.
	let name = Array.from(String(event?.name ?? ""))
	let location = Array.from(String(event?.location ?? ""))

	const serialized = () => JSON.stringify({ name: name.join(""), location: location.join(""), ...base }).length

	// Never trim below this, so the value stays useful rather than becoming a stub.
	const FLOOR = 40
	const shrink = (chars: string[]) => chars.slice(0, Math.max(FLOOR, chars.length - Math.max(8, Math.ceil(chars.length * 0.1))))
	while (serialized() > STRIPE_METADATA_MAX && name.length > FLOOR) name = shrink(name)
	while (serialized() > STRIPE_METADATA_MAX && location.length > FLOOR) location = shrink(location)
	// Both are at the floor and it still does not fit: the bounded fields (a 100-char slug plus a
	// long timezone) are the remainder. Drop the location rather than send a value Stripe refuses —
	// `success.tsx` renders the name, not the address.
	if (serialized() > STRIPE_METADATA_MAX) location = []

	return { name: name.join(""), location: location.join(""), ...base }
}

let stripeInstance: Stripe | null = null

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
	console.log("[checkout/index] Request received:", { method: req.method, bodyKeys: Object.keys(req.body || {}) })

	try {
		// Check for missing env vars early
		const missingVars = [];
		if (!process.env.NEXT_EVENTS_DB_URL) missingVars.push("NEXT_EVENTS_DB_URL");
		if (!process.env.NEXT_STRIPE_SECRET_KEY) missingVars.push("NEXT_STRIPE_SECRET_KEY");
		if (!process.env.NEXT_PUBLIC_URL) missingVars.push("NEXT_PUBLIC_URL");

		if (missingVars.length > 0) {
			console.error("[checkout/index] CRITICAL: Missing environment variables:", missingVars.join(", "));
			return res.status(500).json({
				error: {
					code: "500",
					message: `Missing environment variables: ${missingVars.join(", ")}. Please check your production environment configuration.`
				}
			});
		}

		// initialize stripe
		if (!stripeInstance) {
			stripeInstance = new Stripe(process.env.NEXT_STRIPE_SECRET_KEY as string)
		}
		const stripe = stripeInstance

		// Ensure database connection
		const { ensureDbConnected } = await import("@/configs/database")
		await ensureDbConnected()

		// Dynamically import models to ensure they use the connected db
		const { Events } = await import("@/models/events")
		const { createOrUpdateUser } = await import("@Jetzy/lib/user-utils")

		// Validate request method
		if (req.method !== 'POST') {
			console.warn("[checkout/index] Method not allowed:", req.method)
			return sendResponse(res, null, "Method not allowed", false, ResCode.BAD_REQUEST)
		}

		// Get request params
		if (!req.body?.tickets || !req.body?.user) {
			console.warn("[checkout/index] Missing parameters")
			return sendResponse(res, null, "Missing required parameters: tickets and user", false, ResCode.BAD_REQUEST)
		}

		let tickets: BodyParams["tickets"]
		let user: BodyParams["user"]
		let customAnswers: any[] = []

		try {
			// Handle both stringified and object bodies
			tickets = typeof req.body.tickets === 'string' ? JSON.parse(req.body.tickets) : req.body.tickets
			user = typeof req.body.user === 'string' ? JSON.parse(req.body.user) : req.body.user
			if (req.body.customAnswers) {
				customAnswers = typeof req.body.customAnswers === 'string' ? JSON.parse(req.body.customAnswers) : req.body.customAnswers
			}
		} catch (parseError: any) {
			console.error("[checkout/index] JSON parse error:", parseError.message)
			return sendResponse(res, null, "Invalid JSON data in request body", false, ResCode.BAD_REQUEST)
		}

		const referralCode = req.body.referralCode as string | undefined
		console.log("[checkout/index] Checkout started for:", { email: user?.email, eventId: tickets?.[0]?.eventId, referralCode })

		// Validate tickets array
		if (!Array.isArray(tickets) || tickets.length === 0) {
			console.warn("[checkout/index] Invalid tickets array")
			return sendResponse(res, null, "Invalid tickets data", false, ResCode.BAD_REQUEST)
		}

		// Validate user data
		if (!user || !user.email || !user.firstName || !user.lastName) {
			console.warn("[checkout/index] Invalid user data")
			return sendResponse(res, null, "Invalid user data", false, ResCode.BAD_REQUEST)
		}

		// Require T&C consent (agreeing to register + create a Jetzy account)
		const acceptedTerms = req.body?.acceptedTerms === true || req.body?.acceptedTerms === "true"
		if (!acceptedTerms) {
			return sendResponse(res, null, "You must agree to the Terms & Conditions to register.", false, ResCode.BAD_REQUEST)
		}
		const acceptedTermsAt = new Date()

		// Who is buying. Resolved once and carried into the Stripe metadata so the booking created
		// at fulfilment can be linked back to the account — without it, every paid booking has no
		// `bookerUserId` and can only ever be found by whatever email was typed into the form.
		const buyerSession = await getServerSession(req, res, authOptions)
		const buyerId = (buyerSession?.user as any)?._id || (buyerSession?.user as any)?.id

		// The checkout email must be PROVEN (CEO, 2026-11-18): only a session signed in as that
		// address may book under it — the modal's code step is what signs them in and creates their
		// Jetzy account. Checked before `createOrUpdateUser`, so an unproven address writes nothing.
		// Admins are exempt (they book for guests). `needsVerification` sends the modal to its code step.
		if (!sessionMayBookAs(buyerSession?.user as any, user.email)) {
			return sendResponse(res, { needsVerification: true }, CHECKOUT_VERIFY_MESSAGE, false, ResCode.UNAUTHORIZED)
		}

		// create jetzy user
		// Resolves (or creates) the Users account behind the CHECKOUT EMAIL, independent of
		// whether anyone is logged in. Carried into Stripe metadata as `checkoutUserId` so a
		// guest checkout still ends up as an event member — `bookerUserId` below only ever
		// carries the logged-in session's own id, which is unset for guests.
		let checkoutUserId: string | undefined
		try {
			const createdUser = await createOrUpdateUser({
				firstName: user.firstName,
				lastName: user.lastName,
				email: user.email,
				phone: user.phone,
				role: "user",
				acceptedTerms: true,
				acceptedTermsAt,
			})
			if (createdUser?.userId) checkoutUserId = String(createdUser.userId)
		} catch (error: unknown) {
			const errorMessage = error instanceof Error ? error.message : "An unknown error occurred"
			console.error("[checkout/index] Error creating user profile:", errorMessage)
			// Non-critical error, continue
		}

		// Validate and get referral code if provided. The modal's green tick is only a
		// preview — the code can be deactivated or exhausted before submit, so re-check.
		let referralCodeData: ReferralCodeData | null = null
		try {
			// Passing the selected ticket ids refuses a code scoped to other tickets. Pricing below
			// re-derives eligibility from the STORED tickets, so a crafted id here gains nothing.
			const referralResult = await validateReferralCodeForEvent(
				tickets[0]?.eventId,
				referralCode,
				tickets.map((t) => t.id),
			)
			if (!referralResult.ok) {
				console.warn("[checkout/index] Referral code rejected:", referralResult.message, referralCode)
				return sendResponse(res, null, referralResult.message, false, ResCode.BAD_REQUEST)
			}
			referralCodeData = referralResult.data
			if (referralCodeData) console.log("[checkout/index] Referral code applied:", referralCodeData)
		} catch (referralError: any) {
			console.error("[checkout/index] Error validating referral code:", referralError)
			return sendResponse(res, null, "Error validating referral code", false, ResCode.INTERNAL_SERVER_ERROR)
		}

		// using price api from stripe create price for the tickets selected
		// A bid row is rebuilt as `price_data` below, once the event is loaded and the bid checked.
		const prices: Stripe.Checkout.SessionCreateParams.LineItem[] = tickets.map((ticket) => {
			return {
				price: ticket.priceId,
				quantity: ticket.quantity,
			}
		})

		// generate a reference id
		const reference = uniqueId(20)

		const event = await Events.findOne({
			_id: tickets[0]?.eventId,
			isDeleted: false,
		})

		if (!event) {
			console.warn("[checkout/index] Event not found:", tickets[0]?.eventId)
			return sendResponse(res, null, "Event not found", false, ResCode.NOT_FOUND)
		}

		if (isPendingAdminApproval(event as any)) {
			console.warn("[checkout/index] Blocked checkout for pending-approval event:", event._id)
			return sendResponse(res, null, "This event is awaiting admin approval and can't be booked yet.", false, ResCode.FORBIDDEN)
		}

		// Private events are unlisted rather than invite-only — no access code required.

		// ---- Every ticket must be one of THIS event's tickets — id AND Stripe price. The price id
		// used to go straight from the body into `line_items`, so any price on the account could be
		// charged. Approval is also re-read from the STORED ticket: `selectionRequiresApproval`
		// trusts the body's flag, which a crafted request could flip off. ----
		const storedById = new Map((event.tickets || []).map((et: any) => [String(et._id), et]))
		for (const t of tickets) {
			const stored: any = storedById.get(String(t.id))
			if (!stored || String(stored.stripeProductId) !== String(t.priceId)) {
				return sendResponse(res, null, "One of the selected tickets is no longer available. Please refresh and try again.", false, ResCode.BAD_REQUEST)
			}
			// A bid-only ticket has no normal price to buy at — a bid is the only way in.
			if (isBidOnlyTicket(stored) && !isBidOrderRow(t as any)) {
				// `bidRefused`: the modal shows the reason itself, not the generic error toast.
				return sendResponse(res, { bidRefused: true }, BID_ONLY_REFUSAL, false, ResCode.BAD_REQUEST)
			}
			;(t as any).requireApproval = ticketApprovalFlag(event as any, stored)
		}

		// ---- Bid ("name your price", `src/lib/ticket-bid.ts`). Decided by the ORDER ROW: a ticket
		// that takes bids is still sold normally at its price when the buyer doesn't bid. A bid is
		// validated server-side, never trusted; one seat, alone on the order, no referral code, and
		// it ALWAYS needs approval, whatever the ticket's own setting — the card is HELD for the bid
		// and charged only on approval. ----
		let bid: { amount: number; cents: number } | null = null
		const bidRow = tickets.find((t) => isBidOrderRow(t as any))
		if (bidRow) {
			const stored: any = storedById.get(String(bidRow.id))
			if (!isBidTicket(stored)) {
				return sendResponse(res, { bidRefused: true }, "This ticket isn't taking bids. Please refresh and try again.", false, ResCode.BAD_REQUEST)
			}
			if (tickets.length !== 1 || Number(bidRow.quantity) !== 1) {
				return sendResponse(res, null, "A bid is for one seat. Place one bid at a time — you can bid again for another seat.", false, ResCode.BAD_REQUEST)
			}
			if (referralCodeData) {
				return sendResponse(res, null, "Referral codes don't apply to bids.", false, ResCode.BAD_REQUEST)
			}
			const check = validateBidAmount(stored, (bidRow as any).bidAmount)
			if (!check.ok) return sendResponse(res, { bidRefused: true }, check.error, false, ResCode.BAD_REQUEST)
			// At most BID_LIMIT_PER_TICKET bids per person per ticket, every outcome counting. By the
			// checkout email, which `sessionMayBookAs` has already tied to this session.
			if ((await countBidsOnTicket(String(event._id), String(bidRow.id), user.email)) >= BID_LIMIT_PER_TICKET) {
				return sendResponse(res, { bidRefused: true }, BID_LIMIT_MESSAGE, false, ResCode.BAD_REQUEST)
			}
			bid = { amount: check.amount, cents: check.cents }
			// Normalised in place, so every step below — charge rows, metadata, the receipt — reads
			// the validated bid rather than whatever the body said the price was.
			bidRow.price = check.amount
			;(bidRow as any).requireApproval = true
			// The stored price's PRODUCT, so the line item still names the ticket on Stripe.
			const productId = (await stripe.prices.retrieve(String(stored.stripeProductId))).product
			prices[0] = {
				price_data: { currency: "usd", unit_amount: check.cents, product: typeof productId === "string" ? productId : productId.id },
				quantity: 1,
			}
		}

		// Does this order sell memberships?
		//
		// Membership is no longer a discount — a ticket can BUNDLE Jetzy Premium, Full
		// Concierge, or both. Which of them the buyer already holds is resolved from the
		// CHECKOUT EMAIL, not the session: the booking, the ticket and the account all attach
		// to that address, so it's the only identity that can't disagree with itself. See
		// `src/lib/premium-eligibility.ts`.
		//
		//   mode "none"           → ordinary paid ticket.
		//   mode "already-member" → the ticket sells memberships but the buyer holds ALL of
		//                           them already. Charge the ticket alone; a second
		//                           subscription to the same plan is a billing incident.
		//   mode "bundle"         → at least one membership still to sell. `plan.toCharge`
		//                           names exactly which, so holding one of two still pays for
		//                           the other.
		let bundlePlan: BundlePlan = { selected: [], toCharge: [], alreadyHeld: [], included: [], upgrades: [], mode: "none" }
		// Held memberships this ticket moves onto a LONGER billing period (monthly Concierge →
		// yearly) — charged like a new sale, replacing the old subscription. `membership-upgrade.ts`.
		let orderUpgrades: MembershipUpgrade[] = []

		// Resolve the flags from the EVENT record, not the request body — a crafted body could
		// otherwise drop the membership and buy a bundled ticket at the plain ticket price.
		const storedTicketFor = (id: string) => (event.tickets || []).find((et: any) => String(et._id) === String(id))

		try {
			const storedSelection = tickets.map((t) => storedTicketFor(t.id) as any).filter(Boolean)
			// Scope the membership lookup to what this order actually sells, so an ordinary
			// ticket never reaches out to SelectMember's API.
			const sellsKeys = selectionMemberships(storedSelection)
			const heldKeys = await heldMemberships(user.email, sellsKeys)
			// Only a membership the buyer already holds can be an upgrade; asked of Stripe, by email,
			// across every customer — a monthly subscription sold by selectmember.jetzy.com counts.
			const upgradeCandidates = sellsKeys.filter((key) => heldKeys.includes(key) && MEMBERSHIPS[key].upgradeOnTicket)
			if (upgradeCandidates.length > 0) {
				const bundling = storedSelection.find((t: any) => ticketIncludesMembership(t))
				orderUpgrades = await findOrderUpgrades(user.email, upgradeCandidates, ticketMembershipInterval(bundling as any))
			}
			bundlePlan = resolveBundlePlan(
				storedSelection,
				heldKeys,
				orderUpgrades.map((upgrade) => upgrade.key),
			)
			console.log("[checkout/index] Bundle plan:", bundlePlan)

			// ---- Membership ticket caps. The client caps too, but the body is attacker-controlled. ----
			//
			// Counted PER PRODUCT: two Premium tickets must not exhaust the buyer's Concierge
			// allowance for the same event.
			if (bundlePlan.selected.length > 0) {
				const allowances = await getMembershipTicketAllowances(String(event._id), user.email)

				for (const key of bundlePlan.selected) {
					const quantity = tickets.reduce((sum, t) => {
						if (!ticketMemberships(storedTicketFor(t.id) as any).includes(key)) return sum
						return sum + (Number(t.quantity) || 0)
					}, 0)

					if (quantity > PREMIUM_TICKET_MAX_PER_ORDER) {
						console.warn("[checkout/index] Membership per-order cap exceeded:", { key, quantity, email: user.email })
						return sendResponse(res, null, premiumOrderCapMessage(key), false, ResCode.BAD_REQUEST)
					}

					// And the cap across every order this address has placed for this event —
					// without it, three orders of two quietly reach six.
					if (quantity > allowances[key].remaining) {
						console.warn("[checkout/index] Membership per-event allowance exceeded:", {
							key,
							email: user.email,
							requested: quantity,
							...allowances[key],
						})
						return sendResponse(res, null, premiumAllowanceMessage(allowances[key].remaining, key), false, ResCode.BAD_REQUEST)
					}
				}
			}
		} catch (bundleError: any) {
			// Never guess. Charging a member for a second subscription, or handing a
			// non-member a membership they weren't billed for, are both worse than a retry.
			console.error("[checkout/index] Error resolving membership bundle plan:", bundleError)
			return sendResponse(res, null, "We couldn't verify your membership status. Please try again.", false, ResCode.INTERNAL_SERVER_ERROR)
		}

		// Validate required custom questions — only those asked for the tickets in this order
		// (`question-ticket-scope.ts`); answers to questions that don't apply are dropped.
		const askedQuestions = questionsForSelection(event.questions as any[], (tickets || []).map((t: any) => String(t?.id)))
		customAnswers = answersForQuestions(customAnswers, askedQuestions)
		if (askedQuestions.length > 0) {
			const requiredQuestions = askedQuestions.filter((q: any) => q.isRequired);
			for (const reqQ of requiredQuestions) {
				const ans = customAnswers.find(a => a.questionId === reqQ.id);
				if (!ans || !ans.answer || (Array.isArray(ans.answer) && ans.answer.length === 0)) {
					return sendResponse(res, null, `Required question "${reqQ.title}" is missing an answer.`, false, ResCode.BAD_REQUEST);
				}
			}
		}

		// Capacity — per ticket, plus the legacy event-wide ceiling. Counted from the bookings
		// themselves, never from `EventTracker.bookedTickets`: that counter is absent on every
		// event this portal didn't create, and the old `if (eventTracker)` guard therefore made
		// those events silently unlimited. See `src/lib/ticket-availability.ts`.
		//
		// This is a check-then-act against a Stripe session that is created moments later, so
		// two buyers can both pass it. That race is accepted: the alternative is refusing at
		// fulfilment, by which point the card is charged and Jetzy issues no refunds. Same
		// trade-off, and the same reasoning, as the premium ticket allowance.
		{
			const { verifyAvailability } = await import("@/lib/ticket-availability")
			const verdict = await verifyAvailability(event, tickets.map((t) => ({ id: String(t.id), quantity: t.quantity })))

			if (!verdict.ok) {
				console.info("[checkout/index] Event at capacity:", verdict.reason)
				return sendResponse(res, {
					atCapacity: true,
					availableCapacity: verdict.remaining,
					requestedTickets: verdict.requested,
					// Which ticket ran out, so the modal can name it rather than saying the whole
					// event is full when one tier sold out and the others are wide open.
					ticketId: verdict.ticketId,
					ticketName: verdict.ticketName,
					reason: verdict.reason,
					eventName: event.name,
					eventId: event._id,
					isClosed: false,
				}, `${verdict.reason} Would you like to join the waiting list?`, true, ResCode.OK)
			}
		}

		// Does the selected ticket need host approval? Per-ticket flag wins, event-level is
		// the fallback. When it does, we authorize the card but do NOT charge it — the money
		// is captured only if/when the host approves (see api/bookings/approve.ts).
		const { selectionRequiresApproval } = await import("@/lib/ticket-approval")
		const requiresApproval = selectionRequiresApproval(event as any, tickets as any)
		const bookingRef = `JZ-${reference}`

		// Stripe caps every metadata VALUE at 500 characters and rejects the WHOLE
		// `sessions.create` call over it — see the note further down, where a 598-character value
		// once took checkout down completely and the buyer got "Sorry, something went wrong on our
		// end" with no way through. The guard below this only logs, so nothing else stops it.
		//
		// `name` and `location` are the two unbounded host-supplied strings here. The event title
		// is capped at 150 characters that are NOT whitespace (`@/lib/event-title`), which permits
		// up to 500 RAW, and `location` is a `String` with no `maxlength` holding
		// "<venue>, <full address>". Either one alone can push this past 500. `startsOn`,
		// `timezone` and `slug` are all bounded (slug by `MAX_SLUG_LENGTH`).
		//
		// The FIELDS are trimmed, never the serialized blob: `success.tsx` does `JSON.parse` on
		// this, so a truncated blob would fail to parse and lose the event name entirely. And it
		// shrinks in a loop rather than slicing to a fixed budget because JSON ESCAPING is what
		// makes a fixed budget wrong — a name full of `"` or `\` doubles in length once
		// stringified, so a "safe" 140-character slice can still overflow.
		//
		// Trimming here is cheap: the only consumer is `success.tsx`, where this is the FALLBACK
		// behind a freshly fetched event and is already wrapped in try/catch. `checkout-fulfillment.ts`
		// re-loads the event from Mongo and never reads this at all.
		const eventDetails = buildEventDetailsMetadata(event)

		const baseUrl = process.env.NEXT_PUBLIC_URL || "https://events.jetzy.com"
		const cleanBaseUrl = baseUrl.replace(/\/$/, '')
		// Did this buyer arrive from the mobile app? Stripe takes the browser off-origin and
		// back, so the answer has to travel on the redirect URL itself — sessionStorage is a
		// best-effort second copy, not something to bet the receipt on. See `lib/app-return.ts`.
		const fromApp = req.body?.fromApp === true || req.body?.fromApp === "true"
		const appMarker = fromApp ? "&app=1" : ""
		// The `approval` marker lets /success render the pending-approval variant before it
		// has the session back from Stripe.
		const successUrl = requiresApproval
			? `${cleanBaseUrl}/success?session_id={CHECKOUT_SESSION_ID}&approval=1${appMarker}`
			: `${cleanBaseUrl}/success?session_id={CHECKOUT_SESSION_ID}${appMarker}`
		// `/cancel` never sees a Stripe session, so unlike `/success` it cannot recover the event
		// id from metadata — it has to be handed one here or the return link has nowhere to go.
		// Where Stripe's own back arrow lands (the one that appears when you hover the logo).
		//
		// Web buyers go straight back to the EVENT they were buying, not to a standalone
		// "Payment Canceled" page: backing out of checkout means "I changed my mind", and the
		// useful next screen is the ticket list, not an apology with a Try Again button that
		// only goes home. It also removes a whole class of dead redirect — the event page is
		// served by the same deployment as the checkout that built this URL.
		//
		// App buyers still get `/cancel`, because that page carries the deep link back into the
		// app and there is nothing else on the web that can return them.
		const cancelEventSlug = eventDetails?.slug || tickets[0]?.eventId || ""
		const cancelUrl = fromApp
			? `${cleanBaseUrl}/cancel?app=1&eventId=${encodeURIComponent(tickets[0]?.eventId || "")}`
			: cancelEventSlug
				? buildEventUrl(cleanBaseUrl, String(cancelEventSlug))
				: `${cleanBaseUrl}/cancel`

		// Stripe refuses any charge under $0.50 — a manual-capture hold included — and the
		// rejection surfaces as an opaque 500 at the buyer's checkout. Catch it here with
		// real numbers. This covers both an event saved at a sub-minimum price before that
		// was validated, and a discount that drags an otherwise fine total under the floor.
		// Unit prices come from the event record rather than the request body, so the figure
		// matches what Stripe is actually being asked to charge.
		const chargeRows = tickets.map((ticket) => {
			const stored = (event.tickets || []).find((et: any) => et?.stripeProductId === ticket.priceId)
			return {
				// The STORED ticket's id decides referral eligibility, never the body's.
				id: stored?._id ? String(stored._id) : "",
				// A bid is charged the validated bid, never the ticket's normal price.
				price: bid && ticket === bidRow ? bid.amount : Number(stored?.price ?? ticket.price) || 0,
				quantity: Number(ticket.quantity) || 0,
			}
		})
		const chargeSubtotal = chargeRows.reduce((sum, row) => sum + row.price * row.quantity, 0)
		// A code scoped to particular tickets discounts only those; the rest pay full price.
		const referralSubtotal = referralCodeData ? referralEligibleSubtotal(referralCodeData, chargeRows) : 0
		if (referralCodeData && !chargeRows.some((row) => referralCoversTicket(referralCodeData, row.id))) {
			return sendResponse(res, null, REFERRAL_NOT_FOR_SELECTION_MESSAGE, false, ResCode.BAD_REQUEST)
		}
		const chargePricing = buildTicketPricing({
			subtotal: chargeSubtotal,
			referralCode: referralCodeData?.code,
			referralPercentage: referralCodeData?.discountPercentage,
			referralSubtotal,
		})
		if (isBelowStripeMinimum(chargePricing.total)) {
			console.warn("[checkout/index] Order below Stripe minimum:", { subtotal: chargeSubtotal, total: chargePricing.total })
			return sendResponse(
				res,
				null,
				`This order comes to $${chargePricing.total.toFixed(2)}. Payments must be at least $${STRIPE_MIN_CHARGE_USD.toFixed(2)} — please contact the host.`,
				false,
				ResCode.BAD_REQUEST,
			)
		}

		// A referral code is the only discount left — the Premium member discount was retired.
		let discountConfig: Stripe.Checkout.SessionCreateParams.Discount[] | undefined = undefined
		if (referralCodeData && referralCodeData.discountPercentage > 0) {
			try {
				// Stripe hard-limits coupon.name to 40 characters and rejects the whole call if
				// it's longer. The name embeds a host-supplied referral code, so clamp it.
				const couponName = `Referral: ${referralCodeData.code}`.slice(0, 40)

				// On a bundled order the session-level discount would otherwise apply to the
				// WHOLE charge — quietly taking the host's referral percentage off Jetzy's
				// membership revenue too. Restrict the coupon to the ticket products.
				//
				// `applies_to` takes PRODUCT ids, but `ticket.stripeProductId` actually holds a
				// PRICE id (`api/events/create.ts` calls `stripe.prices.create`), so the product
				// has to be read back off the price.
				//
				// The same scoping is what limits a code to the tickets the host picked: every ticket
				// price is minted with its own `product_data`, so each ticket is its own product and
				// listing only the eligible ones leaves the others at full price.
				let appliesTo: Stripe.CouponCreateParams.AppliesTo | undefined = undefined
				const referralIsScoped = Array.isArray(referralCodeData.ticketIds) && referralCodeData.ticketIds.length > 0
				if (bundlePlan.toCharge.length > 0 || referralIsScoped) {
					const eligibleTickets = tickets.filter((_, index) => referralCoversTicket(referralCodeData, chargeRows[index]?.id))
					const productIds = await Promise.all(
						eligibleTickets.map(async (t) => {
							const price = await stripe.prices.retrieve(t.priceId)
							return typeof price.product === "string" ? price.product : price.product.id
						}),
					)
					appliesTo = { products: Array.from(new Set(productIds)) }
				}

				const coupon = await stripe.coupons.create({
					percent_off: referralCodeData.discountPercentage,
					duration: 'once',
					name: couponName,
					...(appliesTo ? { applies_to: appliesTo } : {}),
				})

				discountConfig = [{
					coupon: coupon.id,
				}]
			} catch (couponError: any) {
				// Never fall through to a full-price session. The buyer was promised a
				// discount; charging them in full instead is worse than making them retry.
				console.error("[checkout/index] Coupon creation failed:", couponError?.message || couponError)
				return sendResponse(res, null, "We couldn't apply your discount. Please try again.", false, ResCode.INTERNAL_SERVER_ERROR)
			}
		}

		// Only the fields fulfilment actually reads, rebuilt from the parsed rows rather than
		// echoing back whatever the client posted.
		//
		// Stripe caps every metadata VALUE at 500 characters and rejects the whole session
		// otherwise. The client's ticket rows carry the full ticket `description` — a paragraph
		// with links on some events — plus `isSelected`, `requireApproval` and `memberships`,
		// none of which are read here. One 598-character value took checkout down completely:
		// the buyer saw "Sorry, something went wrong on our end" with no way through.
		//
		// Dropping `description` costs nothing: the client sends it under that key while
		// `TicketMeta` declares `desc`, so it has always arrived as `undefined` and never
		// reached the confirmation email. Fulfilment resolves it from the event document
		// instead, exactly as `bookings/approve.ts` already does.
		const ticketMetadata = (tickets || []).map((t: any) => ({
			id: t.id,
			name: t.name,
			price: t.price,
			quantity: t.quantity,
		}))

		// Prepare metadata
		const metadata: Stripe.MetadataParam = {
			firstName: user.firstName,
			lastName: user.lastName,
			email: user.email,
			phone: user.phone,
			tickets: JSON.stringify(ticketMetadata),
			eventId: tickets[0]?.eventId || "",
			eventDetails: JSON.stringify(eventDetails),
			acceptedTerms: "true",
			acceptedTermsAt: acceptedTermsAt.toISOString(),
			bookingRef,
			requiresApproval: requiresApproval ? "true" : "false",
			// The validated bid — fulfilment stores it on the booking (`booking.bidAmount`).
			...(bid ? { bidAmount: bid.amount.toFixed(2) } : {}),
			...(buyerId ? { bookerUserId: String(buyerId) } : {}),
			...(checkoutUserId ? { checkoutUserId } : {}),
		}

		if (referralCodeData) {
			metadata.referralCode = referralCodeData.code
			metadata.referralDiscountPercentage = referralCodeData.discountPercentage.toString()
			// What the percentage was taken off — less than the subtotal when the code is scoped
			// to some of the tickets. Fulfilment records the discount from this.
			metadata.referralSubtotal = referralSubtotal.toFixed(2)
		}

		// Marketing link (last touch, 30 days) — ONE key, the id only; fulfilment re-resolves it
		// and snapshots the tag, so the 50-key budget isn't spent twice. Never fails the order.
		{
			const { resolveMarketingLinkForBooking } = await import("@/lib/marketing-link-server")
			const marketingLink = await resolveMarketingLinkForBooking(tickets[0]?.eventId, req.body.marketingLinkId)
			if (marketingLink) metadata.marketingLinkId = marketingLink.id
		}

		// The TICKET-ONLY figures. On a bundled session Stripe's `amount_total` is the whole
		// first invoice (ticket + first month of membership), so fulfilment must never derive
		// the booking total from it — it reads these instead.
		metadata.ticketSubtotal = chargePricing.subtotal.toFixed(2)
		metadata.ticketTotal = chargePricing.total.toFixed(2)

		if (customAnswers && customAnswers.length > 0) {
			customAnswers.forEach(ans => {
				const val = typeof ans.answer === 'string' ? ans.answer : JSON.stringify(ans.answer);
				// Truncate to 500 characters to fit Stripe metadata limits safely
				metadata[`ans_${ans.questionId}`] = val.slice(0, 500);
			});
		}

		// Stripe rejects the ENTIRE session if any single value exceeds 500 characters, and the
		// buyer just sees a generic failure. Deliberately not truncated here: the structured
		// values are JSON, and a truncated blob would parse-fail at fulfilment and produce a
		// booking with no tickets — worse than the checkout error. Logged so an oversized field
		// is diagnosable from the server rather than only from the buyer's screenshot.
		Object.entries(metadata).forEach(([key, value]) => {
			if (typeof value === "string" && value.length > 500) {
				console.error(`[checkout/index] metadata.${key} is ${value.length} chars — Stripe allows 500 and will reject this session`)
			}
		})

		// ---- Bundled order: one payment that buys the ticket AND the first membership period ----
		//
		// ALWAYS `mode: "payment"`, with or without approval, and the subscriptions are created
		// by us afterwards — at fulfilment for an immediate purchase, at approval for a held one
		// — each with a trial covering the period this charge already paid for.
		//
		// This used to be a `mode: "subscription"` session for the immediate case, letting
		// Stripe create the subscription atomically with the charge. That cannot survive a
		// ticket selling TWO memberships: a Checkout Session creates at most ONE subscription,
		// and a single subscription carrying both products would mean cancelling either one
		// cancels both. Selling them as one-time line items is the only shape that yields two
		// independent subscriptions from one payment.
		//
		// The trade-off is deliberate: we lose atomic charge-and-subscribe, so a failure between
		// the two leaves someone charged with no membership. That risk already existed on the
		// approval path and is handled the same way — the booking stays valid, the gap is
		// recorded per product as `status: "failed"`, and money is never rolled back to fix it.
		type MembershipLine = {
			key: MembershipKey
			amount: number
			currency: string
			priceId: string
			interval: string
			/**
			 * The free period — `trialMonths` OR `trialDays` (`src/lib/free-period.ts`). Present means
			 * this line was NOT charged. Sources: the ticket, a referral code (Premium), or Concierge's
			 * 14-day first-timer default.
			 */
			trialMonths?: number
			trialDays?: number
			/** What it renews at once the free months run out — `amount` is 0 on those. */
			renewalAmount?: number
			/**
			 * This line UPGRADES an existing monthly subscription to yearly. The new subscription
			 * starts paying when `paidThrough` ends; the old one is stopped then. Never with free months.
			 */
			upgradeFrom?: { subscriptionId: string; customerId: string; paidThrough: string }
		}
		let membershipLines: MembershipLine[] = []
		let membershipExtras: Partial<Stripe.Checkout.SessionCreateParams> = {}

		if (bundlePlan.toCharge.length > 0) {
			try {
				// The buyer needs a durable Jetzy account and a Stripe Customer: every renewal
				// and cancellation webhook resolves them by customer id. A guest is auto-created
				// here from the email they typed — `createOrUpdateUser` ran above and matches
				// case-insensitively, so an existing account is reused.
				const { Users } = await import("@/models/userModal")
				const userDoc = await Users.findOne({ email: { $regex: `^${user.email.trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`, $options: "i" } }).select("_id")

				// The TYPED EMAIL owns the membership, not the session.
				//
				// This used to read `buyerId || userDoc?._id`, which split the flow in half:
				// eligibility was checked against the typed address while the subscription was
				// created for whoever happened to be logged in. Buying a bundled ticket for
				// someone else gave THEM the ticket and YOU the membership — and because their
				// account was never activated, every repeat purchase stacked another
				// subscription onto the logged-in user's single Stripe customer.
				//
				// `createOrUpdateUser` ran earlier with this address, so the document exists.
				// `buyerId` remains only as a fallback for the case where that call failed and
				// there would otherwise be nobody to attach the subscription to.
				const subscriberId = userDoc?._id || buyerId
				if (!subscriberId) {
					console.error("[checkout/index] Bundled checkout has no user to attach the membership to:", user.email)
					return sendResponse(res, null, "We couldn't set up your membership. Please try again.", false, ResCode.INTERNAL_SERVER_ERROR)
				}

				// ONE Stripe Customer per user, holding every subscription they have. That is
				// what lets the billing portal show both memberships behind a single link — and
				// exactly why every write keyed off it must name its product.
				const customerId = await resolveStripeCustomerForUser(String(subscriberId), user.email)

				// Ask STRIPE, not our own copy, whether they're already subscribed — per product.
				// `heldMemberships` above reads the `active` flags, which are only set once the
				// webhook lands, so two purchases in quick succession or any webhook delay would
				// still double-subscribe. Stripe is the source of truth for billing state; Mongo
				// is a cache that can lag.
				const stillOwed: MembershipKey[] = []
				for (const key of bundlePlan.toCharge) {
					// An upgrade is charged precisely BECAUSE the buyer holds this membership (monthly).
					// It was checked against Stripe a moment ago, across every customer with this email,
					// including that no yearly subscription exists — the per-customer check below would
					// only see the monthly one and refuse it.
					if (bundlePlan.upgrades.includes(key)) {
						stillOwed.push(key)
						continue
					}
					// A membership that includes this one counts as holding it — an active Concierge
					// subscription means Premium is already theirs (`MEMBERSHIPS.concierge.includes`).
					let subscribedVia: MembershipKey | null = null
					for (const candidate of [key, ...membershipsIncluding(key)]) {
						if (await hasActiveMembershipSubscription(customerId, candidate)) {
							subscribedVia = candidate
							break
						}
					}
					if (subscribedVia) {
						console.warn(`[checkout/index] Customer already holds ${key} (via ${subscribedVia}); not charging for it:`, customerId)
					} else {
						stillOwed.push(key)
					}
				}
				bundlePlan = {
					...bundlePlan,
					toCharge: stillOwed,
					alreadyHeld: bundlePlan.selected.filter((key) => !stillOwed.includes(key) && !bundlePlan.included.includes(key)),
					upgrades: bundlePlan.upgrades.filter((key) => stillOwed.includes(key)),
					mode: stillOwed.length > 0 ? "bundle" : "already-member",
				}

				// The interval the HOST set on the ticket, read from the EVENT record rather than
				// the request body — same rule as the membership flags themselves, or a crafted
				// body could buy an annual membership at the monthly rate. Undefined means
				// monthly, which is what every ticket saved before annual existed means.
				const bundledTicket = tickets
					.map((t: any) => storedTicketFor(t.id))
					.find((t: any) => t && ticketIncludesMembership(t))
				const bundleInterval = ticketMembershipInterval(bundledTicket as any)
				// Free months the HOST put on the ticket. Read from the EVENT record for exactly
				// the same reason as the interval: a crafted body must not be able to award itself
				// a free year of a membership the host never gave away.
				const ticketFreePeriod = ticketMembershipFreePeriod(bundledTicket as any)
				// Concierge's 14-day default is for FIRST-TIME members only — asked of Stripe across every
				// customer with this email (SelectMember's sales live on the same account). Only asked when
				// Concierge is actually being sold on this order.
				const conciergeFirstTime =
					stillOwed.includes("concierge") && !orderUpgrades.some((u) => u.key === "concierge")
						? !(await hasEverHadMembershipByEmail(user.email, "concierge"))
						: false

				for (const key of stillOwed) {
					// A recurring price can't be a line item in payment mode, hence the inline
					// `price_data` rather than the price id. The price id is still carried in
					// metadata so the subscription created later uses the exact rate quoted here.
					//
					// Falls back to the product default when this membership isn't sold at the
					// ticket's interval (both Premium and Concierge sell annually now, Concierge
					// through its separate Annual product). Unlike direct checkout, where a missing
					// interval is an error because the BUYER chose it, here the host did, and the
					// line carries whatever price was actually resolved so the recurring
					// disclosure and the eventual subscription both stay truthful.
					const price =
						(bundleInterval !== "month" ? await findMembershipPriceForInterval(key, bundleInterval) : null) ||
						(await getMembershipPrice(key))
					if (price.unit_amount == null) {
						throw new Error(`${MEMBERSHIPS[key].label} price has no unit_amount and can't be charged`)
					}
					// Free months come from two places now — the ticket itself, set by the host and
					// given with no code typed, and a referral code the buyer entered. The larger
					// wins; they never stack. The line then costs NOTHING today — it is left out of
					// `line_items` below — but still carries the real `priceId` and `interval`,
					// because that is what the subscription is created at when the trial ends, and
					// what has to be disclosed now.
					//
					// A referral code stays Premium-only; the ticket's own months apply to whatever
					// that ticket sells. `resolveFreeMonthsForKey` is the one place that rule lives,
					// shared with `free-events.ts` and the checkout modal.
					//
					// A code scoped to particular tickets only gives its months when one of THOSE
					// tickets sells this membership.
					const referralCoversKey = tickets.some((t: any, index) => {
						const stored = storedTicketFor(t.id)
						return !!stored && ticketMemberships(stored as any).includes(key) && referralCoversTicket(referralCodeData, chargeRows[index]?.id)
					})
					// An upgrader pays the yearly price — free months are a welcome offer for NEW
					// members, never for someone already paying (CEO, 2026-10-19).
					const upgrade = orderUpgrades.find((u) => u.key === key)
					const freePeriod: FreePeriod = upgrade
						? {}
						: resolveFreePeriodForKey(key, ticketFreePeriod, referralCoversKey ? referralCodeData?.freeMembershipMonths || 0 : 0, { conciergeFirstTime })
					const isFree = hasFreePeriod(freePeriod)

					membershipLines.push({
						key,
						amount: isFree ? 0 : price.unit_amount / 100,
						currency: price.currency || "usd",
						priceId: price.id,
						interval: price.recurring?.interval || "month",
						...(isFree ? { ...freePeriodRowFields(freePeriod), renewalAmount: price.unit_amount / 100 } : {}),
						...(upgrade
							? { upgradeFrom: { subscriptionId: upgrade.subscriptionId, customerId: upgrade.customerId, paidThrough: upgrade.paidThrough } }
							: {}),
					})
				}

				if (membershipLines.length > 0) {
					membershipExtras = {
						// Payment mode with a Customer, because the card saved here is the one the
						// subscriptions will charge at renewal.
						customer: customerId,
						line_items: [
							...prices,
							// A trial line is charged nothing today, so it must not appear as a line
							// item at all — a $0 line item is rejected by Stripe, and charging it
							// would defeat the offer.
							...membershipLines.filter((line) => !hasFreePeriod(freePeriodFromRow(line))).map((line) => ({
								quantity: 1,
								price_data: {
									currency: line.currency,
									unit_amount: Math.round(line.amount * 100),
									product_data: {
										name: line.upgradeFrom
											? `${MEMBERSHIPS[line.key].label} — first ${line.interval} (replaces your monthly plan)`
											: `${MEMBERSHIPS[line.key].label} — first ${line.interval}`,
										description: requiresApproval
											? "Starts only if the host approves your request."
											: "Renews automatically. Cancel any time.",
									},
								},
							})),
						],
					}

					// Read back at fulfilment and at approval. Stored as JSON so a second product
					// needs no extra metadata keys — Stripe caps a session at 50 of them.
					metadata.purpose = "ticket+membership"
					metadata.membershipUserId = String(subscriberId)
					metadata.memberships = JSON.stringify(membershipLines)
				}
			} catch (bundleSetupError: any) {
				console.error("[checkout/index] Failed to set up the bundled membership:", bundleSetupError?.message || bundleSetupError)
				return sendResponse(res, null, "We couldn't set up your membership. Please try again.", false, ResCode.INTERNAL_SERVER_ERROR)
			}
		}

		const chargesMembership = membershipLines.length > 0

		// Is there anything for Stripe to CHARGE? A ticket may be free AND sell a membership —
		// the membership is the thing being sold and carries its own line item — so this order
		// only costs money while something is not being given away: a priced ticket, or a
		// membership period with no free months on it.
		//
		// Opening an ordinary session anyway would create a $0 payment-mode session with
		// `payment_intent_data` on it and no PaymentIntent behind it, which fulfilment then
		// discards as "not-payable" — a completed checkout with no booking and no log. The two
		// branches below are the two ways an order can reach $0, and they need different things.
		const chargeableMembershipLines = membershipLines.filter((line) => !hasFreePeriod(freePeriodFromRow(line)))
		const trialOnlyMembershipLines = membershipLines.filter((line) => hasFreePeriod(freePeriodFromRow(line)))
		const nothingToCharge = chargePricing.total === 0 && chargeableMembershipLines.length === 0

		// A free ticket whose membership is ALSO free for a while: nothing is charged today, but a
		// card still has to be collected.
		//
		// `startMembershipSubscription` sets `trial_settings.end_behavior.missing_payment_method:
		// "cancel"` whenever it has no payment method, so a subscription created off the free path
		// would be CANCELLED by Stripe at the end of the free months instead of converting. The
		// host gave away the first period, not the membership, so the card has to exist by then.
		//
		// `mode: "setup"` is the only session shape that collects one without taking money: a
		// $0 payment-mode session creates no PaymentIntent at all (Stripe marks it
		// `no_payment_required`) and fulfilment discards it as "not-payable". Setup mode accepts
		// no `line_items`, so the $0 ticket cannot be shown on the Stripe page — `custom_text` is
		// what explains why a card is being asked for.
		if (nothingToCharge && trialOnlyMembershipLines.length > 0) {
			const trialKeys = trialOnlyMembershipLines.map((line) => line.key)
			// The longest free period on the order (months or days) — the date the text names.
			const longestFreePeriod = trialOnlyMembershipLines.reduce<FreePeriod>((best, line) => largerFreePeriod(best, freePeriodFromRow(line)), {})
			// Setup mode shows the buyer a bare "Save payment information" form: no line items, no
			// order summary, no price anywhere on the page. Everything they are agreeing to has to
			// be in this text, so it states the same three things the ticket card and the checkout
			// modal already did — what is free, until when, and what is charged after.
			//
			// Calendar months, matching `trialEndsOn` and the `trial_end` the subscription is
			// actually created with, so the date here is the date they are really billed on.
			const trialEndsAt = freePeriodEndsAt(longestFreePeriod)
			const freeUntil = trialEndsAt.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" })
			// One "then" per membership, at the rate each actually renews at — a ticket selling two
			// must not quote one price for both.
			const renewalTerms = trialOnlyMembershipLines
				.map((line) => {
					const rate = Number(line.renewalAmount)
					if (!Number.isFinite(rate) || rate <= 0) return MEMBERSHIPS[line.key].label
					return `${MEMBERSHIPS[line.key].label} ${rate.toLocaleString("en-US", { style: "currency", currency: line.currency || "usd" })}/${line.interval}`
				})
				.join(" and ")
			// PREFERRED SHAPE: `mode: "subscription"` with a trial.
			//
			// Setup mode's page is a bare "Save payment information" form — Stripe rejects
			// `line_items` there outright ("You can not pass `line_items` in `setup` mode"), so
			// there is no order summary, no price, and no product name anywhere on it. Everything
			// has to live in `custom_text` beside the button, which is the one slot the API
			// exposes. Subscription mode renders the summary panel from the line items and adds
			// Stripe's own native trial wording, which is what a buyer expects to see.
			//
			// Only used where it is SAFE, because it hands subscription creation to Stripe:
			//   - exactly ONE membership. A Checkout Session creates at most one subscription,
			//     and one carrying both products would mean cancelling either cancels both.
			//   - no `selectMemberPlan` on it (i.e. Premium, not Concierge). Our own
			//     `startMembershipSubscription` mirrors a Concierge sale to selectmember.jetzy.com;
			//     a subscription Stripe creates skips that, and their side would never hear of it.
			//   - not an approval order. A membership must not begin before the host approves,
			//     and here Stripe would start it the moment the buyer submits.
			// Anything else falls through to setup mode below, which is still correct — just plainer.
			const soleTrialLine = trialOnlyMembershipLines.length === 1 ? trialOnlyMembershipLines[0] : null
			const canSellAsSubscription =
				!!soleTrialLine &&
				!requiresApproval &&
				!MEMBERSHIPS[soleTrialLine.key].selectMemberPlan &&
				// The ticket must be GENUINELY free, not discounted to zero.
				//
				// `nothingToCharge` is satisfied by a 100%-off referral code on a priced ticket
				// too, and the line items below are the ticket's real Stripe prices — the discount
				// lives in `discountConfig`, which a subscription session here does not carry.
				// Including them would bill the buyer the full ticket price on the first invoice
				// for an order the checkout modal showed as $0. Those orders take the setup branch,
				// which charges nothing at all.
				chargePricing.subtotal === 0

			if (soleTrialLine && canSellAsSubscription) {
				const subSession = await stripe.checkout.sessions.create({
					client_reference_id: reference,
					payment_method_types: ["card"],
					mode: "subscription",
					customer: membershipExtras.customer as string,
					// The membership at its real recurring price, so the panel reads
					// "Jetzy Premium $20.00/month" rather than nothing — plus the free ticket as a
					// $0 one-time line, which is the only way it appears on the page at all.
					// Verified against Stripe: a $0 line beside a recurring one is accepted here.
					line_items: [{ price: soleTrialLine.priceId, quantity: 1 }, ...prices],
					success_url: successUrl,
					cancel_url: cancelUrl,
					metadata,
					subscription_data: {
						// Stripe bills nothing until this date and then charges the normal price,
						// which is exactly the offer. Same calendar-month arithmetic as
						// `startMembershipSubscription`, so the date the buyer reads on this page
						// is the date they are really charged.
						trial_end: Math.floor(trialEndsAt.getTime() / 1000),
						// `membershipKey` is what `subscriptionMembershipKey` and `billedByJetzy`
						// read. Our own creator stamps it; a subscription Stripe creates would carry
						// nothing, so the lifecycle emails and the SelectMember ownership check
						// would not recognise this as ours.
						metadata: {
							membershipKey: soleTrialLine.key,
							userId: String(metadata.membershipUserId || ""),
							bookingRef,
							eventId: String(event._id),
						},
					},
				}).catch((stripeError: any) => {
					console.error("[checkout/index] Stripe subscription session creation failed:", stripeError.message)
					throw new Error(`Stripe error: ${stripeError.message}`)
				})

				console.log("[checkout/index] Trial subscription session created (free ticket + gifted membership):", subSession.id)
				return sendResponse(res, { ...subSession, requiresApproval }, "Checkout created successfully!", true, ResCode.OK)
			}

			const setupSession = await stripe.checkout.sessions.create({
				client_reference_id: reference,
				payment_method_types: ["card"],
				mode: "setup",
				// Always present: `membershipExtras` is only populated alongside these lines.
				customer: membershipExtras.customer as string,
				success_url: successUrl,
				cancel_url: cancelUrl,
				metadata,
				// `checkout.session.completed` carries the session's metadata, but the expiry and
				// recovery handlers work from the intent — same duplication as `payment_intent_data`.
				setup_intent_data: {
					metadata: {
						bookingRef,
						eventId: String(event._id),
						requiresApproval: requiresApproval ? "true" : "false",
					},
				},
				custom_text: {
					submit: {
						message: `${membershipLabelList(trialKeys)} free until ${freeUntil} — then ${renewalTerms}. Your ticket is free and nothing is charged today; we save your card so your membership continues afterwards instead of stopping. Cancel any time.`,
					},
					// Repeated below the button because the page has nowhere else to put it. On a
					// form headed "Save payment information" with no amount on it, one line the
					// buyer might scroll past is not a disclosure of a recurring charge.
					after_submit: {
						message: `No charge today. Your first payment is ${freeUntil}${requiresApproval ? ", and only if the host approves your request" : ""}.`,
					},
				},
			}).catch((stripeError: any) => {
				console.error("[checkout/index] Stripe setup session creation failed:", stripeError.message)
				throw new Error(`Stripe error: ${stripeError.message}`)
			})

			console.log("[checkout/index] Setup session created (free ticket + gifted membership):", setupSession.id)
			return sendResponse(res, { ...setupSession, requiresApproval }, "Checkout created successfully!", true, ResCode.OK)
		}

		// Nothing for Stripe to do at all — the buyer already holds every membership on a free
		// ticket. The client routes that to the free path already, but its verdict comes from a
		// lookup of the typed address that can be stale, while the check above asks STRIPE.
		if (nothingToCharge) {
			console.warn("[checkout/index] Nothing chargeable; routing to the free path:", { bookingRef, held: bundlePlan.alreadyHeld })
			return sendResponse(res, { freeOrder: true }, "This order is free.", true, ResCode.OK)
		}

		// create a checkout session
		const session = await stripe.checkout.sessions.create({
			client_reference_id: reference,
			payment_method_types: ["card"],
			line_items: prices,
			mode: "payment",
			success_url: successUrl,
			cancel_url: cancelUrl,
			metadata: metadata,
			// Stripe rejects `customer` and `customer_email` together, and a bundled order
			// must attach to a real Customer so the subscriptions are resolvable later.
			...(chargesMembership ? {} : { customer_email: user.email }),
			discounts: discountConfig,
			// Overrides line_items/customer, adding the membership lines and the Customer.
			...membershipExtras,
			// `payment_intent_data` is needed for two independent reasons — a hold, and a saved
			// card — so it is built once from both. The ordinary paid ticket (neither approval
			// nor membership) still gets no `payment_intent_data` at all, byte-identical to
			// before.
			...(requiresApproval || chargesMembership
				? {
					...(requiresApproval ? { submit_type: "book" as const } : {}),
					payment_intent_data: {
						// Approval orders authorize the card without charging it.
						...(requiresApproval
							? { capture_method: "manual" as const, description: `Approval hold — ${event.name}` }
							: {}),
						// Saves the card against the Customer so the subscriptions created after
						// this charge have something to bill at renewal. Required on EVERY bundled
						// order now, not just held ones — no subscription is created by Stripe any
						// more, so without this every membership would bill once and then die at
						// its first renewal.
						...(chargesMembership ? { setup_future_usage: "off_session" as const } : {}),
						// Duplicated from the session metadata on purpose: `payment_intent.*`
						// webhook events carry the PaymentIntent's metadata, not the session's,
						// and the expiry handler needs to find the booking from one of those.
						metadata: {
							bookingRef,
							eventId: String(event._id),
							requiresApproval: requiresApproval ? "true" : "false",
						},
					},
					...(requiresApproval
						? {
							custom_text: {
								submit: {
									// A membership on a free period is not in the hold — it starts free
									// on approval — so it is named apart from what the card covers.
									message: chargesMembership
										? `You won't be charged now. We'll hold your ticket${chargeableMembershipLines.length
											? ` and the first period of ${membershipLabelList(chargeableMembershipLines.map((l) => l.key))}`
											: ""} on your card, and only charge you — and start your membership — if the host approves.${trialOnlyMembershipLines.length
											? ` ${trialOnlyMembershipLines
												.map((l) => `${MEMBERSHIPS[l.key].label} starts free for ${freePeriodLabel(freePeriodFromRow(l))}`)
												.join(" and ")}.`
											: ""} The hold is released automatically if your request is declined.`
										: "You won't be charged now. We'll place a temporary hold on your card and only charge you if the host approves your request. Holds are released automatically if your request is declined.",
								},
							},
						}
						: {}),
				}
				: {}),
		}).catch((stripeError: any) => {
			console.error("[checkout/index] Stripe session creation failed:", stripeError.message)
			throw new Error(`Stripe error: ${stripeError.message}`)
		})

		if (session) {
			console.log("[checkout/index] Checkout session created:", session.id, requiresApproval ? "(approval hold)" : "")
			return sendResponse(res, { ...session, requiresApproval }, "Checkout created successfully!", true, ResCode.OK)
		}

		return sendResponse(res, null, "Couldn't complete checkout.", false, ResCode.BAD_REQUEST)
	} catch (error: any) {
		console.error("[checkout/index] CRITICAL ERROR:", error.message || error)
		if (error.stack) console.error(error.stack)
		// The top-level `message` matters: the client toaster reads `err.message` and, when
		// the only message was nested under `error`, every failure here rendered as the
		// useless "Something went wrong. Please try again." `error` is kept for callers
		// that already read that shape.
		return res.status(500).json({
			status: false,
			message: error.message || "An unexpected server error occurred",
			error: {
				code: "500",
				message: error.message || "An unexpected server error occurred"
			}
		})
	}
}
