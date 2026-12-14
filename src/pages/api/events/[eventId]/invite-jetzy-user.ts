import { canHost } from "@/lib/event-hosts"
import { sendResponse } from "@Jetzy/lib/helpers"
import { ResCode } from "@Jetzy/lib/responseCodes"
import type { NextApiRequest, NextApiResponse } from "next"
import { Events } from "@/models/events"
import { isPendingAdminApproval, PENDING_APPROVAL_MESSAGE } from "@/lib/event-approval"
import { ensureDbConnected } from "@/configs/database"
import { getServerSession } from "next-auth"
import { authOptions } from "@/pages/api/auth/[...nextauth]"
import { Types } from "mongoose"
import { isJetzyApiFailure, JETZY_NO_TOKEN_MESSAGE, jetzyApiErrorMessage, readJsonSafely } from "@/lib/jetzy-api-error"

const JETZY_API = (process.env.NEXT_PUBLIC_JETZY_API_URL || "https://test.jetzy.com/api").replace(/\/$/, "")

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
	if (req.method !== "POST") {
		return sendResponse(res, null, "Method not allowed", false, ResCode.METHOD_NOT_ALLOWED)
	}

	await ensureDbConnected()

	const session = await getServerSession(req, res, authOptions)
	if (!session) {
		return sendResponse(res, null, "Unauthorized. Please login.", false, ResCode.UNAUTHORIZED)
	}

	const { eventId } = req.query as { eventId: string }
	const { userId } = req.body

	if (!userId) {
		return sendResponse(res, null, "userId is required", false, ResCode.BAD_REQUEST)
	}

	const userRole = (session.user as any)?.role
	const sessionUserId = (session.user as any)?._id?.toString()
	const isAdmin = userRole === "admin" || userRole === "super admin"
	const accessToken = (session as any).accessToken

	// Loaded for everyone (not just non-admins) because the pending-approval gate depends
	// on event state, not on the caller's role.
	const event = await Events.findOne(
		{ _id: new Types.ObjectId(eventId), isDeleted: false },
		{ ownerId: 1, coHostIds: 1, coHostRoles: 1, privacy: 1, adminApprovalStatus: 1 },
	).lean()
	if (!event) {
		return sendResponse(res, null, "Event not found.", false, ResCode.NOT_FOUND)
	}

	if (!isAdmin && !canHost(event, (session as any)?.user, "messaging")) {
		return sendResponse(res, null, "Access denied.", false, ResCode.FORBIDDEN)
	}

	// The invitee can't open a pending event yet.
	if (isPendingAdminApproval(event as any)) {
		return sendResponse(res, null, PENDING_APPROVAL_MESSAGE, false, ResCode.FORBIDDEN)
	}

	// The invite is the Jetzy backend's (push + its own email), sent with the host's token. Its
	// failure is reported, never answered with "Invitation sent!" — an expired token used to look
	// exactly like a successful invite.
	if (!accessToken) {
		return sendResponse(res, null, JETZY_NO_TOKEN_MESSAGE, false, ResCode.UNAUTHORIZED)
	}

	try {
		const inviteRes = await fetch(`${JETZY_API}/v2/events/${eventId}/members/invite`, {
			method: "POST",
			headers: {
				"Content-Type": "application/json",
				"Accept": "application/json",
				"Authorization": `Bearer ${accessToken}`,
			},
			body: JSON.stringify({ userId, mobile: false }),
		})
		const body = await readJsonSafely(inviteRes)
		if (isJetzyApiFailure(inviteRes.status, body)) {
			console.warn(`[invite-jetzy-user] upstream ${inviteRes.status} for event ${eventId}`)
			const status = inviteRes.status >= 400 && inviteRes.status < 600 ? inviteRes.status : ResCode.BAD_GATEWAY
			return sendResponse(res, null, jetzyApiErrorMessage(inviteRes.status, body, "Couldn't send the invitation. Please try again."), false, status)
		}
	} catch (err) {
		console.error("[invite-jetzy-user] Invite failed:", err)
		return sendResponse(res, null, "Couldn't reach Jetzy to send the invitation. Please try again.", false, ResCode.BAD_GATEWAY)
	}

	return sendResponse(res, { inviteSent: true }, "Invitation sent.", true, ResCode.OK)
}
