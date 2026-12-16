import { sendResponse } from "@Jetzy/lib/helpers"
import { ResCode } from "@Jetzy/lib/responseCodes"
import type { NextApiRequest, NextApiResponse } from "next"
import { Events } from "@/models/events"
import { ensureDbConnected } from "@/configs/database"
import { getServerSession } from "next-auth"
import { authOptions } from "../../../auth/[...nextauth]"
import { datePollPayload } from "@/lib/date-poll-server"

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
	await ensureDbConnected()
	const { eventId } = req.query as { eventId: string }

	if (req.method === "GET") {
		try {
			const event = await Events.findById(eventId).select("datePoll name")
			if (!event) return sendResponse(res, null, "Event not found.", false, ResCode.NOT_FOUND)
			if (!event.datePoll?.isActive) return sendResponse(res, null, "No active poll for this event.", false, ResCode.NOT_FOUND)

			// Optional: a signed-in viewer gets `yourVote` back, so their earlier vote shows.
			const session = await getServerSession(req, res, authOptions)
			const viewerId = (session?.user as any)?.id ? String((session?.user as any).id) : null

			return sendResponse(res, await datePollPayload(event.datePoll, viewerId), "Poll fetched successfully.", true, ResCode.OK)
		} catch (error: any) {
			return sendResponse(res, null, error.message, false, ResCode.INTERNAL_SERVER_ERROR)
		}
	}

	return sendResponse(res, null, "Method not allowed.", false, ResCode.METHOD_NOT_ALLOWED)
}
