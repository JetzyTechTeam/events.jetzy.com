import type { NextApiRequest, NextApiResponse } from "next"
import { Types } from "mongoose"
import { ensureDbConnected } from "@/configs/database"
import { requireAdminSession } from "@/lib/attendee-mail-server"
import { runAnnouncementRound, startAnnouncementSend } from "@/lib/announcement-send-server"

/**
 * POST /api/admin/announcements/:id/send — admin only. "Send now".
 *
 * Starts the send (cancelling a schedule, if any) and sends the FIRST round — up to 200, less if
 * other announcements already used this hour's allowance. The rest go out automatically, 200 an
 * hour, from `/api/cron/announcements`. See `src/lib/announcement-send-server.ts`.
 *
 * Calling it again while sending does not jump the queue: a round is only sent when it is due.
 */
export default async function handler(req: NextApiRequest, res: NextApiResponse) {
	if (req.method !== "POST") return res.status(405).json({ error: "Method not allowed" })
	await ensureDbConnected()
	const session = await requireAdminSession(req, res)
	if (!session) return

	const id = String(req.query.id || "")
	if (!Types.ObjectId.isValid(id)) return res.status(400).json({ error: "Invalid announcement." })
	const _id = new Types.ObjectId(id)

	const started = await startAnnouncementSend(_id, { userId: (session.user as any)?._id?.toString(), email: (session.user as any)?.email })
	if ("error" in started) return res.status(started.status).json({ error: started.error })
	const isFirstRound = !started.doc?.lastRoundAt

	const result = await runAnnouncementRound(_id, { force: isFirstRound })
	if ("error" in result) return res.status(result.status).json({ error: result.error })
	return res.status(200).json(result)
}
