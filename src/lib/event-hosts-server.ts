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
import { Users } from "@/models/userModal"
import { EventUsers } from "@/models/eventUsersModal"

export const normalizeCoHostEmail = (email: unknown): string => String(email || "").trim().toLowerCase()

/** One entry of the event page's "Hosted By". Public: a name and a photo, never an email or id. */
export type PublicEventHost = { name: string; image: string | null; isOwner: boolean }

type HostAccount = { _id: Types.ObjectId; email?: string; firstName?: string; lastName?: string; image?: string }

const fullName = (doc: HostAccount): string =>
	[doc.firstName, doc.lastName]
		.filter((s) => typeof s === "string" && s.trim())
		.map((s) => (s as string).trim())
		.join(" ")

/**
 * "Hosted By" on the event page (2026-12-15): the owner, then the co-hosts unless the owner
 * turned them off (`hideCoHosts`). Built from the ACCOUNTS — a waiting invite (no account yet)
 * isn't listed. A person with accounts in both collections is one entry (grouped by email); an
 * account with no name is skipped rather than shown as part of its email. An event with no
 * owner falls back to the legacy `host.name`. Never throws — [] on failure.
 */
export async function publicEventHosts(event: any): Promise<PublicEventHost[]> {
	try {
		const ownerId = event?.ownerId ? String(event.ownerId) : ""
		const coHostIds: string[] = event?.hideCoHosts === true ? [] : ((event?.coHostIds || []) as unknown[]).map(String)
		const ids = Array.from(new Set([ownerId, ...coHostIds].filter((id) => Types.ObjectId.isValid(id))))
		if (!ids.length) {
			const legacy = typeof event?.host?.name === "string" ? event.host.name.trim() : ""
			return legacy ? [{ name: legacy, image: null, isOwner: true }] : []
		}
		const objectIds = ids.map((id) => new Types.ObjectId(id))
		const fields = "_id email firstName lastName image"
		const [u, eu] = await Promise.all([
			Users.find({ _id: { $in: objectIds } }).select(fields).lean<HostAccount[]>(),
			EventUsers.find({ _id: { $in: objectIds } }).select(fields).lean<HostAccount[]>(),
		])
		const docs = [...u, ...eu]
		const ownerEmail = normalizeCoHostEmail(docs.find((d) => String(d._id) === ownerId)?.email)

		// One entry per person (email), keeping the first account with a name and the first photo.
		const byPerson = new Map<string, PublicEventHost>()
		for (const id of ids) {
			for (const doc of docs.filter((d) => String(d._id) === id)) {
				const key = normalizeCoHostEmail(doc.email) || id
				const isOwner = !!ownerEmail && key === ownerEmail
				const name = fullName(doc)
				const image = typeof doc.image === "string" && doc.image.trim() ? doc.image.trim() : null
				const existing = byPerson.get(key)
				if (!existing) {
					if (name) byPerson.set(key, { name, image, isOwner })
				} else if (!existing.image && image) {
					existing.image = image
				}
			}
		}
		// Owner first, then the co-hosts in the order they were added.
		return Array.from(byPerson.values()).sort((a, b) => Number(b.isOwner) - Number(a.isOwner))
	} catch (error: any) {
		console.error("[event hosts]", error?.message || error)
		return []
	}
}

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
