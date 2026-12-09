import type { NextApiRequest, NextApiResponse } from "next"
import { Types } from "mongoose"
import dayjs from "dayjs"
import utc from "dayjs/plugin/utc"
import timezone from "dayjs/plugin/timezone"
import { ensureDbConnected } from "@/configs/database"
import { Events } from "@/models/events"
import { EVENT_OPTION_FIELDS, requireAdminSession, toEventOption } from "@/lib/attendee-mail-server"
import { isAdminRole } from "@/lib/default-referral-codes"
import { getEventStatus } from "@/utils/eventSort"
import { getEventZone } from "@/utils/eventTime"

dayjs.extend(utc)
dayjs.extend(timezone)

/**
 * GET /api/admin/announcements/events — admin only.
 *
 * Every PAST event CREATED BY AN ADMIN or super admin (the CEO's rule: announcements go on Jetzy's
 * own events, never a host's), newest first, each with the `year` it took place so the page can
 * filter by year and "Select all".
 *
 *  - "Past" is `getEventStatus` — the same rule as the ENDED badge everywhere else. Drafts are
 *    excluded (`$ne`, since events from before the field carry no status).
 *  - The creator is `ownerId`, looked up in BOTH `Users` and `EventUsers` (an owner may be in
 *    either). Events owned by a regular user are dropped here.
 *  - Events with NO known creator (no `ownerId` — created before ownership was recorded — or an
 *    owner account that no longer exists) come back flagged `creatorUnknown: true`; the page hides
 *    them unless the admin ticks "Include older events with no creator recorded".
 *  - `year` is the start date's year IN THE EVENT'S ZONE (a 31 Dec 11pm New York event is that
 *    year, not the next one in UTC).
 */
export default async function handler(req: NextApiRequest, res: NextApiResponse) {
	if (req.method !== "GET") return res.status(405).json({ error: "Method not allowed" })
	await ensureDbConnected()
	const session = await requireAdminSession(req, res)
	if (!session) return

	const now = new Date()
	// Coarse Mongo prefilter — a past event has a start or end before now. `getEventStatus` decides.
	const events = await Events.find({
		isDeleted: false,
		status: { $ne: "draft" },
		$or: [{ startsOn: { $lt: now } }, { endsOn: { $lt: now } }],
	})
		.select(`${EVENT_OPTION_FIELDS} hasEndTime ownerId`)
		.sort({ startsOn: -1, createdAt: -1 })
		.limit(5000)
		.lean()
	const past = (events as any[]).filter((e) => getEventStatus(e, now.getTime()) === "past")

	// Owner roles, both account collections. EventUsers first so a `Users` doc with the same id
	// wins — `findUserRecord`'s order.
	const ownerIds = Array.from(new Set(past.map((e) => e.ownerId && String(e.ownerId)).filter((id) => id && Types.ObjectId.isValid(id)))).map(
		(id) => new Types.ObjectId(id as string),
	)
	const { Users } = await import("@/models/userModal")
	const { EventUsers } = await import("@/models/eventUsersModal")
	const [eventUsers, users] = await Promise.all([
		EventUsers.find({ _id: { $in: ownerIds } }).select("role").lean(),
		Users.find({ _id: { $in: ownerIds } }).select("role").lean(),
	])
	const roleById = new Map<string, unknown>()
	for (const d of [...(eventUsers as any[]), ...(users as any[])]) roleById.set(String(d._id), d.role)

	const data = past.flatMap((e) => {
		const ownerKey = e.ownerId ? String(e.ownerId) : ""
		const known = ownerKey && roleById.has(ownerKey)
		if (known && !isAdminRole(roleById.get(ownerKey))) return [] // a host's event
		const when = e.startsOn || e.endsOn
		const year = when ? dayjs(when).tz(getEventZone(e.timezone || "UTC")).year() : null
		return [{ ...toEventOption(e), year, ...(known ? {} : { creatorUnknown: true }) }]
	})
	return res.status(200).json({ data })
}
