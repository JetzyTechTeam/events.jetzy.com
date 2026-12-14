/**
 * SERVER ONLY — co-host invites (2026-12-14). The pure host checks live in `event-hosts.ts`.
 *
 * The owner can add ANY email as a co-host, account or not. Every added email is kept,
 * lowercased, in `event.coHostEmails`; the host checks only read `coHostIds`. This turns
 * the first into the second: on sign-in, the signed-in account's id is added to every event
 * that invited its email.
 *
 * Runs on EVERY sign-in, not just the first one. A person can have one account in `Users` and
 * another in `EventUsers`, and the session `_id` can come from either. So whichever account they
 * sign in with also becomes a co-host.
 */
import { Types } from "mongoose"
import { Events } from "@/models/events"

export const normalizeCoHostEmail = (email: unknown): string => String(email || "").trim().toLowerCase()

/** Add this account to every event whose co-host invites include its email. Never throws. */
export async function claimCoHostInvites(userId: unknown, email: unknown): Promise<void> {
	try {
		const key = normalizeCoHostEmail(email)
		const id = String(userId || "")
		if (!key || !Types.ObjectId.isValid(id)) return
		const oid = new Types.ObjectId(id)
		await Events.updateMany(
			{ coHostEmails: key, coHostIds: { $ne: oid }, isDeleted: { $ne: true } },
			{ $addToSet: { coHostIds: oid } },
		)
	} catch (error: any) {
		console.error("[co-host claim]", error?.message || error)
	}
}
