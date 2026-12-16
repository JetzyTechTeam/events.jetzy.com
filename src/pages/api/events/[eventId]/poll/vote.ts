import { sendResponse } from "@Jetzy/lib/helpers"
import { ResCode } from "@Jetzy/lib/responseCodes"
import type { NextApiRequest, NextApiResponse } from "next"
import { Events } from "@/models/events"
import { ensureDbConnected } from "@/configs/database"
import { datePollPayload } from "@/lib/date-poll-server"
import { getServerSession } from "next-auth"
import { authOptions } from "../../../auth/[...nextauth]"
import zod from "zod"
import { carryDraftForward } from "@/lib/event-draft"

const schema = zod.object({
	optionId: zod.string().nonempty(),
	voterId: zod.string().optional(), // anonymous voter token if not logged in
})

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
	await ensureDbConnected()
	const { eventId } = req.query as { eventId: string }

	if (req.method !== "POST") {
		return sendResponse(res, null, "Method not allowed.", false, ResCode.METHOD_NOT_ALLOWED)
	}

	const session = await getServerSession(req, res, authOptions)
	const parsed = schema.safeParse(req.body)
	if (!parsed.success) return sendResponse(res, parsed.error.errors, "Invalid input.", false, ResCode.BAD_REQUEST)

	const { optionId, voterId } = parsed.data
	// Ensure the user is logged in
	// @ts-ignore
	const voterIdentifier: string = session?.user?.id
	if (!voterIdentifier) return sendResponse(res, null, "You must be logged in to vote.", false, ResCode.BAD_REQUEST)

	try {
		// `+draftRevision` for the carry-forward below — the field is `select: false`.
		const event = await Events.findById(eventId).select("+draftRevision")
		if (!event) return sendResponse(res, null, "Event not found.", false, ResCode.NOT_FOUND)
		if (!event.datePoll?.isActive) return sendResponse(res, null, "No active poll for this event.", false, ResCode.NOT_FOUND)

		const optionIndex = event.datePoll.options.findIndex((o) => o.id === optionId)
		if (optionIndex === -1) return sendResponse(res, null, "Poll option not found.", false, ResCode.NOT_FOUND)

		// Remove voter from all options first (one vote per poll)
		for (const opt of event.datePoll.options) {
			opt.votes = opt.votes.filter((v) => v !== voterIdentifier)
		}

		// Add vote to selected option
		event.datePoll.options[optionIndex].votes.push(voterIdentifier)
		// A vote is a GUEST action and changes nothing the host was editing, but it moves
		// `updatedAt` — which Manage Event reads to decide whether the host's shadow draft is
		// still newer than the live record. Without this, a single guest voting discarded
		// every unpublished edit the host had in progress.
		// Only the votes move. Writing the whole `datePoll` back would also rewrite the poll's
		// other keys (the mobile app's `pollOptionConfigurableByJoinees` among them) and race a
		// guest adding a date at the same moment.
		const votesSet: Record<string, string[]> = {}
		event.datePoll.options.forEach((opt, i) => { votesSet[`datePoll.options.${i}.votes`] = opt.votes })
		await Events.updateOne(
			{ _id: eventId, [`datePoll.options.${optionIndex}.id`]: optionId },
			{ $set: { ...votesSet, ...carryDraftForward(event as any) } },
		)

		return sendResponse(res, await datePollPayload(event.datePoll, voterIdentifier), "Vote recorded.", true, ResCode.OK)
	} catch (error: any) {
		return sendResponse(res, null, error.message, false, ResCode.INTERNAL_SERVER_ERROR)
	}
}
