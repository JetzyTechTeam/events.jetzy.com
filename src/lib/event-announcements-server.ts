import { Types } from "mongoose"
import { stripHtml } from "@/utils/text"
import {
	ANNOUNCEMENT_CTA_MAX,
	ANNOUNCEMENT_DEFAULT_CTA,
	ANNOUNCEMENT_MAX_EVENTS,
	ANNOUNCEMENT_MAX_SLIDES,
	ANNOUNCEMENT_MESSAGE_MAX,
	ANNOUNCEMENT_TITLE_MAX,
	announcementEventBits,
	normalizeAnnouncementLink,
	type PublicAnnouncement,
} from "@/lib/event-announcements"
import type { EventMedia } from "@/lib/event-media"

/**
 * Event-page announcements — SERVER ONLY (loads models through dynamic imports).
 */

/**
 * Every live announcement for one event page, ready to render as slides — at most
 * `ANNOUNCEMENT_MAX_SLIDES`, soonest promoted event first (no date / a plain link last).
 * Two announcements promoting the SAME event show once: the newest wins.
 * NEVER THROWS — a banner is decoration; a failure here must not take down the event page.
 * The page that IS the promoted event never shows its own banner.
 */
export async function liveAnnouncementsForEvent(eventId: string): Promise<PublicAnnouncement[]> {
	try {
		if (!Types.ObjectId.isValid(eventId)) return []
		const { ensureDbConnected } = await import("@/configs/database")
		await ensureDbConnected()
		const { EventAnnouncements } = await import("@/models/admin/event-announcements")
		const id = new Types.ObjectId(eventId)
		const now = new Date()
		const docs: any[] = await EventAnnouncements.find({
			eventIds: id,
			isActive: true,
			isDeleted: { $ne: true },
			linkedEventId: { $ne: id },
			$or: [{ showUntil: { $exists: false } }, { showUntil: null }, { showUntil: { $gt: now } }],
		})
			.select("title message imageUrl ctaLabel linkedEventId linkUrl")
			.sort({ updatedAt: -1 })
			.limit(50)
			.lean()
		if (docs.length === 0) return []

		// Newest first already, so the first one per promoted event is the one that stays.
		const seen = new Set<string>()
		const unique = docs.filter((d) => {
			if (!d.linkedEventId) return true
			const key = String(d.linkedEventId)
			if (seen.has(key)) return false
			seen.add(key)
			return true
		})

		// The linked event supplies the name, lead image, benefits, date and place LIVE — so editing
		// the event updates every banner promoting it. The admin's own title / image win when set.
		const targets = await linkedEventTargets(unique.filter((d) => d.linkedEventId).map((d) => String(d.linkedEventId)))
		const slides: { a: PublicAnnouncement; startsAt: number | null; order: number }[] = []
		unique.forEach((doc, order) => {
			const target = doc.linkedEventId ? targets.get(String(doc.linkedEventId)) || null : null
			// A linked event that's gone leaves a dead button, and one that has ENDED is a dead promotion
			// (its banner's show-until may have been cleared) — skip the slide either way.
			if (doc.linkedEventId && (!target || target.ended)) return
			const title = doc.title || target?.name || ""
			if (!title) return
			const media = doc.imageUrl ? { url: doc.imageUrl, type: "image" as const } : target?.leadMedia || null
			slides.push({
				order,
				startsAt: target?.startsAt ?? null,
				a: {
					_id: String(doc._id),
					title,
					message: doc.message || "",
					imageUrl: media?.url || "",
					...(media?.type === "video" ? { imageIsVideo: true } : {}),
					benefits: target?.benefits || [],
					when: target?.when || "",
					where: target?.where || "",
					ctaLabel: doc.ctaLabel || ANNOUNCEMENT_DEFAULT_CTA,
					linkUrl: doc.linkedEventId ? target?.path || "" : doc.linkUrl || "",
				},
			})
		})
		slides.sort((x, y) => {
			if (x.startsAt != null && y.startsAt != null && x.startsAt !== y.startsAt) return x.startsAt - y.startsAt
			if (x.startsAt != null && y.startsAt == null) return -1
			if (x.startsAt == null && y.startsAt != null) return 1
			return x.order - y.order
		})
		return slides.slice(0, ANNOUNCEMENT_MAX_SLIDES).map((s) => s.a)
	} catch (err) {
		console.error("liveAnnouncementsForEvent failed:", err)
		return []
	}
}

type LinkedEventTarget = {
	name: string
	path: string
	url: string
	leadMedia: EventMedia | null
	benefits: string[]
	when: string
	where: string
	/** Start instant (ms), for ordering slides. Null = no date yet. */
	startsAt: number | null
	/** Over, by the ENDED badge's rule (`getEventStatus`). */
	ended: boolean
}

const LINKED_EVENT_FIELDS = "name slug images videos mediaOrder benefits startsOn endsOn hasEndTime timezone hasStartTime datePoll.isActive location venueName locationDisclosedAfterBooking"

/** The promoted events, by id, in ONE query. Missing / deleted ones are simply absent. */
export async function linkedEventTargets(eventIds: string[]): Promise<Map<string, LinkedEventTarget>> {
	const ids = Array.from(new Set(eventIds)).filter((x) => Types.ObjectId.isValid(x)).map((x) => new Types.ObjectId(x))
	const out = new Map<string, LinkedEventTarget>()
	if (ids.length === 0) return out
	const { Events } = await import("@/models/events")
	const { eventPath, eventUrl } = await import("@/lib/event-slug")
	const { getEventStatus } = await import("@/utils/eventSort")
	const now = Date.now()
	const events: any[] = await Events.find({ _id: { $in: ids }, isDeleted: false }).select(LINKED_EVENT_FIELDS).lean()
	for (const e of events) {
		const slugOrId = e.slug || String(e._id)
		const start = e.startsOn ? new Date(e.startsOn).getTime() : NaN
		out.set(String(e._id), {
			name: stripHtml(e.name || "") || "Jetzy event",
			path: eventPath(slugOrId),
			url: eventUrl(process.env.NEXT_PUBLIC_URL || "", slugOrId),
			...announcementEventBits(e),
			startsAt: Number.isNaN(start) ? null : start,
			ended: getEventStatus(e, now) === "past",
		})
	}
	return out
}

/** One promoted event's name, page (site path and absolute url), lead media, benefits, when and where. Null if gone. */
export async function linkedEventTarget(eventId: string): Promise<LinkedEventTarget | null> {
	return (await linkedEventTargets([eventId])).get(eventId) || null
}

export type AnnouncementFields = {
	title: string
	message: string
	imageUrl: string
	ctaLabel: string
	linkedEventId?: Types.ObjectId
	linkUrl: string
	eventIds: Types.ObjectId[]
	showUntil?: Date
	isActive: boolean
	emailSubject: string
	emailMessage: string
	greetByName: boolean
	attachments: any[]
}

/** Validates the admin page's body. Returns cleaned fields or the sentence to show. */
export async function parseAnnouncementBody(body: any): Promise<{ fields: AnnouncementFields } | { error: string }> {
	const { blastAttachmentRefusal } = await import("@/lib/blast-attachments")

	// Empty title = the linked event's name (resolved when the banner is shown), so it is only
	// required when no event is linked.
	const title = String(body?.title ?? "").replace(/\s+/g, " ").trim()
	const hasLinkedEvent = typeof body?.linkedEventId === "string" && !!body.linkedEventId.trim()
	if (!title && !hasLinkedEvent) return { error: "Add a banner title, or pick the event to promote." }
	if (title.length > ANNOUNCEMENT_TITLE_MAX) return { error: `Keep the banner title under ${ANNOUNCEMENT_TITLE_MAX} characters.` }

	const message = String(body?.message ?? "").trim()
	if (message.length > ANNOUNCEMENT_MESSAGE_MAX) return { error: `Keep the banner message under ${ANNOUNCEMENT_MESSAGE_MAX} characters.` }

	const ctaLabel = String(body?.ctaLabel ?? "").replace(/\s+/g, " ").trim()
	if (ctaLabel.length > ANNOUNCEMENT_CTA_MAX) return { error: `Keep the button text under ${ANNOUNCEMENT_CTA_MAX} characters.` }

	const imageUrl = String(body?.imageUrl ?? "").trim()
	if (imageUrl && !/^https:\/\//i.test(imageUrl)) return { error: "The banner image must be an uploaded image." }

	let linkedEventId: Types.ObjectId | undefined
	if (typeof body?.linkedEventId === "string" && body.linkedEventId.trim()) {
		if (!Types.ObjectId.isValid(body.linkedEventId)) return { error: "The linked event isn't valid." }
		linkedEventId = new Types.ObjectId(body.linkedEventId)
	}
	const linkUrl = linkedEventId ? "" : normalizeAnnouncementLink(body?.linkUrl)
	if (linkUrl === null) return { error: "That link isn't a valid web address." }

	const rawIds: any[] = Array.isArray(body?.eventIds) ? body.eventIds : []
	const ids = Array.from(new Set(rawIds.map((id) => String(id).trim()).filter((id) => Types.ObjectId.isValid(id))))
	if (ids.length > ANNOUNCEMENT_MAX_EVENTS) return { error: `At most ${ANNOUNCEMENT_MAX_EVENTS} events per announcement.` }
	const eventIds = ids.map((id) => new Types.ObjectId(id))

	let showUntil: Date | undefined
	if (body?.showUntil) {
		const d = new Date(body.showUntil)
		if (Number.isNaN(d.getTime())) return { error: "The 'show until' date isn't valid." }
		showUntil = d
	}

	const emailSubject = typeof body?.emailSubject === "string" ? body.emailSubject.trim() : ""
	const emailMessage = typeof body?.emailMessage === "string" ? body.emailMessage : ""
	if (emailSubject.length > 300) return { error: "Keep the email subject under 300 characters." }
	if (emailMessage.length > 200 * 1024) return { error: "The email message is too long." }

	const attachments: any[] = Array.isArray(body?.attachments) ? body.attachments : []
	const refusal = blastAttachmentRefusal(attachments)
	if (refusal) return { error: refusal }

	return {
		fields: {
			title,
			message,
			imageUrl,
			ctaLabel,
			linkedEventId,
			linkUrl,
			eventIds,
			showUntil,
			isActive: body?.isActive !== false,
			emailSubject,
			emailMessage,
			greetByName: body?.greetByName !== false,
			attachments,
		},
	}
}

/**
 * The email — the same layout as an event blast / Email Attendees (`buildBlastHtml`), button to the
 * linked event (or the typed link). Promotional: carries the Unsubscribe link + `asm` group.
 * One builder for the real send and the test send, so the test is the email.
 */
export async function buildAnnouncementEmail(input: {
	subject: string
	message: string
	greetByName: boolean
	attachments: any[]
	linkedEventId?: string
	linkUrl?: string
}) {
	const { fetchBlastAttachments } = await import("@/lib/blast-attachments-server")
	const { buildBlastHtml } = await import("@/lib/blast-template")
	const { unsubscribeGroupId } = await import("@/lib/email-unsubscribe")

	let eventName = ""
	let eventLink = ""
	if (input.linkedEventId) {
		const target = await linkedEventTarget(input.linkedEventId)
		if (!target) return { error: "The linked event no longer exists. Pick another." as const }
		eventName = target.name
		eventLink = target.url
	} else if (input.linkUrl) {
		eventLink = input.linkUrl.startsWith("/") ? `${process.env.NEXT_PUBLIC_URL || ""}${input.linkUrl}` : input.linkUrl
	}

	const fetched = await fetchBlastAttachments(input.attachments || [])
	if (fetched.skipped.length > 0) console.warn("Announcement attachments skipped:", fetched.skipped)
	const unsubscribeId = unsubscribeGroupId()
	const html = buildBlastHtml({
		subject: input.subject,
		message: input.message,
		eventName,
		eventLink,
		emailType: "custom",
		baseUrl: process.env.NEXT_PUBLIC_URL || "",
		images: fetched.images,
		links: fetched.links,
		greetByName: input.greetByName,
		unsubscribe: !!unsubscribeId,
	})
	return { html, sendgridAttachments: fetched.attachments, unsubscribeId, skipped: fetched.skipped }
}
