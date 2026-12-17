import { sendResponse } from "@/lib/helpers"
import { ResCode } from "@/lib/responseCodes"
import { Events } from "@/models/events"
import { NextApiRequest, NextApiResponse } from "next"
import { ensureDbConnected } from "@/configs/database"
import { getServerSession } from "next-auth"
import { authOptions } from "../../auth/[...nextauth]"
import { canManageEvent } from "@/lib/event-hosts"
import { withGuestSafeTickets } from "@/lib/ticket-bid"

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
	if (req.method !== "GET") return sendResponse(res, null, "Method not allowed", false, ResCode.METHOD_NOT_ALLOWED)
	try {
		await ensureDbConnected()
		// get the request path parameter
		const { eventId } = req.query

		// get the event from the database
		const event = await Events.findById(eventId)
		if (!event) return sendResponse(res, null, "Event not found", false, ResCode.NOT_FOUND)

		// Public route: a hidden suggested bid goes only to the event's hosts and admins.
		const session = await getServerSession(req, res, authOptions).catch(() => null)
		const user = session?.user as any
		const data = event.toJSON()
		return sendResponse(res, canManageEvent(event as any, user?._id?.toString(), user?.role) ? data : withGuestSafeTickets(data), "Event retrieved successfully!", true, ResCode.OK)
	} catch (error: any) {
		console.log("Error:", error.message)
		return sendResponse(res, null, error.message, false, ResCode.INTERNAL_SERVER_ERROR)
	}
}
