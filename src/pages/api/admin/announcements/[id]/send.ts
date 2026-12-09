import type { NextApiRequest, NextApiResponse } from "next"
import sendgrid from "@sendgrid/mail"
import { Types } from "mongoose"
import { ensureDbConnected } from "@/configs/database"
import { EventAnnouncements, type IAnnouncementRecipient } from "@/models/admin/event-announcements"
import { collectAttendees, requireAdminSession } from "@/lib/attendee-mail-server"
import { buildAnnouncementEmail } from "@/lib/event-announcements-server"
import { blastFallbackName, personalizeBlastHtml } from "@/lib/blast-template"
import { promoMailOptions } from "@/lib/email-unsubscribe"
import { blastSenderName, mailFrom } from "@/lib/send-grid"
import { stripHtml } from "@/utils/text"

sendgrid.setApiKey((process.env.SENDGRID_API_KEY as string)?.trim())

/** Rows sent per request. Small enough to finish well inside a serverless time limit. */
const BATCH_SIZE = 200
/** Concurrent SendGrid calls — the `send-invites.ts` pattern, never all at once. */
const CHUNK_SIZE = 50
/** How long one batch holds the lock. A crashed batch frees itself after this. */
const LOCK_MS = 120_000

/**
 * POST /api/admin/announcements/:id/send — admin only. Sends the announcement email, ONCE, in
 * RESUMABLE BATCHES. "All past events" can be thousands of guests — more than one serverless call
 * can send — so the page calls this in a loop until `remaining` is 0.
 *
 *  - First call: the recipient list is built HERE (booked guests of the chosen events, one row per
 *    address) and stored as `pending`, flipping `emailStatus` to "sending" with a conditional update
 *    on its absence — a double click or a second admin can't start a second send.
 *  - Every call: takes a short lock (two tabs never send the same rows), sends the next
 *    `BATCH_SIZE` pending rows, records each as sent / failed, returns what is left.
 *  - When nothing is pending, `emailStatus` becomes "sent". A closed tab just leaves it "sending";
 *    reopening the page resumes from the rows still pending.
 */
export default async function handler(req: NextApiRequest, res: NextApiResponse) {
	if (req.method !== "POST") return res.status(405).json({ error: "Method not allowed" })
	await ensureDbConnected()
	const session = await requireAdminSession(req, res)
	if (!session) return

	const id = String(req.query.id || "")
	if (!Types.ObjectId.isValid(id)) return res.status(400).json({ error: "Invalid announcement." })
	const _id = new Types.ObjectId(id)

	let doc: any = await EventAnnouncements.findOne({ _id, isDeleted: { $ne: true } }).lean()
	if (!doc) return res.status(404).json({ error: "This announcement no longer exists." })
	if (doc.emailStatus === "sent") return res.status(200).json(progress(doc, 0, 0))

	const subject = (doc.emailSubject || "").trim()
	const message = (doc.emailMessage || "").trim()
	if (!subject) return res.status(400).json({ error: "Add an email subject and save first." })
	if (!stripHtml(message).trim()) return res.status(400).json({ error: "Write the email message and save first." })

	// ---- Start: build and store the list, exactly once ----
	if (!doc.emailStatus) {
		if (!doc.eventIds?.length) return res.status(400).json({ error: "Pick at least one event first." })
		const attendees = await collectAttendees(doc.eventIds, ["booked"])
		if (attendees.length === 0) return res.status(400).json({ error: "Nobody has a booking on the chosen events." })
		const userId = (session.user as any)?._id?.toString()
		const recipients: IAnnouncementRecipient[] = attendees.map((a) => ({ email: a.email, ...(a.name ? { name: a.name } : {}), status: "pending" }))
		const started = await EventAnnouncements.findOneAndUpdate(
			{ _id, emailStatus: { $exists: false } },
			{
				$set: {
					emailStatus: "sending",
					recipients,
					recipientCount: recipients.length,
					succeededCount: 0,
					failedCount: 0,
					emailStartedAt: new Date(),
					...(userId && Types.ObjectId.isValid(userId) ? { sentBy: new Types.ObjectId(userId) } : {}),
					sentByEmail: (session.user as any)?.email,
				},
			},
			{ new: true },
		).lean()
		// Null = someone else started it a moment ago. Carry on with theirs.
		doc = started || (await EventAnnouncements.findOne({ _id }).lean())
		if (!doc) return res.status(404).json({ error: "This announcement no longer exists." })
	}

	// ---- One batch, under a lock ----
	const now = new Date()
	const locked: any = await EventAnnouncements.findOneAndUpdate(
		{ _id, emailStatus: "sending", $or: [{ batchLockUntil: { $exists: false } }, { batchLockUntil: null }, { batchLockUntil: { $lt: now } }] },
		{ $set: { batchLockUntil: new Date(now.getTime() + LOCK_MS) } },
		{ new: true },
	).lean()
	if (!locked) {
		const fresh: any = await EventAnnouncements.findOne({ _id }).lean()
		if (fresh?.emailStatus === "sent") return res.status(200).json(progress(fresh, 0, 0))
		return res.status(409).json({ busy: true, error: "Another batch is being sent right now. Trying again shortly." })
	}

	const release = () => EventAnnouncements.updateOne({ _id }, { $unset: { batchLockUntil: "" } }).catch(() => {})

	try {
		const recipients: IAnnouncementRecipient[] = locked.recipients || []
		const batch = recipients.filter((r) => r.status === "pending").slice(0, BATCH_SIZE)

		const built = await buildAnnouncementEmail({
			subject,
			message,
			greetByName: locked.greetByName !== false,
			attachments: locked.attachments || [],
			linkedEventId: locked.linkedEventId ? String(locked.linkedEventId) : undefined,
			linkUrl: locked.linkUrl || undefined,
		})
		if ("error" in built) {
			await release()
			return res.status(400).json({ error: built.error })
		}

		const sendOne = (r: IAnnouncementRecipient) =>
			sendgrid.send({
				to: r.email,
				from: mailFrom(undefined, blastSenderName()),
				subject,
				...promoMailOptions(),
				html: personalizeBlastHtml(built.html, { userName: r.name || blastFallbackName(r.email), userEmail: r.email }),
				...(built.sendgridAttachments.length > 0 ? { attachments: built.sendgridAttachments } : {}),
			})

		const outcome = new Map<string, { status: string; reason?: string }>()
		for (let i = 0; i < batch.length; i += CHUNK_SIZE) {
			const chunk = batch.slice(i, i + CHUNK_SIZE)
			const results = await Promise.allSettled(chunk.map(sendOne))
			results.forEach((r, j) => {
				if (r.status === "fulfilled") outcome.set(chunk[j].email, { status: "sent" })
				else {
					const err: any = r.reason
					outcome.set(chunk[j].email, { status: "failed", reason: err?.response?.body?.errors?.[0]?.message || err?.message || "The email could not be sent." })
				}
			})
		}

		const updated = recipients.map((r) => {
			const o = outcome.get(r.email)
			return o ? { ...r, status: o.status, ...(o.reason ? { reason: o.reason } : {}) } : r
		})
		const succeededCount = updated.filter((r) => r.status === "sent").length
		const failedCount = updated.filter((r) => r.status === "failed").length
		const remaining = updated.filter((r) => r.status === "pending").length
		const done = remaining === 0

		await EventAnnouncements.updateOne(
			{ _id },
			{
				$set: {
					recipients: updated,
					succeededCount,
					failedCount,
					...(built.unsubscribeId ? { unsubscribeGroupId: built.unsubscribeId } : {}),
					...(done ? { emailStatus: "sent", sentAt: new Date() } : {}),
				},
				$unset: { batchLockUntil: "" },
			},
		)

		const batchSent = Array.from(outcome.values()).filter((o) => o.status === "sent").length
		return res.status(200).json(progress({ ...locked, recipients: updated, succeededCount, failedCount, emailStatus: done ? "sent" : "sending" }, batchSent, outcome.size - batchSent))
	} catch (error: any) {
		await release()
		console.error("Announcement send error:", error?.response?.body || error)
		return res.status(500).json({ error: error?.response?.body?.errors?.[0]?.message || "Failed to send. Press Send again to resume." })
	}
}

function progress(doc: any, batchSent: number, batchFailed: number) {
	const recipients: IAnnouncementRecipient[] = doc.recipients || []
	const remaining = recipients.filter((r) => r.status === "pending").length
	return {
		done: doc.emailStatus === "sent" || remaining === 0,
		total: doc.recipientCount ?? recipients.length,
		succeeded: doc.succeededCount ?? 0,
		failed: doc.failedCount ?? 0,
		remaining,
		batchSent,
		batchFailed,
	}
}
