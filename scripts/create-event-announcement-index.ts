/**
 * Creates the index for admin event announcements (the banner on event pages).
 *
 *   npx tsx scripts/create-event-announcement-index.ts
 *
 * - `admin-event-announcements { eventIds, isActive }` — the event page asks "live announcement for
 *   this event?" on every load. Non-unique.
 * - `{ emailStatus, scheduledAt, nextRoundAt }` — the cron's "what is due?" query.
 *
 * `collection.createIndex`, never `syncIndexes()` — the mobile app and the admin portal share this
 * database, and syncIndexes drops anything they created.
 *
 * RUN ONCE PER DATABASE. Test and live are separate. Safe to re-run.
 */
import path from "path"
import dotenv from "dotenv"

dotenv.config({ path: path.join(process.cwd(), ".env.local") })
dotenv.config({ path: path.join(process.cwd(), ".env") })

async function run() {
	const { ensureDbConnected } = await import("../src/configs/database")
	const { EventAnnouncements } = await import("../src/models/admin/event-announcements")

	if (!process.env.NEXT_EVENTS_DB_URL) {
		throw new Error("NEXT_EVENTS_DB_URL is not set — refusing to run against the localhost fallback.")
	}
	await ensureDbConnected()

	await EventAnnouncements.collection.createIndex({ eventIds: 1, isActive: 1 })
	await EventAnnouncements.collection.createIndex({ emailStatus: 1, scheduledAt: 1, nextRoundAt: 1 })
	console.log("admin-event-announcements:", (await EventAnnouncements.collection.indexes()).map((i) => i.name).join(", "))

	await EventAnnouncements.collection.conn.close()
}

run().catch((err) => {
	console.error("Failed:", err)
	process.exit(1)
})
