/**
 * Date poll rules shared by the web forms, the event page and the API. Pure — no mongoose.
 *
 * `datePoll.pollOptionConfigurableByJoinees` is the MOBILE app's field (same collection):
 * whether guests may add their own date to the poll. Absent means ALLOWED — the mobile
 * backend reads it as `!== false`, so the web must too, or one event would behave two ways.
 */
export type DatePollGuestOptionsFlag = { pollOptionConfigurableByJoinees?: boolean | null } | null | undefined

export function pollAllowsGuestOptions(poll: DatePollGuestOptionsFlag): boolean {
	return poll?.pollOptionConfigurableByJoinees !== false
}

/** Ceiling on options a poll may grow to through guest suggestions — keeps the list voteable. */
export const DATE_POLL_MAX_OPTIONS = 30
