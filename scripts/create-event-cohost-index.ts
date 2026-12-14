/**
 * Creates the index for event co-hosts (2026-12-14).
 *
 *   npx tsx scripts/create-event-cohost-index.ts
 *
 * - `events { coHostIds }` — My Events / bookings lists ask "events this user owns OR co-hosts"
 *   (`hostedByFilter` in src/lib/event-hosts.ts). `ownerId` is already indexed. Non-unique,
 *   multikey; sparse in practice (absent on almost every event).
 * - `events { coHostEmails }` — every sign-in asks "which events invited this email as a co-host"
 *   (`claimCoHostInvites` in src/lib/event-hosts-server.ts).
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
	const { Events } = await import("../src/models/events")

	if (!process.env.NEXT_EVENTS_DB_URL) {
		throw new Error("NEXT_EVENTS_DB_URL is not set — refusing to run against the localhost fallback.")
	}
	await ensureDbConnected()

	await Events.collection.createIndex({ coHostIds: 1 })
	await Events.collection.createIndex({ coHostEmails: 1 })
	console.log("events:", (await Events.collection.indexes()).map((i) => i.name).join(", "))

	await Events.collection.conn.close()
}

run().catch((err) => {
	console.error("Failed:", err)
	process.exit(1)
})
