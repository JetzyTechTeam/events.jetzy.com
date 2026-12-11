import { eventMedia, type EventMedia } from "@/lib/event-media"
import { benefitChips } from "@/lib/event-field-limits"
import { resolveGuestLocation } from "@/lib/event-location"
import { getEventZone } from "@/utils/eventTime"
import moment from "moment-timezone"

/**
 * Event-page announcements (admin) — PURE AND CLIENT-SAFE. The banner component, the admin page
 * and the API routes all use these, so the limits and the "is it live" rule can't drift.
 * Server-only reads live in `event-announcements-server.ts`.
 */

export const ANNOUNCEMENT_TITLE_MAX = 120
export const ANNOUNCEMENT_MESSAGE_MAX = 600
export const ANNOUNCEMENT_CTA_MAX = 40
export const ANNOUNCEMENT_DEFAULT_CTA = "View event"
/** Pages one announcement may show on. Far above the number of events, still a bound. */
export const ANNOUNCEMENT_MAX_EVENTS = 5000
/** Banners one event page shows at once, as slides (2026-12-11). Past this, nobody looks. */
export const ANNOUNCEMENT_MAX_SLIDES = 5
/** Auto-advance between slides. Stops for good on the visitor's first touch; never under reduced motion. */
export const ANNOUNCEMENT_SLIDE_MS = 7000

/**
 * Email pacing — at most this many emails per round, ACROSS all announcements, so SendGrid only
 * ever sees small bursts (decided 2026-12-10). A round runs when an admin presses Send now and then
 * from the cron (`/api/cron/announcements`), never sooner than `ANNOUNCEMENT_ROUND_GAP_MS` after
 * the previous round of the same announcement.
 */
export const ANNOUNCEMENT_ROUND_SIZE = 200
export const ANNOUNCEMENT_ROUND_GAP_MS = 60 * 60 * 1000
/** How far ahead a send may be scheduled. */
export const ANNOUNCEMENT_SCHEDULE_MAX_DAYS = 90

export type AnnouncementEmailStatus = "scheduled" | "sending" | "sent"

/** Email text is frozen once the first round has gone (a scheduled one can still be edited). */
export const announcementEmailLocked = (status?: string | null) => status === "sending" || status === "sent"

/** Rounds still to go for `remaining` people, e.g. 650 → 4. */
export const announcementRoundsLeft = (remaining: number) => Math.ceil(Math.max(0, remaining) / ANNOUNCEMENT_ROUND_SIZE)

/** What the event page receives — public fields only, the link already resolved. */
export type PublicAnnouncement = {
	_id: string
	/** The admin's title, else the linked event's name. */
	title: string
	message: string
	/** The admin's uploaded image, else the linked event's lead media. Empty = none. */
	imageUrl: string
	/** `imageUrl` is a video (an event whose lead media is one) — shown as its first frame. */
	imageIsVideo?: boolean
	/** The linked event's benefit chips, as its own page shows them. */
	benefits?: string[]
	/** The linked event's date/time in its own zone, e.g. "Sat, Dec 20, 2026 · 7:00 PM EST". */
	when?: string
	/** The linked event's place — never the real address when it's withheld until booking. */
	where?: string
	ctaLabel: string
	/** Absolute or site-relative url. Empty = no button. */
	linkUrl: string
}

/**
 * What a banner borrows from the event it promotes (2026-12-10): its lead image/video, the same one
 * its cards show (`eventMedia(event)[0]`, the host's order), and its benefit chips. Read LIVE from the
 * event — never copied onto the announcement — so a later edit to the event shows on the banner.
 */
export function announcementEventBits(event: any): { leadMedia: EventMedia | null; benefits: string[]; when: string; where: string } {
	return {
		leadMedia: eventMedia(event)[0] || null,
		benefits: benefitChips(typeof event?.benefits === "string" ? event.benefits : ""),
		when: announcementWhen(event),
		where: announcementWhere(event),
	}
}

/** Date (and time, when the event has one) in the EVENT's zone — the same rule as the event cards. */
export function announcementWhen(event: any): string {
	if (!event?.startsOn) return event?.datePoll?.isActive ? "Date to be decided (polling)" : "Date to be decided"
	const d = moment.utc(event.startsOn).tz(getEventZone(event.timezone))
	if (!d.isValid()) return ""
	const day = d.format("ddd, MMM D, YYYY")
	return event.hasStartTime !== false ? `${day} · ${d.format("h:mm A z")}` : day
}

/**
 * Where, as a guest who hasn't booked may see it. `locationDisclosedAfterBooking` hides the address
 * on the event's own page, so the banner never shows it either. No venue at all = "" (no line).
 */
export function announcementWhere(event: any): string {
	if (event?.locationDisclosedAfterBooking) return "Address shared after booking"
	return resolveGuestLocation(event).replace(/\s+/g, " ").trim()
}

/** Live = switched on, not deleted, and `showUntil` (when set) still ahead. */
export function announcementIsLive(a: { isActive?: boolean; isDeleted?: boolean; showUntil?: Date | string | null }, now: number = Date.now()): boolean {
	if (!a?.isActive || a.isDeleted) return false
	if (a.showUntil == null || a.showUntil === "") return true
	const until = new Date(a.showUntil).getTime()
	return Number.isNaN(until) ? true : until > now
}

/** localStorage key for a visitor who closed this banner. Per announcement, so a new one shows. */
export const announcementDismissKey = (id: string) => `jetzy_announce_dismissed:${id}`

/**
 * A link the admin typed. Adds `https://` to a bare `www.x.com` (relative = dead link) and refuses
 * anything that isn't http(s) or a site path. Returns "" when empty, null when refused.
 */
export function normalizeAnnouncementLink(raw: unknown): string | null {
	const s = String(raw ?? "").trim()
	if (!s) return ""
	if (s.startsWith("/") && !s.startsWith("//")) return s
	const withScheme = /^[a-z][a-z0-9+.-]*:/i.test(s) ? s : `https://${s}`
	try {
		const u = new URL(withScheme)
		return u.protocol === "http:" || u.protocol === "https:" ? u.toString() : null
	} catch {
		return null
	}
}
