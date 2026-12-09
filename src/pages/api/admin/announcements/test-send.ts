import type { NextApiRequest, NextApiResponse } from "next"
import sendgrid from "@sendgrid/mail"
import { ensureDbConnected } from "@/configs/database"
import { requireAdminSession } from "@/lib/attendee-mail-server"
import { buildAnnouncementEmail } from "@/lib/event-announcements-server"
import { normalizeAnnouncementLink } from "@/lib/event-announcements"
import { blastAttachmentRefusal } from "@/lib/blast-attachments"
import { blastFallbackName, personalizeBlastHtml } from "@/lib/blast-template"
import { BLAST_TEST_MAX_PER_WINDOW, BLAST_TEST_RATE_LIMIT_MESSAGE, BLAST_TEST_WINDOW_MS, normalizeTestAddress } from "@/lib/blast-test-send"
import { isRateLimited } from "@/lib/rate-limit"
import { promoMailOptions } from "@/lib/email-unsubscribe"
import { blastSenderName, mailFrom } from "@/lib/send-grid"
import { stripHtml } from "@/utils/text"

sendgrid.setApiKey((process.env.SENDGRID_API_KEY as string)?.trim())

/**
 * POST /api/admin/announcements/test-send — admin only. ONE copy of the announcement email to a
 * typed address, from what is on screen (saved or not). Records nothing. Shares the `blast-test:`
 * allowance with every other test send.
 */
export default async function handler(req: NextApiRequest, res: NextApiResponse) {
	if (req.method !== "POST") return res.status(405).json({ error: "Method not allowed" })
	await ensureDbConnected()
	const session = await requireAdminSession(req, res)
	if (!session) return

	const { testTo, emailSubject, emailMessage, greetByName, attachments, linkedEventId, linkUrl } = req.body || {}
	const subject = typeof emailSubject === "string" ? emailSubject.trim() : ""
	const message = typeof emailMessage === "string" ? emailMessage.trim() : ""
	if (!subject) return res.status(400).json({ error: "Add an email subject." })
	if (!stripHtml(message).trim()) return res.status(400).json({ error: "Write the email message." })

	const normalized = normalizeTestAddress(testTo)
	if (!normalized.email) return res.status(400).json({ error: normalized.error })
	const userId = (session.user as any)?._id?.toString()
	if (isRateLimited(`blast-test:${userId}`, BLAST_TEST_MAX_PER_WINDOW, BLAST_TEST_WINDOW_MS)) {
		return res.status(429).json({ error: BLAST_TEST_RATE_LIMIT_MESSAGE })
	}

	const list = Array.isArray(attachments) ? attachments : []
	const refusal = blastAttachmentRefusal(list)
	if (refusal) return res.status(400).json({ error: refusal })
	const link = normalizeAnnouncementLink(linkUrl)
	if (link === null) return res.status(400).json({ error: "That link isn't a valid web address." })

	try {
		const built = await buildAnnouncementEmail({
			subject,
			message,
			greetByName: greetByName !== false,
			attachments: list,
			linkedEventId: typeof linkedEventId === "string" && linkedEventId ? linkedEventId : undefined,
			linkUrl: link || undefined,
		})
		if ("error" in built) return res.status(400).json({ error: built.error })
		const name = ((session.user as any)?.name || "").trim()
		await sendgrid.send({
			to: normalized.email,
			from: mailFrom(undefined, blastSenderName()),
			subject,
			...promoMailOptions(),
			html: personalizeBlastHtml(built.html, { userName: name || blastFallbackName(normalized.email), userEmail: normalized.email }),
			...(built.sendgridAttachments.length > 0 ? { attachments: built.sendgridAttachments } : {}),
		})
		return res.status(200).json({ message: `Test sent to ${normalized.email}.`, sentTo: normalized.email, skippedAttachments: built.skipped })
	} catch (error: any) {
		console.error("Announcement test send error:", error?.response?.body || error)
		return res.status(500).json({ error: error?.response?.body?.errors?.[0]?.message || "Failed to send the test." })
	}
}
