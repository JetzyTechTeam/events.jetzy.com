import { sendResponse } from "@Jetzy/lib/helpers"
import { ResCode } from "@Jetzy/lib/responseCodes"
import type { NextApiRequest, NextApiResponse } from "next"
import { Types } from "mongoose"
import { membershipHoldings } from "@/lib/premium-eligibility"
import { eventHasAnyPremiumTicket, selectionMemberships, ticketMembershipInterval, ticketMemberships } from "@/lib/premium-bundle"
import { findOrderReactivations, findOrderUpgrades } from "@/lib/membership-upgrade"
import { getMembershipTicketAllowances } from "@/lib/premium-ticket-limit"
import { MEMBERSHIPS, MEMBERSHIP_KEYS, type MembershipKey } from "@/lib/memberships"
import { hasEverHadMembershipByEmail } from "@/lib/premium"

/**
 * "Does this email already have Jetzy Premium?"
 *
 * Used when a ticket SELLS a membership (`IEventTicket.includesPremium`): an existing member
 * pays for the ticket alone, everyone else is also charged the monthly subscription. So this
 * decides whether a recurring charge appears in the checkout preview — a price disclosure,
 * not a nicety.
 *
 * Deliberately unauthenticated — the whole point is that a guest who already pays for Jetzy
 * Premium can be recognised by the address they type into checkout, before they have logged
 * in. `src/lib/premium-eligibility.ts` explains why the email, not the session, is authority.
 *
 * PREVIEW ONLY. `api/checkout` resolves membership again server-side and stays authoritative.
 *
 * Two things keep the enumeration surface narrow, since anyone can call this:
 *   1. It answers `false` without touching the user collections unless a ticket on the event
 *      actually sells a membership. Most events don't, so most probes learn nothing.
 *   2. The response carries no PII — just two booleans.
 * Plus the rate limit below.
 */

const RATE_LIMIT_WINDOW_MS = 60_000
const RATE_LIMIT_MAX = 20

// Per-instance, in-memory. Serverless means this resets on cold start and isn't shared across
// instances, so it is a speed bump against casual scraping rather than a hard guarantee.
const hits = new Map<string, { count: number; resetAt: number }>()

function isRateLimited(key: string): boolean {
	const now = Date.now()
	const bucket = hits.get(key)

	if (!bucket || now > bucket.resetAt) {
		hits.set(key, { count: 1, resetAt: now + RATE_LIMIT_WINDOW_MS })
		// Opportunistic sweep so the map can't grow without bound on a long-lived instance.
		if (hits.size > 5000) {
			for (const [k, v] of hits) if (now > v.resetAt) hits.delete(k)
		}
		return false
	}

	bucket.count += 1
	return bucket.count > RATE_LIMIT_MAX
}

function clientKey(req: NextApiRequest): string {
	const forwarded = req.headers["x-forwarded-for"]
	const raw = Array.isArray(forwarded) ? forwarded[0] : forwarded
	return (raw?.split(",")[0]?.trim() || req.socket?.remoteAddress || "unknown").toLowerCase()
}

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
	try {
		if (req.method !== "POST") {
			return sendResponse(res, null, "Method not allowed", false, ResCode.METHOD_NOT_ALLOWED)
		}

		const { email, eventId } = req.body || {}

		if (!email || !eventId) {
			return sendResponse(res, null, "Email and event ID are required", false, ResCode.BAD_REQUEST)
		}

		if (!Types.ObjectId.isValid(eventId)) {
			return sendResponse(res, null, "Invalid event ID", false, ResCode.BAD_REQUEST)
		}

		if (isRateLimited(clientKey(req))) {
			return sendResponse(res, null, "Too many requests. Please slow down.", false, ResCode.TOO_MANY_REQUESTS)
		}

		const { ensureDbConnected } = await import("@/configs/database")
		await ensureDbConnected()

		const { Events } = await import("@/models/events")
		const event = await Events.findOne({ _id: new Types.ObjectId(eventId), isDeleted: false })
			.select("tickets.includesPremium tickets.memberships tickets.membershipInterval tickets.isDeleted")
			.lean()

		if (!event) {
			return sendResponse(res, null, "Event not found", false, ResCode.NOT_FOUND)
		}

		// No ticket here sells a membership — answer without looking the address up at all.
		if (!eventHasAnyPremiumTicket(event as any)) {
			return sendResponse(res, { held: [], isPremiumMember: false, sellsPremium: false }, "No membership sold on this event", true, ResCode.OK)
		}

		// Membership status and remaining allowance are answered together: the modal needs
		// both off the same debounced keystroke, and splitting them would mean two requests
		// and two rate-limit buckets for one question.
		// Scoped to what this event actually sells, so an event with no Concierge ticket never
		// sends a request to SelectMember's API from this unauthenticated endpoint.
		const eventKeys = selectionMemberships(((event as any).tickets || []).map((t: any) => ({ ...t, isSelected: true })))
		const [{ held, own, includedWith }, allowances] = await Promise.all([
			membershipHoldings(String(email), eventKeys),
			getMembershipTicketAllowances(String(eventId), String(email)),
		])

		// Memberships this address pays for MONTHLY that a YEARLY ticket on this event would move
		// onto yearly billing (`membership-upgrade.ts`). The modal applies it only when the SELECTED
		// ticket is yearly. Keys only — no dates or ids leave this unauthenticated endpoint; the
		// receipt states the exact dates once the purchase is made.
		const yearlyKeys = Array.from(
			new Set(
				((event as any).tickets || [])
					.filter((t: any) => !t?.isDeleted && ticketMembershipInterval(t) === "year")
					.flatMap((t: any) => ticketMemberships(t)),
			),
		) as MembershipKey[]
		const upgradeCandidates = yearlyKeys.filter((key) => own.includes(key) && MEMBERSHIPS[key].upgradeOnTicket)
		const upgrades =
			upgradeCandidates.length > 0
				? (await findOrderUpgrades(String(email), upgradeCandidates, "year")).map((upgrade) => upgrade.key)
				: []
		// Memberships this address has CANCELLED (still running to the end of the paid period) that a
		// ticket here would switch back on. Disclosed before purchase — it restarts recurring billing.
		// Key + billing period only; no dates or ids from this unauthenticated endpoint.
		const reactivations = (await findOrderReactivations(String(email), eventKeys.filter((key) => own.includes(key)))).map(
			(r) => ({ key: r.key, interval: r.interval }),
		)
		// Concierge's 14-day first-timer default (`resolveFreePeriodForKey`): the SAME Stripe test
		// `api/checkout` runs, so the modal never promises 14 free days checkout won't give.
		// A yes/no only — nothing about the history leaves this unauthenticated endpoint.
		const conciergeFirstTime =
			eventKeys.includes("concierge") && !own.includes("concierge")
				? !(await hasEverHadMembershipByEmail(String(email), "concierge"))
				: false

		return sendResponse(
			res,
			{
				// Which memberships this address already has. The modal subtracts these from
				// what the ticket sells to decide what it will actually be charged for.
				held,
				// For a membership held only because another includes it — `{ premium: "concierge" }`
				// for a Concierge member — so the modal can say where it comes from.
				includedWith,
				upgrades,
				reactivations,
				conciergeFirstTime,
				sellsPremium: true,
				// How many tickets of each membership this address may still buy FOR THIS EVENT.
				allowances: MEMBERSHIP_KEYS.reduce((acc, key) => {
					acc[key] = allowances[key]
					return acc
				}, {} as Record<string, { limit: number; used: number; remaining: number }>),
				// Pre-Concierge shape, kept so a stale client bundle still renders correctly.
				isPremiumMember: held.includes("premium"),
				premiumTicketLimit: allowances.premium.limit,
				premiumTicketsUsed: allowances.premium.used,
				premiumTicketsRemaining: allowances.premium.remaining,
			},
			held.length > 0 ? `Member: ${held.join(", ")}` : "Not a member",
			true,
			ResCode.OK,
		)
	} catch (error: any) {
		console.error("[premium/check-email] Error:", error)
		return sendResponse(res, null, "An error occurred", false, ResCode.INTERNAL_SERVER_ERROR)
	}
}
