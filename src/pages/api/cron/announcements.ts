import type { NextApiRequest, NextApiResponse } from "next"
import { timingSafeEqual } from "crypto"
import { ensureDbConnected } from "@/configs/database"
import { EventAnnouncements } from "@/models/admin/event-announcements"
import { hourlyAllowance, runAnnouncementRound, startAnnouncementSend } from "@/lib/announcement-send-server"

/**
 * GET /api/cron/announcements — the announcement email scheduler. Called by a cron, never a person.
 *
 * Each run:
 *  1. starts every SCHEDULED announcement whose `scheduledAt` has passed (builds its list);
 *  2. sends one round for each SENDING announcement whose `nextRoundAt` has passed, oldest first,
 *     until this hour's platform-wide allowance (200) is used up.
 * The pacing lives in the data (`nextRoundAt`, the hourly allowance), so it doesn't matter how often
 * the cron fires — every 15 minutes, hourly, or daily — it can never send more than 200 an hour.
 *
 * Auth: `Authorization: Bearer <CRON_SECRET>` — what Vercel Cron sends when `CRON_SECRET` is set.
 * No secret configured = the route refuses everything (never an open mail trigger).
 */
export const config = { maxDuration: 300 }

const authorized = (req: NextApiRequest) => {
	const secret = (process.env.CRON_SECRET || "").trim()
	if (!secret) return false
	const given = String(req.headers.authorization || "")
	const expected = `Bearer ${secret}`
	const a = Buffer.from(given)
	const b = Buffer.from(expected)
	return a.length === b.length && timingSafeEqual(a, b)
}

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
	if (req.method !== "GET" && req.method !== "POST") return res.status(405).json({ error: "Method not allowed" })
	if (!authorized(req)) return res.status(401).json({ error: "Unauthorized" })
	await ensureDbConnected()

	const now = new Date()
	const log: any[] = []

	// 1. Scheduled → sending.
	const due: any[] = await EventAnnouncements.find({ isDeleted: { $ne: true }, emailStatus: "scheduled", scheduledAt: { $lte: now } })
		.select("_id scheduledBy scheduledByEmail")
		.sort({ scheduledAt: 1 })
		.limit(20)
		.lean()
	for (const d of due) {
		const r = await startAnnouncementSend(d._id, { userId: d.scheduledBy ? String(d.scheduledBy) : undefined, email: d.scheduledByEmail })
		log.push({ id: String(d._id), started: !("error" in r), ...("error" in r ? { error: r.error } : {}) })
		if ("error" in r) {
			// Can't start (e.g. nobody booked any more) — drop the schedule so it doesn't retry forever.
			await EventAnnouncements.updateOne({ _id: d._id, emailStatus: "scheduled" }, { $unset: { emailStatus: "", scheduledAt: "" } })
		}
	}

	// 2. Rounds, while the hour's allowance lasts.
	const sending: any[] = await EventAnnouncements.find({
		isDeleted: { $ne: true },
		emailStatus: "sending",
		$or: [{ nextRoundAt: { $exists: false } }, { nextRoundAt: null }, { nextRoundAt: { $lte: now } }],
	})
		.select("_id")
		.sort({ emailStartedAt: 1 })
		.limit(20)
		.lean()
	for (const s of sending) {
		if ((await hourlyAllowance()).left === 0) break
		const r = await runAnnouncementRound(s._id)
		log.push({ id: String(s._id), ...("error" in r ? { error: r.error } : { sent: r.sentNow, remaining: r.remaining }) })
	}

	return res.status(200).json({ ok: true, ranAt: now.toISOString(), log })
}
