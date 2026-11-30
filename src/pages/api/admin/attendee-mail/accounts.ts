import type { NextApiRequest, NextApiResponse } from "next"
import { ensureDbConnected } from "@/configs/database"
import { findJetzyAppAccounts, requireAdminSession } from "@/lib/attendee-mail-server"

/**
 * POST /api/admin/attendee-mail/accounts { emails: string[] } — admin only.
 *
 * Which of these addresses belong to someone on the Jetzy app (a live `users` account). The Email
 * Attendees page uses it for "Select non-users" / "Select app users" and the "Not on Jetzy" tag.
 * Returns `{ data: { users: string[] } }` — the lower-cased addresses that DO have an account.
 */
export const MAX_ACCOUNT_LOOKUP = 3000

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
	if (req.method !== "POST") return res.status(405).json({ error: "Method not allowed" })
	await ensureDbConnected()
	const session = await requireAdminSession(req, res)
	if (!session) return

	const raw = Array.isArray(req.body?.emails) ? req.body.emails : []
	if (raw.length > MAX_ACCOUNT_LOOKUP) return res.status(400).json({ error: `Check at most ${MAX_ACCOUNT_LOOKUP} addresses at once.` })

	const users = await findJetzyAppAccounts(raw.map((e: unknown) => String(e ?? "")))
	return res.status(200).json({ data: { users } })
}
