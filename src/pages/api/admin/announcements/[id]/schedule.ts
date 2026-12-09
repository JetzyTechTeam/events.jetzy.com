import type { NextApiRequest, NextApiResponse } from "next"
import { Types } from "mongoose"
import { ensureDbConnected } from "@/configs/database"
import { EventAnnouncements } from "@/models/admin/event-announcements"
import { requireAdminSession } from "@/lib/attendee-mail-server"
import { ANNOUNCEMENT_SCHEDULE_MAX_DAYS } from "@/lib/event-announcements"
import { stripHtml } from "@/utils/text"

/**
 * /api/admin/announcements/:id/schedule — admin only.
 *   POST   { scheduledAt } — schedule (or reschedule) the email. Records which admin did it.
 *   DELETE                 — cancel the schedule; the email goes back to "not sent".
 *
 * Only before the first round has gone. The email text stays editable while scheduled; the
 * recipient list is built when it STARTS, so people who book in the meantime are included.
 * The cron (`/api/cron/announcements`) starts it once `scheduledAt` has passed.
 */
export default async function handler(req: NextApiRequest, res: NextApiResponse) {
	if (req.method !== "POST" && req.method !== "DELETE") return res.status(405).json({ error: "Method not allowed" })
	await ensureDbConnected()
	const session = await requireAdminSession(req, res)
	if (!session) return

	const id = String(req.query.id || "")
	if (!Types.ObjectId.isValid(id)) return res.status(400).json({ error: "Invalid announcement." })
	const _id = new Types.ObjectId(id)
	const doc: any = await EventAnnouncements.findOne({ _id, isDeleted: { $ne: true } }).lean()
	if (!doc) return res.status(404).json({ error: "This announcement no longer exists." })
	if (doc.emailStatus === "sending" || doc.emailStatus === "sent") {
		return res.status(409).json({ error: "This email has already started sending, so its schedule can't change." })
	}

	if (req.method === "DELETE") {
		await EventAnnouncements.updateOne(
			{ _id, emailStatus: "scheduled" },
			{ $unset: { emailStatus: "", scheduledAt: "", scheduledBy: "", scheduledByEmail: "" } },
		)
		return res.status(200).json({ message: "Schedule cancelled. The email hasn't been sent." })
	}

	const when = new Date(req.body?.scheduledAt)
	if (Number.isNaN(when.getTime())) return res.status(400).json({ error: "Pick a date and time." })
	const now = Date.now()
	if (when.getTime() < now + 60_000) return res.status(400).json({ error: "Pick a time at least a minute from now." })
	if (when.getTime() > now + ANNOUNCEMENT_SCHEDULE_MAX_DAYS * 86_400_000) {
		return res.status(400).json({ error: `Schedule at most ${ANNOUNCEMENT_SCHEDULE_MAX_DAYS} days ahead.` })
	}
	if (!(doc.emailSubject || "").trim() || !stripHtml(doc.emailMessage || "").trim()) {
		return res.status(400).json({ error: "Write the email subject and message, and save, before scheduling." })
	}
	if (!doc.eventIds?.length) return res.status(400).json({ error: "Pick at least one event first." })

	const userId = (session.user as any)?._id?.toString()
	const updated = await EventAnnouncements.findOneAndUpdate(
		{ _id, $or: [{ emailStatus: { $exists: false } }, { emailStatus: null }, { emailStatus: "scheduled" }] },
		{
			$set: {
				emailStatus: "scheduled",
				scheduledAt: when,
				...(userId && Types.ObjectId.isValid(userId) ? { scheduledBy: new Types.ObjectId(userId) } : {}),
				scheduledByEmail: (session.user as any)?.email,
			},
		},
		{ new: true },
	).lean()
	if (!updated) return res.status(409).json({ error: "This email has already started sending." })
	return res.status(200).json({ message: "Scheduled.", scheduledAt: when.toISOString(), scheduledByEmail: (session.user as any)?.email })
}
