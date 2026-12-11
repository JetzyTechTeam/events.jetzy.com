import type { NextApiRequest, NextApiResponse } from "next"
import { Types } from "mongoose"
import { ensureDbConnected } from "@/configs/database"
import { EventAnnouncements } from "@/models/admin/event-announcements"
import { requireAdminSession } from "@/lib/attendee-mail-server"
import { parseAnnouncementBody } from "@/lib/event-announcements-server"
import { announcementIsLive } from "@/lib/event-announcements"
import { stripHtml } from "@/utils/text"

/**
 * /api/admin/announcements — admin only.
 *   GET  — every announcement, newest first, without the recipient list or the email body.
 *   POST — create one (banner + email draft). The email is NOT sent here; see `[id]/send.ts`.
 */
export default async function handler(req: NextApiRequest, res: NextApiResponse) {
	if (req.method !== "GET" && req.method !== "POST") return res.status(405).json({ error: "Method not allowed" })
	await ensureDbConnected()
	const session = await requireAdminSession(req, res)
	if (!session) return

	if (req.method === "GET") {
		const rows = await EventAnnouncements.find({ isDeleted: { $ne: true } })
			.select("-recipients -emailMessage -attachments")
			.sort({ createdAt: -1 })
			.limit(100)
			.lean()
		// A banner with no title of its own shows the linked event's name — so does the list.
		const needNames = (rows as any[]).filter((r) => !r.title && r.linkedEventId).map((r) => r.linkedEventId)
		const { Events } = await import("@/models/events")
		const named = needNames.length ? ((await Events.find({ _id: { $in: needNames } }).select("name").lean()) as any[]) : []
		const nameById = new Map(named.map((e) => [String(e._id), stripHtml(e.name || "")]))
		const data = (rows as any[]).map((r) => ({
			...r,
			_id: String(r._id),
			title: r.title || (r.linkedEventId && nameById.get(String(r.linkedEventId))) || "Untitled announcement",
			eventCount: r.eventIds?.length || 0,
			// Only for a LIVE banner — the admin page warns when another live one shares events
			// (the event page then shows them as slides).
			eventIds: announcementIsLive(r) ? (r.eventIds || []).map(String) : undefined,
		}))
		return res.status(200).json({ data: JSON.parse(JSON.stringify(data)) })
	}

	const parsed = await parseAnnouncementBody(req.body)
	if ("error" in parsed) return res.status(400).json({ error: parsed.error })

	const userId = (session.user as any)?._id?.toString()
	const by = userId && Types.ObjectId.isValid(userId) ? new Types.ObjectId(userId) : undefined
	const { fields } = parsed
	const doc = await EventAnnouncements.create({
		...fields,
		title: fields.title || undefined,
		linkedEventId: fields.linkedEventId,
		linkUrl: fields.linkUrl || undefined,
		message: fields.message || undefined,
		imageUrl: fields.imageUrl || undefined,
		ctaLabel: fields.ctaLabel || undefined,
		attachments: fields.attachments.length > 0 ? fields.attachments : undefined,
		...(by ? { createdBy: by, updatedBy: by } : {}),
		createdByEmail: (session.user as any)?.email,
		updatedByEmail: (session.user as any)?.email,
	})
	return res.status(201).json({ data: { _id: String(doc._id) } })
}
