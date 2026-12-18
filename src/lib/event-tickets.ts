import Stripe from "stripe"
import { ticketMemberships, ticketMembershipFreeMonths, ticketMembershipFreePeriod } from "@/lib/premium-bundle"
import { sanitizeMembershipKeys } from "@/lib/memberships"
import { ticketQuantityLimit } from "@/lib/ticket-quantity"
import { bidSuggestedValue, isBidTicket } from "@/lib/ticket-bid"

const stripe = new Stripe(process.env.NEXT_STRIPE_SECRET_KEY as string)

/** The client-side shape of a ticket, as both the manage form and the inline editor send it. */
export type IncomingTicket = {
	/** The stored `_id.toString()` for an existing ticket. A new one carries a client-side id. */
	id: string
	title: string
	description?: string
	price: number
	requireApproval?: boolean
	/** Per-ticket capacity. `undefined` = unlimited, `0` = none available. */
	quantity?: number | null
	memberships?: string[]
	membershipInterval?: "month" | "year"
	membershipFreeMonths?: number
	/** Free days instead of months; setting either unit > 0 zeroes the other. */
	membershipFreeDays?: number
	/** @deprecated legacy mirror of `memberships` */
	includesPremium?: boolean
	/** "bid" = this ticket also takes bids; "fixed" turns that off; absent = unchanged. */
	pricingMode?: "bid" | "fixed"
	/** v1 fields — still accepted from an old tab, never stored. */
	bidMin?: number
	bidMax?: number
	/** Optional; `null` clears it, absent keeps what is stored. */
	bidSuggested?: number | null
	/** `false` hides the suggestion from guests; absent keeps what is stored (absent = show). */
	bidShowSuggested?: boolean
}

/**
 * Preserve-on-omit: an older client (or an autosave built from a stale form) may not send
 * `memberships` at all. Falling back to the stored value means such a save leaves the ticket
 * selling what it already sold, instead of silently un-bundling it.
 */
const resolveMemberships = (ticket: any, existing: any): string[] => {
	if (ticket.memberships !== undefined) return sanitizeMembershipKeys(ticket.memberships)
	if (ticket.includesPremium !== undefined) return ticket.includesPremium ? (["premium"] as const).slice() : []
	return ticketMemberships(existing)
}

export const ticketsById = (tickets: any[] | undefined) => {
	const map = new Map<string, any>()
	;(tickets || []).forEach((t: any) => map.set(t._id?.toString(), t))
	return map
}

/**
 * Turns the client's tickets into what gets stored, preserving everything that must survive an
 * edit. **This is the only implementation** — `update.ts` and the inline tickets endpoint both
 * call it, because getting any of it subtly wrong costs real money:
 *
 *  - Each ticket's existing `_id` is kept (the client's `ticket.id` IS the previous
 *    `_id.toString()`). Bookings reference tickets by `_id`, so regenerating one silently
 *    orphans every past purchase's ticket-type link.
 *  - A new Stripe price is minted ONLY when the ticket is new or its price actually changed.
 *  - `requireApproval`, `memberships` and `membershipInterval` are preserve-on-omit: undefined
 *    means "leave it alone", so a stale form can't wipe a per-ticket override or move an annual
 *    ticket back to monthly, which would quietly change what the next buyer's card is charged.
 */
export async function resolveTickets(existingTickets: any[] | undefined, tickets: IncomingTicket[]) {
	const existingTicketById = ticketsById(existingTickets)

	return await Promise.all(
		tickets.map(async (incoming) => {
			let ticket = incoming
			const existing = existingTicketById.get(ticket.id?.toString())

			// Takes bids — preserve-on-omit like every flag here: an absent `pricingMode` keeps what is
			// stored; "fixed" turns bidding off. `price` stays the NORMAL price and the ticket's own
			// approval flag governs normal purchases (a bid is forced to approval at checkout). A
			// ticket that takes bids sells no membership (`ticket-bid.ts`). v1's min/max are dropped.
			// The suggestion is OPTIONAL: a number sets it, `null` clears it, absent keeps the stored
			// one. `bidShowSuggested` is preserve-on-omit too and only ever written as a boolean.
			const takesBids = ticket.pricingMode === "bid" || (ticket.pricingMode === undefined && isBidTicket(existing))
			let bid: { bidSuggested?: number; bidShowSuggested?: boolean } | null = null
			if (takesBids) {
				const suggested =
					ticket.bidSuggested === null
						? null
						: ticket.bidSuggested !== undefined
							? Number(ticket.bidSuggested)
							: isBidTicket(existing)
								? bidSuggestedValue(existing)
								: null
				const show =
					typeof ticket.bidShowSuggested === "boolean"
						? ticket.bidShowSuggested
						: isBidTicket(existing) && typeof existing.bidShowSuggested === "boolean"
							? existing.bidShowSuggested
							: undefined
				bid = {
					...(suggested !== null && Number.isFinite(suggested) ? { bidSuggested: suggested } : {}),
					...(show !== undefined ? { bidShowSuggested: show } : {}),
				}
			}
			if (bid) ticket = { ...ticket, memberships: [], includesPremium: false }

			const priceChanged = !existing || Number(existing.price) !== ticket.price
			const stripeProductId = priceChanged
				? (
						await stripe.prices.create({
							// Math.round, not `* 100` alone: 19.99 * 100 is 1998.9999999999998 in floating
							// point, and Stripe rejects a non-integer unit_amount. Matches clone.ts.
							unit_amount: Math.round(ticket.price * 100),
							currency: "usd",
							product_data: { name: ticket.title },
						} as Stripe.PriceCreateParams)
				  ).id
				: existing.stripeProductId

			const resolvedRequireApproval =
				ticket.requireApproval !== undefined
					? ticket.requireApproval
					: existing?.requireApproval !== undefined
						? existing.requireApproval
						: undefined

			// Per-ticket capacity. Preserve-on-omit like the flags above — but note what counts as
			// "sent": only an ABSENT key falls through to the stored value. `null` and `""` are a
			// host clearing the field, which means "unlimited" and must overwrite whatever was
			// there, and `0` means "none available" and must overwrite it too. Same asymmetry as
			// `membershipFreeMonths` below, with one more state: this field can be cleared back
			// to unlimited, and `ticketQuantityLimit` returns null for exactly those inputs.
			const resolvedQuantity: number | null =
				ticket.quantity !== undefined
					? ticketQuantityLimit({ quantity: ticket.quantity })
					: existing?.quantity !== undefined
						? ticketQuantityLimit(existing)
						: null

			const resolvedMemberships = resolveMemberships(ticket, existing)

			const resolvedMembershipInterval =
				ticket.membershipInterval !== undefined
					? ticket.membershipInterval
					: existing?.membershipInterval !== undefined
						? existing.membershipInterval
						: undefined

			// Preserve-on-omit like the two above, then clamped through the shared resolver so a
			// hand-crafted 999 can't be stored and later quoted to a buyer as their free period.
			// `0` is stored as 0 rather than dropped: a host clearing the field is saying "no
			// months", which must overwrite the value that was there.
			let resolvedMembershipFreeMonths =
				ticket.membershipFreeMonths !== undefined
					? ticketMembershipFreeMonths({ membershipFreeMonths: ticket.membershipFreeMonths })
					: existing?.membershipFreeMonths !== undefined
						? ticketMembershipFreeMonths(existing)
						: undefined
			// Free DAYS — the same preserve-on-omit + clamp. The two units are exclusive: a positive
			// value SENT for one zeroes the other, so "14 days" replaces "2 months" and back. A client
			// that only knows months (the mobile app) and omits days leaves a stored day count alone.
			let resolvedMembershipFreeDays =
				ticket.membershipFreeDays !== undefined
					? ticketMembershipFreePeriod({ membershipFreeDays: ticket.membershipFreeDays }).days || 0
					: existing?.membershipFreeDays !== undefined
						? ticketMembershipFreePeriod({ membershipFreeDays: existing.membershipFreeDays }).days || 0
						: undefined
			if (Number(ticket.membershipFreeMonths) > 0 && resolvedMembershipFreeDays !== undefined) resolvedMembershipFreeDays = 0
			if (Number(ticket.membershipFreeDays) > 0 && resolvedMembershipFreeMonths !== undefined) resolvedMembershipFreeMonths = 0

			return {
				...(existing ? { _id: existing._id } : {}),
				name: ticket.title,
				desc: ticket.description,
				price: ticket.price.toFixed(2),
				stripeProductId,
				...(resolvedRequireApproval !== undefined ? { requireApproval: resolvedRequireApproval } : {}),
				// Omitted, not written as null: `undefined` IS how the schema spells unlimited, and
				// `update.ts` replaces the whole array, so leaving the key out clears the limit.
				...(resolvedQuantity !== null ? { quantity: resolvedQuantity } : {}),
				memberships: resolvedMemberships,
				...(!bid && resolvedMembershipInterval !== undefined ? { membershipInterval: resolvedMembershipInterval } : {}),
				...(!bid && resolvedMembershipFreeMonths !== undefined ? { membershipFreeMonths: resolvedMembershipFreeMonths } : {}),
				...(!bid && resolvedMembershipFreeDays !== undefined ? { membershipFreeDays: resolvedMembershipFreeDays } : {}),
				// Written alongside the array purely so the mobile app and any older reader still
				// see a bundled Premium ticket. The array is the authority.
				includesPremium: resolvedMemberships.includes("premium"),
				...(bid ? { pricingMode: "bid", ...bid } : {}),
			}
		}),
	)
}
