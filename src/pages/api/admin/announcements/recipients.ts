import type { NextApiRequest, NextApiResponse } from "next"
import { ensureDbConnected } from "@/configs/database"
import { collectAttendees, parseEventIds, requireAdminSession } from "@/lib/attendee-mail-server"
import { ANNOUNCEMENT_MAX_EVENTS } from "@/lib/event-announcements"

/**
 * POST /api/admin/announcements/recipients { eventIds } — admin only.
 *
 * Who the announcement email would go to: BOOKED guests of the chosen events (a live booking, by
 * exclusion — `checked_in` counts; pending/cancelled don't), one row per address across all of
 * them. POST, not GET: "all past events" is hundreds of ids, too long for a query string.
 */
export default async function handler(req: NextApiRequest, res: NextApiResponse) {
	if (req.method !== "POST") return res.status(405).json({ error: "Method not allowed" })
	await ensureDbConnected()
	const session = await requireAdminSession(req, res)
	if (!session) return

	const eventIds = parseEventIds(req.body?.eventIds).slice(0, ANNOUNCEMENT_MAX_EVENTS)
	const attendees = await collectAttendees(eventIds, ["booked"])
	return res.status(200).json({
		count: attendees.length,
		data: attendees.map((a) => ({ email: a.email, name: a.name, events: a.sources.map((s) => s.eventName) })),
	})
}
