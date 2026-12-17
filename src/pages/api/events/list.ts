// Next.js API route support: https://nextjs.org/docs/api-routes/introduction
import { sendResponse } from "@Jetzy/lib/helpers"
import { ResCode } from "@Jetzy/lib/responseCodes"
import type { NextApiRequest, NextApiResponse } from "next"
import { Events } from "@/models/events"
import { ensureDbConnected } from "@/configs/database"
import { escapeRegExp } from "@/utils/text"
import { attachEventViewCounts } from "@/lib/event-view-counts"
import { getServerSession } from "next-auth"
import { authOptions } from "../auth/[...nextauth]"
import { z } from "zod"
import { canManageEvent } from "@/lib/event-hosts"
import { withGuestSafeTickets } from "@/lib/ticket-bid"

const validationSchema = z.object({
	limit: z.number().int().positive().optional(),
	page: z.number().int().positive().optional(),
	locFilter: z.string().optional(),
})

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
	if (req.method !== "GET") return sendResponse(res, null, "Method not allowed", false, ResCode.METHOD_NOT_ALLOWED)
	await ensureDbConnected()
	try {
		// run validation
		const validation = validationSchema.safeParse({
			limit: req.query.limit ? parseInt(req.query.limit as string) : undefined,
			page: req.query.page ? parseInt(req.query.page as string) : undefined,
			locFilter: req.query.locFilter ? (req.query.locFilter as string) : undefined,
		})
		if (!validation.success) {
			return sendResponse(res, null, "Invalid query parameters", false, ResCode.BAD_REQUEST)
		}

		const { limit = 10, page = 1, locFilter = "" } = validation.data

		// calculate the skip value
		const skip = (page - 1) * limit

		let query: any = { isDeleted: false, location: { $regex: escapeRegExp(locFilter), $options: "i" } };

		//    get all the events from the database
		const foundEvents = await Events.find(query)
			.sort({ createdAt: -1 })
			.skip(skip)
			.limit(limit)
			.lean()

		// View counts for the dashboard cards — admins only. The route itself stays open to
		// everyone exactly as before; the session is read for this and nothing else.
		const session = await getServerSession(req, res, authOptions)
		const role = (session?.user as any)?.role
		const isAdmin = role === "admin" || role === "super admin"
		// A hidden suggested bid goes only to the hosts/admins of that event.
		const viewerId = (session?.user as any)?._id?.toString()
		const safeEvents = foundEvents.map((e: any) => (canManageEvent(e, viewerId, role) ? e : withGuestSafeTickets(e)))
		const events = isAdmin ? await attachEventViewCounts(safeEvents as any[]) : safeEvents

		// gt total documents
		const totalEvents = await Events.countDocuments(query)

		// calculate the total pages
		const totalPages = Math.ceil(totalEvents / limit)

		// calculate next page
		const nextPage = page < totalPages ? page + 1 : null
		// calculate previous page
		const prevPage = page > 1 ? page - 1 : null

		// format the pagination object
		const pagination = {
			total: totalEvents,
			totalPages,
			nextPage,
			prevPage,
			perPage: limit,
			currentPage: page,
		}

		return sendResponse(res, { events, ...pagination }, "Events retrieved successfully!", true, ResCode.OK)
	} catch (error: any) {
		console.log("Error:", error.message)
		return sendResponse(res, null, error.message, false, ResCode.INTERNAL_SERVER_ERROR)
	}
}
