import { Model, Schema, Types } from "mongoose"
import { dbconn } from "@/configs/database"

/**
 * An admin announcement shown as a BANNER at the top of chosen event pages (e.g. "Join our holiday
 * party" on every past event), plus a one-time email to the booked guests of those events.
 *
 * Its OWN collection, never a field on `events`: that collection is shared with the mobile app and
 * the admin portal, and one announcement spans many events.
 *
 * Banner and email are independent:
 *  - The banner is live while `isActive` and before `showUntil`, on every event in `eventIds`.
 *    Editable at any time (text, events, on/off).
 *  - The email is sent ONCE. `emailStatus` absent = not sent; "scheduled" = waiting for
 *    `scheduledAt` (still editable, cancellable); "sending" = recipients stored, rounds of
 *    `ANNOUNCEMENT_ROUND_SIZE` going out at most once per `ANNOUNCEMENT_ROUND_GAP_MS` (`nextRoundAt`);
 *    "sent" = done. Once the first round goes the email fields are locked.
 *
 * No defaults on optional fields — absent means "never set", which the code relies on.
 */

import type { AnnouncementEmailStatus } from "@/lib/event-announcements"
export type { AnnouncementEmailStatus }

export interface IAnnouncementRecipient {
	email: string
	name?: string
	/** "pending" until its batch runs, then "sent" / "failed". No enum — kept open. */
	status: string
	reason?: string
}

export interface IEventAnnouncement {
	_id?: Types.ObjectId
	// ---- Banner ----
	title?: string
	message?: string
	imageUrl?: string
	ctaLabel?: string
	/** The event being promoted (the holiday party). The banner button and the email button go there. */
	linkedEventId?: Types.ObjectId
	/** A plain url instead of an event. Used only when no `linkedEventId`. */
	linkUrl?: string
	/** Event pages the banner shows on. */
	eventIds: Types.ObjectId[]
	/** Banner hides after this instant. Absent = no end. */
	showUntil?: Date
	isActive: boolean
	isDeleted?: boolean
	// ---- Email ----
	emailSubject?: string
	emailMessage?: string
	greetByName?: boolean
	attachments?: Array<{ url: string; filename: string; contentType: string; size: number; mode?: "attach" | "link" }>
	emailStatus?: AnnouncementEmailStatus
	recipients?: IAnnouncementRecipient[]
	recipientCount?: number
	succeededCount?: number
	failedCount?: number
	unsubscribeGroupId?: number
	/** When a scheduled send starts, and who scheduled it. Absent = not scheduled. */
	scheduledAt?: Date
	scheduledBy?: Types.ObjectId
	scheduledByEmail?: string
	/** Earliest time the next round may go. Absent = now. */
	nextRoundAt?: Date
	lastRoundAt?: Date
	/** Rows attempted in the last round — feeds the platform-wide hourly allowance. */
	lastRoundCount?: number
	/** Held while one round is being sent, so two callers never send the same rows. */
	batchLockUntil?: Date
	emailStartedAt?: Date
	sentAt?: Date
	sentBy?: Types.ObjectId
	sentByEmail?: string
	// ---- Audit ----
	createdBy?: Types.ObjectId
	createdByEmail?: string
	updatedBy?: Types.ObjectId
	updatedByEmail?: string
	createdAt?: Date
	updatedAt?: Date
}

const eventAnnouncementSchema = new Schema<IEventAnnouncement>(
	{
		// Absent = the linked event's name (resolved when shown). Required only without a linked event.
		title: { type: String, required: false },
		message: { type: String, required: false },
		imageUrl: { type: String, required: false },
		ctaLabel: { type: String, required: false },
		linkedEventId: { type: Schema.Types.ObjectId, ref: "Events", required: false },
		linkUrl: { type: String, required: false },
		eventIds: { type: [Schema.Types.ObjectId], required: true },
		showUntil: { type: Date, required: false },
		isActive: { type: Boolean, required: true },
		isDeleted: { type: Boolean, required: false },
		emailSubject: { type: String, required: false },
		emailMessage: { type: String, required: false },
		greetByName: { type: Boolean, required: false },
		attachments: {
			type: [
				{
					_id: false,
					url: { type: String, required: true },
					filename: { type: String, required: true },
					contentType: { type: String, required: true },
					size: { type: Number, required: true },
					mode: { type: String, required: false },
				},
			],
			required: false,
			default: undefined,
		},
		emailStatus: { type: String, required: false },
		recipients: {
			type: [
				{
					_id: false,
					email: { type: String, required: true },
					name: { type: String, required: false },
					status: { type: String, required: true },
					reason: { type: String, required: false },
				},
			],
			required: false,
			default: undefined,
		},
		recipientCount: { type: Number, required: false },
		succeededCount: { type: Number, required: false },
		failedCount: { type: Number, required: false },
		unsubscribeGroupId: { type: Number, required: false },
		scheduledAt: { type: Date, required: false },
		scheduledBy: { type: Schema.Types.ObjectId, required: false },
		scheduledByEmail: { type: String, required: false },
		nextRoundAt: { type: Date, required: false },
		lastRoundAt: { type: Date, required: false },
		lastRoundCount: { type: Number, required: false },
		batchLockUntil: { type: Date, required: false },
		emailStartedAt: { type: Date, required: false },
		sentAt: { type: Date, required: false },
		sentBy: { type: Schema.Types.ObjectId, required: false },
		sentByEmail: { type: String, required: false },
		createdBy: { type: Schema.Types.ObjectId, required: false },
		createdByEmail: { type: String, required: false },
		updatedBy: { type: Schema.Types.ObjectId, required: false },
		updatedByEmail: { type: String, required: false },
	},
	{ timestamps: true },
)

// The event page reads "live announcements for this event" on every load. Built by
// scripts/create-event-announcement-index.ts (autoIndex is off).
eventAnnouncementSchema.index({ eventIds: 1, isActive: 1 })
// The cron asks "what is due?" every run.
eventAnnouncementSchema.index({ emailStatus: 1, scheduledAt: 1, nextRoundAt: 1 })

export const EventAnnouncements: Model<IEventAnnouncement> =
	dbconn.models["EventAnnouncements"] ||
	dbconn.model<IEventAnnouncement>("EventAnnouncements", eventAnnouncementSchema, "admin-event-announcements")
