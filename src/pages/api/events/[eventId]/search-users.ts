import { sendResponse } from "@Jetzy/lib/helpers"
import { ResCode } from "@Jetzy/lib/responseCodes"
import type { NextApiRequest, NextApiResponse } from "next"
import { getServerSession } from "next-auth"
import { authOptions } from "@/pages/api/auth/[...nextauth]"
import { Types } from "mongoose"
import { ensureDbConnected } from "@/configs/database"
import { Events } from "@/models/events"
import { canHost, HOST_FIELDS } from "@/lib/event-hosts"
import { isJetzyApiFailure, JETZY_NO_TOKEN_MESSAGE, jetzyApiErrorMessage, readJsonSafely } from "@/lib/jetzy-api-error"
import { readInviteFilterQuery } from "@/lib/invite-user-filters"

const JETZY_API = (process.env.NEXT_PUBLIC_JETZY_API_URL || "https://test.jetzy.com/api").replace(/\/$/, "")

/**
 * GET /api/events/[eventId]/search-users?query=&page=&perPage=[&location=lat,lng&distance=miles][&interests=id,id]
 * Proxies to Jetzy GET /v2/events/{eventId}/users with the signed-in person's Jetzy token.
 * The location / interest filters are checked here (`readInviteFilterQuery`) and forwarded as is —
 * see src/lib/invite-user-filters.ts for what the backend does with them.
 * A failure comes back as `{ status: false, message }` with a message the modal shows as is —
 * never as an empty result, which the modal would render as "No users found".
 */
export default async function handler(req: NextApiRequest, res: NextApiResponse) {
	if (req.method !== "GET") {
		return sendResponse(res, null, "Method not allowed", false, ResCode.METHOD_NOT_ALLOWED)
	}

	const session = await getServerSession(req, res, authOptions)
	if (!session) {
		return sendResponse(res, null, "Unauthorized. Please login.", false, ResCode.UNAUTHORIZED)
	}

	const accessToken = (session as any).accessToken
	if (!accessToken) {
		return sendResponse(res, null, JETZY_NO_TOKEN_MESSAGE, false, ResCode.UNAUTHORIZED)
	}

	const { eventId, query = "", page = "1", perPage = "20" } = req.query as Record<string, string>

	// Inviting (Invites & blasts) and album tagging (Albums) are the two callers. The backend
	// only knows the owner, so this is where co-host roles are enforced.
	if (!eventId || !Types.ObjectId.isValid(eventId)) {
		return sendResponse(res, null, "Invalid event id.", false, ResCode.BAD_REQUEST)
	}
	await ensureDbConnected()
	const event = await Events.findOne({ _id: new Types.ObjectId(eventId), isDeleted: false }).select(HOST_FIELDS).lean()
	if (!event) return sendResponse(res, null, "Event not found.", false, ResCode.NOT_FOUND)
	if (!canHost(event, (session as any)?.user, ["messaging", "albums"])) {
		return sendResponse(res, null, "You don't have access to invite guests for this event.", false, ResCode.FORBIDDEN)
	}

	const filters = readInviteFilterQuery(req.query)
	if ("error" in filters) return sendResponse(res, null, filters.error, false, ResCode.BAD_REQUEST)

	const params = new URLSearchParams({ perPage, page })
	if (query) params.set("query", query)
	for (const [key, value] of Object.entries(filters.params)) params.set(key, value)

	const url = `${JETZY_API}/v2/events/${eventId}/users?${params.toString()}`

	try {
		const upstream = await fetch(url, {
			headers: {
				"Content-Type": "application/json",
				"Accept": "application/json",
				"Authorization": `Bearer ${accessToken}`,
			},
		})
		const data = await readJsonSafely(upstream)
		if (isJetzyApiFailure(upstream.status, data)) {
			console.warn(`[search-users] upstream ${upstream.status} for event ${eventId}`)
			const status = upstream.status >= 400 && upstream.status < 600 ? upstream.status : ResCode.BAD_GATEWAY
			return sendResponse(res, null, jetzyApiErrorMessage(upstream.status, data, "Couldn't search Jetzy users right now. Please try again."), false, status)
		}
		return res.status(200).json(data)
	} catch (err: any) {
		console.error("[search-users] Error:", err)
		return sendResponse(res, null, "Couldn't reach Jetzy to search users. Please try again.", false, ResCode.BAD_GATEWAY)
	}
}
