/**
 * Gives every EXISTING co-host an explicit "Full access" role (2026-12-14).
 *
 *   npx tsx scripts/backfill-cohost-roles.ts            # dry run — prints what it would write
 *   npx tsx scripts/backfill-cohost-roles.ts --apply
 *
 * Co-host roles fail CLOSED: a co-host with no `coHostRoles` entry gets base access only (see
 * src/lib/event-hosts.ts). Co-hosts added before roles existed had full rights, so they keep
 * them: for every event with co-hosts, each co-host email — from `coHostEmails` and from the
 * accounts behind `coHostIds` (Users + EventUsers) — without an entry gets
 * `{ role: "full", permissions: <all> }`. Existing entries are never touched. Safe to re-run.
 *
 * RUN ONCE PER DATABASE (staging, then live after the deploy).
 */
import path from "path"
import dotenv from "dotenv"

dotenv.config({ path: path.join(process.cwd(), ".env.local") })
dotenv.config({ path: path.join(process.cwd(), ".env") })

async function run() {
	const apply = process.argv.includes("--apply")
	const { ensureDbConnected } = await import("../src/configs/database")
	const { Events } = await import("../src/models/events")
	const { Users } = await import("../src/models/userModal")
	const { EventUsers } = await import("../src/models/eventUsersModal")
	const { HOST_PERMISSIONS } = await import("../src/lib/event-hosts")

	if (!process.env.NEXT_EVENTS_DB_URL) throw new Error("NEXT_EVENTS_DB_URL is not set.")
	await ensureDbConnected()
	const conn = Events.collection.conn
	console.log(`db: ${conn.host} / ${conn.name} — ${apply ? "APPLY" : "dry run"}`)

	const events: any[] = await Events.find({
		$or: [{ "coHostIds.0": { $exists: true } }, { "coHostEmails.0": { $exists: true } }],
	})
		.select("_id name coHostIds coHostEmails coHostRoles")
		.lean()

	let written = 0
	for (const ev of events) {
		const ids = (ev.coHostIds || []).map(String)
		const [u, eu] = await Promise.all([
			Users.find({ _id: { $in: ids } }).select("email").lean(),
			EventUsers.find({ _id: { $in: ids } }).select("email").lean(),
		])
		const emails = new Set<string>(
			[...(ev.coHostEmails || []), ...[...u, ...eu].map((a: any) => a.email)]
				.map((e) => String(e || "").trim().toLowerCase())
				.filter(Boolean),
		)
		const have = new Set((ev.coHostRoles || []).map((r: any) => String(r.email || "").toLowerCase()))
		const missing = Array.from(emails).filter((e) => !have.has(e))
		if (!missing.length) continue
		console.log(`- ${ev._id} "${String(ev.name || "").slice(0, 40)}": full access for ${missing.length} co-host(s)`)
		if (apply) {
			await Events.updateOne(
				{ _id: ev._id },
				{ $push: { coHostRoles: { $each: missing.map((email) => ({ email, role: "full", permissions: [...HOST_PERMISSIONS] })) } } },
			)
		}
		written += missing.length
	}
	console.log(`${events.length} event(s) with co-hosts; ${written} role entr${written === 1 ? "y" : "ies"} ${apply ? "written" : "to write"}.`)
	await conn.close()
}

run().catch((err) => {
	console.error("Failed:", err)
	process.exit(1)
})
