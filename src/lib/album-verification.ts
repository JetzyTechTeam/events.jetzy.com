import crypto from "crypto"
import { Types } from "mongoose"
import { AlbumVerification } from "@/models/events/album-verification"

/** A code is good for 10 minutes. Long enough to find the email, short enough to matter. */
export const CODE_TTL_MS = 10 * 60 * 1000
/** Wrong guesses allowed before the code is dead. 6 digits / 5 tries is not brute-forceable. */
export const MAX_ATTEMPTS = 5
/** How long before another code can be sent to the same address. */
export const RESEND_COOLDOWN_MS = 60 * 1000

export type ConsumeResult = { ok: true } | { ok: false; reason: "invalid" | "expired" | "locked" }

/**
 * What a pending code is for.
 *
 * The same (event, email) pair can legitimately have two codes in flight — one to open a photo
 * album, one to buy Premium from a shared referral link — and without this they overwrite each
 * other, so requesting the second silently kills the first.
 *
 * `"album"` also matches rows written before this existed, which carry no `purpose` at all. That
 * is a filter, not a backfill: the old rows expire within ten minutes anyway.
 */
export type CodePurpose = "album" | "premium" | "ticket" | "login"

const purposeFilter = (purpose: CodePurpose) =>
	purpose === "album" ? { purpose: { $in: ["album", null] } } : { purpose }

/**
 * The event half of the key, or NULL when there isn't one.
 *
 * Buying Premium from `/premium`, `/subscribe` or the paywall modal has no event at all, so the
 * pair is (null, email). Null is stored, not omitted — `{ eventId: null }` also matches a row
 * where the field is absent, so this reads back either way.
 */
const eventKey = (eventId: string | null) => (eventId ? new Types.ObjectId(eventId) : null)

/** Cryptographically random 6-digit code — `Math.random()` is not suitable for a secret. */
function generateCode(): string {
	return crypto.randomInt(100000, 1000000).toString()
}

/**
 * Issues (or re-issues) the pending code for one (event, email).
 *
 * Returns `null` while the resend cooldown is still running so the caller can answer 429
 * without sending a second email. One row per pair, overwritten — an older code stops
 * working the moment a new one is sent.
 */
export async function issueAlbumCode(
	eventId: string | null,
	email: string,
	purpose: CodePurpose = "album",
): Promise<{ code: string } | null> {
	// Server-only helper: connect before querying so a caller that forgot its own guard
	// cannot race a cold start. Idempotent — a no-op once `readyState === 1`.
	const { ensureDbConnected } = await import("@/configs/database")
	await ensureDbConnected()

	const now = Date.now()
	const filter = { eventId: eventKey(eventId), email, ...purposeFilter(purpose) }

	const existing = await AlbumVerification.findOne(filter).sort({ createdAt: -1 }).lean()
	if (existing?.lastSentAt && now - new Date(existing.lastSentAt).getTime() < RESEND_COOLDOWN_MS) {
		return null
	}

	const code = generateCode()
	await AlbumVerification.updateOne(
		filter,
		{
			$set: {
				code,
				// Written explicitly rather than relying on the filter: an upsert built from
				// `{ $in: [...] }` would insert the operator, not a value.
				purpose,
				expiresAt: new Date(now + CODE_TTL_MS),
				attempts: 0,
				lastSentAt: new Date(now),
			},
		},
		{ upsert: true },
	)

	return { code }
}

/**
 * Checks a submitted code and spends it.
 *
 * A correct code is deleted, so it works exactly once. A wrong one burns an attempt, which
 * is what stops someone walking the 6-digit space inside the TTL.
 */
export async function consumeAlbumCode(
	eventId: string | null,
	email: string,
	code: string,
	purpose: CodePurpose = "album",
): Promise<ConsumeResult> {
	const { ensureDbConnected } = await import("@/configs/database")
	await ensureDbConnected()

	const filter = { eventId: eventKey(eventId), email, ...purposeFilter(purpose) }
	const row = await AlbumVerification.findOne(filter).sort({ createdAt: -1 })

	if (!row) return { ok: false, reason: "expired" }
	if ((row.attempts ?? 0) >= MAX_ATTEMPTS) return { ok: false, reason: "locked" }
	if (new Date(row.expiresAt).getTime() < Date.now()) return { ok: false, reason: "expired" }

	if (row.code !== code) {
		await AlbumVerification.updateOne({ _id: row._id }, { $inc: { attempts: 1 } })
		// Report the lock on the attempt that reaches the cap, not one request later.
		return { ok: false, reason: (row.attempts ?? 0) + 1 >= MAX_ATTEMPTS ? "locked" : "invalid" }
	}

	await AlbumVerification.deleteOne({ _id: row._id })
	return { ok: true }
}

/** Message for a failed check. Never states whether the address has an account. */
export function consumeFailureMessage(reason: "invalid" | "expired" | "locked"): string {
	if (reason === "locked") return "Too many incorrect attempts. Request a new code."
	if (reason === "expired") return "That code has expired. Request a new one."
	return "That code is incorrect."
}
