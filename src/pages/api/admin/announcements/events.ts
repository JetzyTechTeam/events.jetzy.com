import type { NextApiRequest, NextApiResponse } from "next"
import { ensureDbConnected } from "@/configs/database"
import { Events } from "@/models/events"
import { EVENT_OPTION_FIELDS, requireAdminSession, toEventOption } from "@/lib/attendee-mail-server"
import { getEventStatus } from "@/utils/eventSort"

/**
 * GET /api/admin/announcements/events — admin only.
 *
 * Every PAST event (the ones a banner goes on), newest first, so the page can offer "Select all past
 * events". "Past" is `getEventStatus` — the same rule as the ENDED badge everywhere else. Drafts are
 * excluded (`$ne`, since events from before the field carry no status). Filtered on the page.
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
		.select(`${EVENT_OPTION_FIELDS} hasEndTime`)
		.sort({ startsOn: -1, createdAt: -1 })
		.limit(5000)
		.lean()

	const data = (events as any[]).filter((e) => getEventStatus(e, now.getTime()) === "past").map(toEventOption)
	return res.status(200).json({ data })
}
