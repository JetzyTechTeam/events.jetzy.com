/**
 * A membership's free period, in MONTHS or DAYS — never both.
 *
 * Months were the only unit until the CEO moved Jetzy Select Concierge to a 14-day trial
 * (2026-12-18, matching selectmember.jetzy.com). Everything that used to carry `trialMonths`
 * (ticket field, checkout lines, booking membership rows, Stripe `trial_end`, emails, displays)
 * now carries `trialMonths` OR `trialDays`, and reads them through this file.
 *
 * Months are CALENDAR months (Jan 31 + 1 month = end of Feb), exactly as `dayjs().add(n, "month")`
 * and the old `setMonth` did, so every date already promised stays the same. Days are plain days.
 *
 * Pure — imported by components and API routes alike.
 */

export type FreePeriod = { months?: number; days?: number }

/** Concierge's standing offer to a first-time member with no other free period (CEO, 2026-12-18). */
export const CONCIERGE_DEFAULT_FREE_DAYS = 14

/** The day lengths a host may pick on a ticket, beside 1–12 months. */
export const TICKET_FREE_DAY_OPTIONS = [14] as const
export const MAX_FREE_DAYS = 90

const whole = (n: unknown): number => {
	const v = Math.floor(Number(n))
	return Number.isFinite(v) && v > 0 ? v : 0
}

/** Normalised: months win when a stale record somehow holds both (never written that way). */
export function normalizeFreePeriod(p?: FreePeriod | null): FreePeriod {
	const months = whole(p?.months)
	if (months > 0) return { months }
	const days = Math.min(whole(p?.days), MAX_FREE_DAYS)
	return days > 0 ? { days } : {}
}

export const hasFreePeriod = (p?: FreePeriod | null): boolean => {
	const n = normalizeFreePeriod(p)
	return !!(n.months || n.days)
}

/** The row/line shape used everywhere money moves: `trialMonths` / `trialDays`. */
export const freePeriodFromRow = (row?: { trialMonths?: unknown; trialDays?: unknown } | null): FreePeriod =>
	normalizeFreePeriod({ months: whole(row?.trialMonths), days: whole(row?.trialDays) })

/** The same period as row fields, for spreading into a line / booking row / metadata. Empty when none. */
export function freePeriodRowFields(p?: FreePeriod | null): { trialMonths?: number; trialDays?: number } {
	const n = normalizeFreePeriod(p)
	if (n.months) return { trialMonths: n.months }
	if (n.days) return { trialDays: n.days }
	return {}
}

/** When the free period ends — the first real charge. */
export function freePeriodEndsAt(p: FreePeriod | null | undefined, from: Date = new Date()): Date {
	const n = normalizeFreePeriod(p)
	const end = new Date(from.getTime())
	if (n.months) {
		// Calendar months with the end-of-month clamp dayjs applies (Jan 31 + 1 → Feb 28/29), so this
		// matches the `trial_end` startMembershipSubscription has always created.
		const day = end.getDate()
		end.setDate(1)
		end.setMonth(end.getMonth() + n.months)
		const lastDay = new Date(end.getFullYear(), end.getMonth() + 1, 0).getDate()
		end.setDate(Math.min(day, lastDay))
	} else if (n.days) {
		end.setDate(end.getDate() + n.days)
	}
	return end
}

/** "14 days" / "1 month" / "3 months"; "" when none. */
export function freePeriodLabel(p?: FreePeriod | null): string {
	const n = normalizeFreePeriod(p)
	if (n.months) return `${n.months} ${n.months === 1 ? "month" : "months"}`
	if (n.days) return `${n.days} ${n.days === 1 ? "day" : "days"}`
	return ""
}

/** "14-day" / "1-month" — for "your 14-day free trial". */
export function freePeriodAdjective(p?: FreePeriod | null): string {
	const n = normalizeFreePeriod(p)
	if (n.months) return `${n.months}-month`
	if (n.days) return `${n.days}-day`
	return ""
}

/** The longer of two offers (they never stack). Compared by the date each would end on. */
export function largerFreePeriod(a?: FreePeriod | null, b?: FreePeriod | null): FreePeriod {
	const na = normalizeFreePeriod(a)
	const nb = normalizeFreePeriod(b)
	if (!hasFreePeriod(na)) return nb
	if (!hasFreePeriod(nb)) return na
	const from = new Date()
	return freePeriodEndsAt(nb, from).getTime() > freePeriodEndsAt(na, from).getTime() ? nb : na
}

/** Stable key for comparing two periods (select values, dirty checks). */
export const freePeriodKey = (p?: FreePeriod | null): string => {
	const n = normalizeFreePeriod(p)
	return n.months ? `m${n.months}` : n.days ? `d${n.days}` : ""
}

export const freePeriodFromKey = (key: string): FreePeriod => {
	const m = /^([md])(\d+)$/.exec(key || "")
	if (!m) return {}
	return normalizeFreePeriod(m[1] === "m" ? { months: Number(m[2]) } : { days: Number(m[2]) })
}
