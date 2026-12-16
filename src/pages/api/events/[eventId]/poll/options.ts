import { sendResponse } from "@Jetzy/lib/helpers"
import { ResCode } from "@Jetzy/lib/responseCodes"
import type { NextApiRequest, NextApiResponse } from "next"
import { randomUUID } from "crypto"
import zod from "zod"
import mongoose from "mongoose"
import { getServerSession } from "next-auth"
import { authOptions } from "../../../auth/[...nextauth]"
import { Events } from "@/models/events"
import { ensureDbConnected } from "@/configs/database"
import { carryDraftForward } from "@/lib/event-draft"
import { canManageEvent } from "@/lib/event-hosts"
import { DATE_POLL_MAX_OPTIONS, pollAllowsGuestOptions } from "@/lib/date-poll"
import { datePollPayload } from "@/lib/date-poll-server"
import { DATE_POLL_OPTION_LABEL_LIMIT, EVENT_FIELD_MESSAGES } from "@/lib/event-field-limits"

const schema = zod.object({
	date: zod.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Pick a date."),
	time: zod.string().max(10).optional(),
	label: zod.string().trim().max(DATE_POLL_OPTION_LABEL_LIMIT, EVENT_FIELD_MESSAGES.pollOptionLabelTooLong).optional(),
})

/**
 * POST — a signed-in guest adds a date to the event's poll (the mobile app's
 * `POST /api/v2/events/:id/poll/options`, same rules). Hosts and admins may always add; anyone
 * else only while `datePoll.pollOptionConfigurableByJoinees` isn't false. A date already in
 * the poll is refused — the guest should vote for it instead.
 */
export default async function handler(req: NextApiRequest, res: NextApiResponse) {
	if (req.method !== "POST") {
		return sendResponse(res, null, "Method not allowed.", false, ResCode.METHOD_NOT_ALLOWED)
	}
	await ensureDbConnected()

	const { eventId } = req.query as { eventId: string }
	if (!mongoose.Types.ObjectId.isValid(eventId)) return sendResponse(res, null, "Event not found.", false, ResCode.NOT_FOUND)

	const session = await getServerSession(req, res, authOptions)
	const userId = (session?.user as any)?.id ? String((session?.user as any).id) : ""
	if (!userId) return sendResponse(res, null, "Sign in to suggest a date.", false, ResCode.UNAUTHORIZED)

	const parsed = schema.safeParse(req.body)
	if (!parsed.success) return sendResponse(res, parsed.error.errors, parsed.error.errors[0]?.message || "Invalid input.", false, ResCode.BAD_REQUEST)
	const { date, time, label } = parsed.data

	try {
		// `+draftRevision` for the carry-forward below — the field is `select: false`.
		const event = await Events.findOne({ _id: eventId, isDeleted: { $ne: true } }).select("+draftRevision datePoll ownerId coHostIds updatedAt")
		if (!event) return sendResponse(res, null, "Event not found.", false, ResCode.NOT_FOUND)
		if (!event.datePoll?.isActive) return sendResponse(res, null, "This event has no open date poll.", false, ResCode.BAD_REQUEST)

		const isHost = canManageEvent(event as any, userId, (session?.user as any)?.role)
		if (!isHost && !pollAllowsGuestOptions(event.datePoll)) {
			return sendResponse(res, null, "The host has turned off adding new dates to this poll.", false, ResCode.FORBIDDEN)
		}

		const options = event.datePoll.options || []
		if (options.some((o: any) => o.date === date)) {
			return sendResponse(res, null, "That date is already in the poll — vote for it instead.", false, ResCode.BAD_REQUEST)
		}
		if (options.length >= DATE_POLL_MAX_OPTIONS) {
			return sendResponse(res, null, `This poll already has ${DATE_POLL_MAX_OPTIONS} dates.`, false, ResCode.BAD_REQUEST)
		}

		const option = { id: randomUUID(), date, time: time || "", label: label || "", votes: [] as string[] }
		// The filter repeats the duplicate check so two guests adding the same date at once
		// can't both land it. A vote doesn't move `updatedAt` past the host's draft either —
		// see `carryDraftForward`.
		const result = await Events.updateOne(
			{ _id: eventId, "datePoll.isActive": true, "datePoll.options.date": { $ne: date } },
			{ $push: { "datePoll.options": option }, $set: { ...carryDraftForward(event as any) } },
		)
		if (!result.modifiedCount) {
			return sendResponse(res, null, "That date is already in the poll — vote for it instead.", false, ResCode.BAD_REQUEST)
		}

		const fresh = await Events.findById(eventId).select("datePoll").lean()
		return sendResponse(res, await datePollPayload((fresh as any)?.datePoll, userId), "Date added to the poll.", true, ResCode.OK)
	} catch (error: any) {
		return sendResponse(res, null, error.message, false, ResCode.INTERNAL_SERVER_ERROR)
	}
}
