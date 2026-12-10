import type { NextApiRequest, NextApiResponse } from "next"
import { Types } from "mongoose"
import { ensureDbConnected } from "@/configs/database"
import { Events } from "@/models/events"
import { EventAnnouncements } from "@/models/admin/event-announcements"
import { EVENT_OPTION_FIELDS, requireAdminSession, toEventOption } from "@/lib/attendee-mail-server"
import { parseAnnouncementBody } from "@/lib/event-announcements-server"
import { announcementEmailLocked } from "@/lib/event-announcements"

/**
 * /api/admin/announcements/:id — admin only.
 *   GET    — the full record, plus the chosen events and the linked event in the picker's shape.
 *   PUT    — save the banner (always editable) and the email (until its first round goes — a
 *            SCHEDULED email is still editable; after that the email fields are kept as sent).
 *   DELETE — soft delete; the banner disappears everywhere. The email history stays in the row.
 */
export default async function handler(req: NextApiRequest, res: NextApiResponse) {
	if (!["GET", "PUT", "DELETE"].includes(req.method || "")) return res.status(405).json({ error: "Method not allowed" })
	await ensureDbConnected()
	const session = await requireAdminSession(req, res)
	if (!session) return

	const id = String(req.query.id || "")
	if (!Types.ObjectId.isValid(id)) return res.status(400).json({ error: "Invalid announcement." })
	const existing: any = await EventAnnouncements.findOne({ _id: new Types.ObjectId(id), isDeleted: { $ne: true } }).lean()
	if (!existing) return res.status(404).json({ error: "This announcement no longer exists." })

	if (req.method === "GET") {
		const [events, linked] = await Promise.all([
			existing.eventIds?.length ? Events.find({ _id: { $in: existing.eventIds } }).select(EVENT_OPTION_FIELDS).lean() : [],
			existing.linkedEventId ? Events.findOne({ _id: existing.linkedEventId }).select(EVENT_OPTION_FIELDS).lean() : null,
		])
		return res.status(200).json({
			data: JSON.parse(
				JSON.stringify({
					...existing,
					_id: String(existing._id),
					events: (events as any[]).map(toEventOption),
					linkedEvent: linked ? toEventOption(linked) : null,
				}),
			),
		})
	}

	const userId = (session.user as any)?._id?.toString()
	const by = userId && Types.ObjectId.isValid(userId) ? new Types.ObjectId(userId) : undefined
	const audit = { ...(by ? { updatedBy: by } : {}), updatedByEmail: (session.user as any)?.email }

	if (req.method === "DELETE") {
		await EventAnnouncements.updateOne({ _id: existing._id }, { $set: { isDeleted: true, isActive: false, ...audit } })
		return res.status(200).json({ message: "Announcement removed." })
	}

	const parsed = await parseAnnouncementBody(req.body)
	if ("error" in parsed) return res.status(400).json({ error: parsed.error })
	const f = parsed.fields
	const emailLocked = announcementEmailLocked(existing.emailStatus)

	const $set: Record<string, any> = { eventIds: f.eventIds, isActive: f.isActive, ...audit }
	const $unset: Record<string, ""> = {}
	const setOrUnset = (key: string, value: unknown) => {
		if (value === undefined || value === "" || (Array.isArray(value) && value.length === 0)) $unset[key] = ""
		else $set[key] = value
	}
	setOrUnset("title", f.title)
	setOrUnset("message", f.message)
	setOrUnset("imageUrl", f.imageUrl)
	setOrUnset("ctaLabel", f.ctaLabel)
	setOrUnset("linkedEventId", f.linkedEventId)
	setOrUnset("linkUrl", f.linkUrl)
	setOrUnset("showUntil", f.showUntil)
	if (!emailLocked) {
		$set.emailSubject = f.emailSubject
		$set.emailMessage = f.emailMessage
		$set.greetByName = f.greetByName
		setOrUnset("attachments", f.attachments)
	}

	await EventAnnouncements.updateOne({ _id: existing._id }, { $set, ...(Object.keys($unset).length ? { $unset } : {}) })
	return res.status(200).json({ message: emailLocked ? "Banner saved. The email was already sent, so it wasn't changed." : "Saved.", emailLocked })
}
