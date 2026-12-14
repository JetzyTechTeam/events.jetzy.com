import type { NextApiRequest, NextApiResponse } from "next"
import { getServerSession } from "next-auth"
import { Types } from "mongoose"
import { authOptions } from "@/pages/api/auth/[...nextauth]"
import { sendResponse } from "@Jetzy/lib/helpers"
import { ResCode } from "@Jetzy/lib/responseCodes"
import { ensureDbConnected } from "@/configs/database"
import { Events } from "@/models/events"
import { Users } from "@/models/userModal"
import { EventUsers } from "@/models/eventUsersModal"
import {
	canEditCoHosts,
	canManageEvent,
	CO_HOST_ROLE_LABELS,
	coHostRoleEntry,
	hostPermissions,
	HOST_PERMISSION_INFO,
	isEventCoHost,
	MAX_CO_HOSTS,
	normalizeCoHostRole,
	type CoHostRoleKey,
	type HostPermission,
} from "@/lib/event-hosts"
import { escapeRegExp } from "@/utils/text"
import { normalizeCoHostEmail } from "@/lib/event-hosts-server"

/**
 * Co-hosts of an event (2026-12-14).
 *
 *  GET    — any host or admin: the owner, the co-hosts, and what the caller may do.
 *  POST   { email } — owner or admin: add that email as a co-host. Any email: with no account yet
 *                     it is an INVITE, which turns into access when they sign in with it.
 *  PATCH  { email, role, permissions? } — owner or admin: change a co-host's ROLE.
 *  PATCH  { hideCoHosts: boolean } — owner or admin: list the co-hosts under "Hosted By" on the
 *                     event page, or not (`publicEventHosts`). Access is unaffected either way.
 *  DELETE { email } — owner or admin removes anyone; a co-host may remove THEMSELVES (leave).
 *
 * ROLES: `coHostRoles[{ email, role, permissions }]`, keyed by lowercased email like
 * `coHostEmails` (src/lib/event-hosts.ts). POST writes one (default Full access); removing a
 * co-host pulls it with the rest.
 *
 * A co-host is stored as EVERY account id with that email, in `Users` and `EventUsers` — the
 * session `_id` comes from either collection depending on the sign-in path. The list groups ids
 * back into people by lowercased email.
 *
 * Every added email is ALSO kept in `coHostEmails` (lowercased), the source of truth for "who
 * was invited". Sign-in adds the account's id to `coHostIds` (`claimCoHostInvites`, called from
 * the NextAuth jwt callback), and so does any read here that finds an account for a waiting
 * invite (someone who signed up in the mobile app). Removing a co-host pulls BOTH, or their
 * next sign-in would add them back.
 */

type Person = {
	email: string
	name: string
	isYou: boolean
	pending?: boolean
	/** Co-hosts only. null = no role entry (base access only — "View only"). */
	role?: CoHostRoleKey | null
	permissions?: HostPermission[]
}
type AccountDoc = { _id: Types.ObjectId; email?: string; firstName?: string; lastName?: string }

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
const ACCOUNT_FIELDS = "_id email firstName lastName"

const displayName = (doc: AccountDoc | undefined, email: string) =>
	[doc?.firstName, doc?.lastName]
		.filter((s) => typeof s === "string" && s.trim())
		.map((s) => (s as string).trim())
		.join(" ") || email.split("@")[0]

/** Every account (both collections) with this email, case-insensitively. */
async function accountsByEmail(email: string): Promise<AccountDoc[]> {
	const match = { email: { $regex: `^${escapeRegExp(email)}$`, $options: "i" }, isDeleted: { $ne: true } }
	const [u, eu] = await Promise.all([
		Users.find(match).select(ACCOUNT_FIELDS).lean<AccountDoc[]>(),
		EventUsers.find(match).select(ACCOUNT_FIELDS).lean<AccountDoc[]>(),
	])
	return [...u, ...eu]
}

/** Accounts behind a list of ids (both collections). */
async function accountsByIds(ids: unknown[]): Promise<AccountDoc[]> {
	const objectIds = ids.map((id) => String(id)).filter((id) => Types.ObjectId.isValid(id)).map((id) => new Types.ObjectId(id))
	if (!objectIds.length) return []
	const [u, eu] = await Promise.all([
		Users.find({ _id: { $in: objectIds } }).select(ACCOUNT_FIELDS).lean<AccountDoc[]>(),
		EventUsers.find({ _id: { $in: objectIds } }).select(ACCOUNT_FIELDS).lean<AccountDoc[]>(),
	])
	return [...u, ...eu]
}

/**
 * The co-hosts as people, one row per email: accounts behind `coHostIds`, plus every invited
 * email in `coHostEmails` with no account among them yet. An invite whose email now HAS an
 * account (signed up elsewhere since) is claimed here and listed as a co-host.
 */
async function coHostPeople(event: any, sessionEmail: string): Promise<Person[]> {
	const docs = await accountsByIds(event?.coHostIds || [])
	const byEmail = new Map<string, Person>()
	const add = (doc: AccountDoc) => {
		const email = String(doc.email || "").trim()
		if (!email) return
		const key = email.toLowerCase()
		const existing = byEmail.get(key)
		const name = displayName(doc, email)
		// Prefer a real name over the email-derived fallback when the two records differ.
		if (!existing || existing.name === email.split("@")[0]) {
			byEmail.set(key, { email, name, isYou: !!sessionEmail && key === sessionEmail })
		}
	}
	docs.forEach(add)

	const waiting = Array.from(new Set(((event?.coHostEmails || []) as unknown[]).map(normalizeCoHostEmail))).filter(
		(key) => key && !byEmail.has(key),
	)
	for (const key of waiting) {
		const accounts = await accountsByEmail(key)
		if (accounts.length) {
			await Events.updateOne({ _id: event._id }, { $addToSet: { coHostIds: { $each: accounts.map((a) => a._id) } } })
			accounts.forEach(add)
		} else {
			byEmail.set(key, { email: key, name: key, isYou: !!sessionEmail && key === sessionEmail, pending: true })
		}
	}

	for (const [key, person] of Array.from(byEmail.entries())) {
		const entry = coHostRoleEntry(event, key)
		person.role = entry?.role ?? null
		person.permissions = entry?.permissions ?? []
	}

	// Joined co-hosts first, then waiting invites; each alphabetically.
	return Array.from(byEmail.values()).sort((a, b) => Number(!!a.pending) - Number(!!b.pending) || a.name.localeCompare(b.name))
}

async function ownerPerson(event: any, sessionEmail: string): Promise<Person | null> {
	if (!event?.ownerId) return null
	const [doc] = await accountsByIds([event.ownerId])
	if (!doc?.email) return null
	return { email: doc.email, name: displayName(doc, doc.email), isYou: !!sessionEmail && doc.email.toLowerCase() === sessionEmail }
}

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
	if (req.method !== "GET" && req.method !== "POST" && req.method !== "PATCH" && req.method !== "DELETE") {
		res.setHeader("Allow", "GET, POST, PATCH, DELETE")
		return sendResponse(res, null, "Method not allowed", false, ResCode.METHOD_NOT_ALLOWED)
	}

	await ensureDbConnected()

	const session = await getServerSession(req, res, authOptions)
	if (!session) return sendResponse(res, null, "Unauthorized. Please login.", false, ResCode.UNAUTHORIZED)

	const { eventId } = req.query as { eventId: string }
	if (!eventId || !Types.ObjectId.isValid(eventId)) return sendResponse(res, null, "Invalid event id.", false, ResCode.BAD_REQUEST)

	const userId = (session.user as any)?._id?.toString()
	const role = (session.user as any)?.role
	const sessionEmail = String(session.user?.email || "").trim().toLowerCase()

	const loadEvent = () => Events.findOne({ _id: new Types.ObjectId(eventId), isDeleted: false }).select("_id name ownerId coHostIds coHostEmails coHostRoles hideCoHosts").lean<any>()

	try {
		const event = await loadEvent()
		if (!event) return sendResponse(res, null, "Event not found.", false, ResCode.NOT_FOUND)
		if (!canManageEvent(event, userId, role)) return sendResponse(res, null, "Access denied.", false, ResCode.FORBIDDEN)

		const respond = async (ev: any, message: string) => {
			const [owner, coHosts] = await Promise.all([ownerPerson(ev, sessionEmail), coHostPeople(ev, sessionEmail)])
			return sendResponse(
				res,
				{
					owner,
					coHosts,
					canEdit: canEditCoHosts(ev, userId, role),
					isCoHost: isEventCoHost(ev, userId),
					max: MAX_CO_HOSTS,
					// What the CALLER may do: "all" (owner / admin) or their own modules.
					myPermissions: hostPermissions(ev, session.user as any) ?? [],
					// "Hosted By" on the event page lists the co-hosts unless this is true.
					hideCoHosts: ev?.hideCoHosts === true,
				},
				message,
				true,
				ResCode.OK,
			)
		}

		if (req.method === "GET") return respond(event, "Co-hosts.")

		// The event page's "Hosted By" switch — no email in the body.
		if (req.method === "PATCH" && typeof req.body?.hideCoHosts === "boolean" && !req.body?.email) {
			if (!canEditCoHosts(event, userId, role)) {
				return sendResponse(res, null, "Only the event owner or an admin can change this.", false, ResCode.FORBIDDEN)
			}
			const hide = req.body.hideCoHosts === true
			await Events.updateOne({ _id: event._id }, hide ? { $set: { hideCoHosts: true } } : { $unset: { hideCoHosts: "" } })
			return respond(await loadEvent(), hide ? "Co-hosts are hidden on the event page." : "Co-hosts are shown on the event page.")
		}

		const email = String(req.body?.email || "").trim()
		if (!EMAIL_RE.test(email)) return sendResponse(res, null, "Enter a valid email address.", false, ResCode.BAD_REQUEST)
		const key = email.toLowerCase()

		// One write for a role: drop this email's entry, then add the new one (two updates —
		// Mongo can't $pull and $push the same array in one).
		const writeRole = async (r: { role: CoHostRoleKey; permissions: HostPermission[] }) => {
			await Events.updateOne({ _id: event._id }, { $pull: { coHostRoles: { email: key } } })
			await Events.updateOne({ _id: event._id }, { $push: { coHostRoles: { email: key, role: r.role, permissions: r.permissions } } })
		}

		if (req.method === "PATCH") {
			if (!canEditCoHosts(event, userId, role)) {
				return sendResponse(res, null, "Only the event owner or an admin can change a co-host's access.", false, ResCode.FORBIDDEN)
			}
			const current = await coHostPeople(event, sessionEmail)
			if (!current.some((p) => p.email.toLowerCase() === key)) {
				return sendResponse(res, null, "That person isn't a co-host of this event.", false, ResCode.NOT_FOUND)
			}
			const next = normalizeCoHostRole(req.body)
			if ("error" in next) return sendResponse(res, null, next.error, false, ResCode.BAD_REQUEST)
			await writeRole(next)
			return respond(await loadEvent(), `Access updated: ${CO_HOST_ROLE_LABELS[next.role]}.`)
		}

		if (req.method === "POST") {
			if (!canEditCoHosts(event, userId, role)) {
				return sendResponse(res, null, "Only the event owner or an admin can add co-hosts.", false, ResCode.FORBIDDEN)
			}
			const roleIn = normalizeCoHostRole(req.body)
			if ("error" in roleIn) return sendResponse(res, null, roleIn.error, false, ResCode.BAD_REQUEST)
			const accounts = await accountsByEmail(email)
			const owner = await ownerPerson(event, sessionEmail)
			if ((owner && owner.email.toLowerCase() === key) || accounts.some((a) => event.ownerId && String(a._id) === String(event.ownerId))) {
				return sendResponse(res, null, "That's the event owner — they already manage it.", false, ResCode.BAD_REQUEST)
			}

			const current = await coHostPeople(event, sessionEmail)
			const already = current.some((p) => p.email.toLowerCase() === key)
			if (!already && current.length >= MAX_CO_HOSTS) {
				return sendResponse(res, null, `An event can have up to ${MAX_CO_HOSTS} co-hosts.`, false, ResCode.BAD_REQUEST)
			}

			// The email always goes on the invite list; the ids of any accounts it has go on now.
			// $addToSet even when "already": a second account under the same email (signed up on the
			// other platform since) gets added too.
			await Events.updateOne(
				{ _id: event._id },
				{
					$addToSet: {
						coHostEmails: key,
						...(accounts.length ? { coHostIds: { $each: accounts.map((a) => a._id) } } : {}),
					},
				},
			)
			await writeRole(roleIn)
			const updated = await loadEvent()

			if (!already) {
				const { sendCoHostAdded } = await import("@/lib/send-grid")
				const first = accounts.find((a) => a.firstName) || accounts[0]
				await sendCoHostAdded({
					email: first?.email || email,
					firstName: first?.firstName,
					hasAccount: accounts.length > 0,
					roleLabel: CO_HOST_ROLE_LABELS[roleIn.role],
					abilities: roleIn.permissions.map((p) => HOST_PERMISSION_INFO[p].label),
					addedByName: (session.user as any)?.name || (session.user as any)?.fullName,
					event: { _id: event._id, name: event.name || "your event" },
				})
			}
			return respond(
				updated,
				already
					? "Already a co-host."
					: accounts.length
						? "Co-host added."
						: "Invite sent. They'll become a co-host when they sign in with this email.",
			)
		}

		// DELETE
		const leavingSelf = isEventCoHost(event, userId) && key === sessionEmail
		if (!canEditCoHosts(event, userId, role) && !leavingSelf) {
			return sendResponse(res, null, "Only the event owner or an admin can remove co-hosts.", false, ResCode.FORBIDDEN)
		}
		// Every co-host id whose account has this email — plus any account found by email now.
		const listed = await accountsByIds(event.coHostIds || [])
		const ids = [
			...listed.filter((a) => String(a.email || "").toLowerCase() === key).map((a) => a._id),
			...(await accountsByEmail(email)).map((a) => a._id),
		]
		// Pull the email too, or their next sign-in would claim the invite again.
		await Events.updateOne(
			{ _id: event._id },
			{ $pull: { coHostEmails: key, coHostRoles: { email: key }, ...(ids.length ? { coHostIds: { $in: ids } } : {}) } },
		)
		const updated = await loadEvent()
		return respond(updated, leavingSelf ? "You left this event." : "Co-host removed.")
	} catch (error: any) {
		console.error("[co-hosts]", error?.message || error)
		return sendResponse(res, null, "Something went wrong. Please try again.", false, ResCode.INTERNAL_SERVER_ERROR)
	}
}
