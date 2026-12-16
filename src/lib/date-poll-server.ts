import mongoose from "mongoose"
import { Users } from "@/models/userModal"
import { pollAllowsGuestOptions } from "@/lib/date-poll"

/**
 * The poll as the event page reads it: vote counts, voter names/photos, the viewer's own
 * vote and whether guests may add a date. One shape for GET /poll, POST /poll/vote and
 * POST /poll/options (the mobile backend's `enrichDatePoll` returns the same keys).
 */
export async function datePollPayload(datePoll: any, viewerId?: string | null) {
	const options: any[] = datePoll?.options || []

	const voterIds = new Set<string>()
	for (const opt of options) {
		for (const vid of opt.votes || []) {
			if (mongoose.Types.ObjectId.isValid(vid)) voterIds.add(String(vid))
		}
	}

	const usersMap = new Map<string, { id: string; name: string; image: string | null }>()
	if (voterIds.size > 0) {
		const users = await Users.find({ _id: { $in: Array.from(voterIds) } }).select("firstName lastName image").lean()
		users.forEach((u: any) => {
			usersMap.set(u._id.toString(), {
				id: u._id.toString(),
				name: `${u.firstName || ""} ${u.lastName || ""}`.trim() || "Guest",
				image: u.image || null,
			})
		})
	}

	let yourVote: string | null = null
	const shaped = options.map((opt: any) => {
		const votes: string[] = (opt.votes || []).map((v: any) => String(v))
		const hasVoted = !!viewerId && votes.includes(viewerId)
		if (hasVoted) yourVote = opt.id
		return {
			id: opt.id,
			date: opt.date,
			time: opt.time,
			label: opt.label,
			voteCount: votes.length,
			hasVoted,
			voters: votes.map((vid) => usersMap.get(vid) || { id: vid, name: "Guest", image: null }),
		}
	})

	return {
		isActive: !!datePoll?.isActive,
		question: datePoll?.question,
		options: shaped,
		totalVotes: shaped.reduce((sum, o) => sum + o.voteCount, 0),
		yourVote,
		pollOptionConfigurableByJoinees: pollAllowsGuestOptions(datePoll),
	}
}
