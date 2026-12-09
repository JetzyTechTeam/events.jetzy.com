import { Types } from "mongoose"
import { stripHtml } from "@/utils/text"
import { ANNOUNCEMENT_ROUND_GAP_MS, ANNOUNCEMENT_ROUND_SIZE } from "@/lib/event-announcements"

/**
 * Sending an announcement email — SERVER ONLY. One implementation for "Send now" and the cron.
 *
 * PACED: at most `ANNOUNCEMENT_ROUND_SIZE` (200) emails per `ANNOUNCEMENT_ROUND_GAP_MS` (1 hour)
 * ACROSS ALL announcements, so SendGrid never sees a big burst however many guests or
 * announcements there are. The hour's allowance is worked out from what the announcements
 * themselves recorded (`lastRoundAt` + `lastRoundCount`), so no extra collection or counter.
 *
 *  1. START — first round of an announcement: build the list (booked guests of the chosen events,
 *     one row per address) and store it `pending`. A conditional update on the status means a
 *     double click, a second admin and the cron can never start it twice.
 *  2. ROUND — under a short lock, send up to the allowance left this hour (≤ 200), record each row
 *     sent / failed, then set `nextRoundAt` an hour out if anything is left. The cron sends the
 *     rest; nobody has to keep a tab open.
 */

const CHUNK_SIZE = 50
const LOCK_MS = 5 * 60_000

export type AnnouncementProgress = {
	status: "scheduled" | "sending" | "sent"
	total: number
	succeeded: number
	failed: number
	remaining: number
	/** When the next round goes. Absent when done. */
	nextRoundAt?: string
	/** Sent in THIS call. */
	sentNow: number
}

export function announcementProgress(doc: any, sentNow = 0): AnnouncementProgress {
	const recipients: any[] = doc?.recipients || []
	const remaining = recipients.filter((r) => r.status === "pending").length
	return {
		status: doc?.emailStatus,
		total: doc?.recipientCount ?? recipients.length,
		succeeded: doc?.succeededCount ?? 0,
		failed: doc?.failedCount ?? 0,
		remaining,
		...(doc?.emailStatus === "sending" && doc?.nextRoundAt ? { nextRoundAt: new Date(doc.nextRoundAt).toISOString() } : {}),
		sentNow,
	}
}

/** Emails left in this hour's allowance, and when the next slot opens if none. */
export async function hourlyAllowance(now = new Date()): Promise<{ left: number; freesAt?: Date }> {
	const { EventAnnouncements } = await import("@/models/admin/event-announcements")
	const since = new Date(now.getTime() - ANNOUNCEMENT_ROUND_GAP_MS)
	const recent: any[] = await EventAnnouncements.find({ lastRoundAt: { $gt: since } }).select("lastRoundAt lastRoundCount").lean()
	const used = recent.reduce((n, r) => n + (r.lastRoundCount || 0), 0)
	const left = Math.max(0, ANNOUNCEMENT_ROUND_SIZE - used)
	if (left > 0 || recent.length === 0) return { left }
	const oldest = Math.min(...recent.map((r) => new Date(r.lastRoundAt).getTime()))
	return { left, freesAt: new Date(oldest + ANNOUNCEMENT_ROUND_GAP_MS) }
}

type Actor = { userId?: string; email?: string }

/**
 * Starts the send if it hasn't started (from nothing or from "scheduled"). Returns the doc, or an
 * error sentence. Safe to call on one already sending — it just returns it.
 */
export async function startAnnouncementSend(id: Types.ObjectId, actor: Actor): Promise<{ doc: any } | { error: string; status: number }> {
	const { EventAnnouncements } = await import("@/models/admin/event-announcements")
	const { collectAttendees } = await import("@/lib/attendee-mail-server")

	const doc: any = await EventAnnouncements.findOne({ _id: id, isDeleted: { $ne: true } }).lean()
	if (!doc) return { error: "This announcement no longer exists.", status: 404 }
	if (doc.emailStatus === "sending" || doc.emailStatus === "sent") return { doc }

	if (!(doc.emailSubject || "").trim()) return { error: "Add an email subject and save first.", status: 400 }
	if (!stripHtml(doc.emailMessage || "").trim()) return { error: "Write the email message and save first.", status: 400 }
	if (!doc.eventIds?.length) return { error: "Pick at least one event first.", status: 400 }

	const attendees = await collectAttendees(doc.eventIds, ["booked"])
	if (attendees.length === 0) return { error: "Nobody has a booking on the chosen events.", status: 400 }

	const started = await EventAnnouncements.findOneAndUpdate(
		{ _id: id, $or: [{ emailStatus: { $exists: false } }, { emailStatus: null }, { emailStatus: "scheduled" }] },
		{
			$set: {
				emailStatus: "sending",
				recipients: attendees.map((a) => ({ email: a.email, ...(a.name ? { name: a.name } : {}), status: "pending" })),
				recipientCount: attendees.length,
				succeededCount: 0,
				failedCount: 0,
				emailStartedAt: new Date(),
				...(actor.userId && Types.ObjectId.isValid(actor.userId) ? { sentBy: new Types.ObjectId(actor.userId) } : {}),
				...(actor.email ? { sentByEmail: actor.email } : {}),
			},
			$unset: { nextRoundAt: "" },
		},
		{ new: true },
	).lean()
	// Null = someone started it a moment ago. Use theirs.
	return { doc: started || (await EventAnnouncements.findOne({ _id: id }).lean()) }
}

/**
 * Sends ONE round of a "sending" announcement, if it is due and the hour's allowance has room.
 * `force` skips the `nextRoundAt` wait (the first round from "Send now") — never the allowance.
 */
export async function runAnnouncementRound(id: Types.ObjectId, { force = false } = {}): Promise<AnnouncementProgress | { error: string; status: number }> {
	const sendgrid = (await import("@sendgrid/mail")).default
	sendgrid.setApiKey((process.env.SENDGRID_API_KEY as string)?.trim())
	const { EventAnnouncements } = await import("@/models/admin/event-announcements")
	const { buildAnnouncementEmail } = await import("@/lib/event-announcements-server")
	const { blastFallbackName, personalizeBlastHtml } = await import("@/lib/blast-template")
	const { promoMailOptions } = await import("@/lib/email-unsubscribe")
	const { blastSenderName, mailFrom } = await import("@/lib/send-grid")

	const now = new Date()
	const current: any = await EventAnnouncements.findOne({ _id: id }).lean()
	if (!current) return { error: "This announcement no longer exists.", status: 404 }
	if (current.emailStatus !== "sending") return announcementProgress(current)
	if (!force && current.nextRoundAt && new Date(current.nextRoundAt) > now) return announcementProgress(current)

	const allowance = await hourlyAllowance(now)
	if (allowance.left === 0) {
		// The hour's 200 went on another announcement — wait for the slot, the cron sends it.
		const wait = allowance.freesAt || new Date(now.getTime() + ANNOUNCEMENT_ROUND_GAP_MS)
		await EventAnnouncements.updateOne({ _id: id }, { $set: { nextRoundAt: wait } })
		return announcementProgress({ ...current, nextRoundAt: wait })
	}

	const locked: any = await EventAnnouncements.findOneAndUpdate(
		{ _id: id, emailStatus: "sending", $or: [{ batchLockUntil: { $exists: false } }, { batchLockUntil: null }, { batchLockUntil: { $lt: now } }] },
		{ $set: { batchLockUntil: new Date(now.getTime() + LOCK_MS) } },
		{ new: true },
	).lean()
	if (!locked) return { error: "A round of this email is being sent right now.", status: 409 }
	const release = () => EventAnnouncements.updateOne({ _id: id }, { $unset: { batchLockUntil: "" } }).catch(() => {})

	try {
		const recipients: any[] = locked.recipients || []
		const batch = recipients.filter((r) => r.status === "pending").slice(0, allowance.left)

		const built = await buildAnnouncementEmail({
			subject: (locked.emailSubject || "").trim(),
			message: (locked.emailMessage || "").trim(),
			greetByName: locked.greetByName !== false,
			attachments: locked.attachments || [],
			linkedEventId: locked.linkedEventId ? String(locked.linkedEventId) : undefined,
			linkUrl: locked.linkUrl || undefined,
		})
		if ("error" in built) {
			await release()
			return { error: String(built.error), status: 400 }
		}

		const subject = (locked.emailSubject || "").trim()
		const sendOne = (r: any) =>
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
		const finishedAt = new Date()
		const nextRoundAt = new Date(finishedAt.getTime() + ANNOUNCEMENT_ROUND_GAP_MS)

		await EventAnnouncements.updateOne(
			{ _id: id },
			{
				$set: {
					recipients: updated,
					succeededCount,
					failedCount,
					lastRoundAt: finishedAt,
					lastRoundCount: outcome.size,
					...(built.unsubscribeId ? { unsubscribeGroupId: built.unsubscribeId } : {}),
					...(done ? { emailStatus: "sent", sentAt: finishedAt } : { nextRoundAt }),
				},
				$unset: { batchLockUntil: "", ...(done ? { nextRoundAt: "" } : {}) },
			},
		)

		const sentNow = Array.from(outcome.values()).filter((o) => o.status === "sent").length
		return announcementProgress(
			{ ...locked, recipients: updated, succeededCount, failedCount, emailStatus: done ? "sent" : "sending", nextRoundAt: done ? undefined : nextRoundAt },
			sentNow,
		)
	} catch (error: any) {
		await release()
		console.error("Announcement round error:", error?.response?.body || error)
		return { error: error?.response?.body?.errors?.[0]?.message || "Sending failed. It will be retried on the next round.", status: 500 }
	}
}
