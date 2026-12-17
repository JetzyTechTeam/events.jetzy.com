// Next.js API route support: https://nextjs.org/docs/api-routes/introduction
import { sendResponse } from "@Jetzy/lib/helpers"
import { ResCode } from "@Jetzy/lib/responseCodes"
import type { NextApiRequest, NextApiResponse } from "next"
import { Events } from "@/models/events"
import { ensureDbConnected } from "@/configs/database"
import { getServerSession } from "next-auth"
import { authOptions } from "../auth/[...nextauth]"
import { getEventStatus, sortEvents } from "@/utils/eventSort"
import { escapeRegExp } from "@/utils/text"
import { attachEventViewCounts } from "@/lib/event-view-counts"
import { canManageEvent } from "@/lib/event-hosts"
import { withGuestSafeTickets } from "@/lib/ticket-bid"

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
	if (req.method !== "GET") return sendResponse(res, null, "Method not allowed", false, ResCode.METHOD_NOT_ALLOWED)
	try {
		await ensureDbConnected()

		const session = await getServerSession(req, res, authOptions)
		const role = (session?.user as any)?.role
		const name = (session?.user as any)?.name || (session?.user as any)?.fullName
		const isAdmin =
			role === "admin" ||
			role === "super admin" ||
			name?.toLowerCase() === "super admin"

		const search = (req.query.search as string)?.trim() || ""
		const filter: any = { isDeleted: false, status: { $ne: 'draft' } }
		if (!isAdmin) {
			filter.privacy = { $ne: 'private' }
			// Hide public events still awaiting admin approval. $ne (not $eq 'approved')
			// also matches legacy documents that predate this field entirely.
			filter.adminApprovalStatus = { $ne: 'pending' }
		} else {
			// Admin-only chips on the public list. Ignored for everyone else, whose privacy
			// clause is already fixed above — so the param can never widen what a visitor sees.
			//
			// Public is matched BY EXCLUSION: events created before `privacy` existed carry no
			// value at all, and `$eq: 'public'` would hide every one of them. Same rule as the
			// My Events chips in console/events/index.tsx.
			const requestedPrivacy = (req.query.privacy as string)?.trim()
			if (requestedPrivacy === "private") filter.privacy = "private"
			else if (requestedPrivacy === "public") filter.privacy = { $ne: "private" }
		}
		// Premium chips — read for EVERYONE, unlike `privacy` above: the flag is a curation tag,
		// so narrowing by it can only ever shrink what this caller was already allowed to see.
		// A stored field, so it belongs in the Mongo query rather than the in-memory status pass
		// further down. Only "premium only" is offered, so legacy documents without the field
		// need no matching-by-exclusion.
		if ((req.query.premium as string)?.trim() === "premium") filter.premiumEvent = true
		if (search) {
			const searchRegex = escapeRegExp(search)
			const orClauses: any[] = [
				{ name: { $regex: searchRegex, $options: "i" } },
				{ location: { $regex: searchRegex, $options: "i" } },
				{ "host.name": { $regex: searchRegex, $options: "i" } },
				{ benefits: { $regex: searchRegex, $options: "i" } },
			]

			// Try to resolve interest IDs from the Jetzy API by name (best-effort, no auth)
			try {
				const externalBase = process.env.NEXT_PUBLIC_EXTERNAL_API_BASE_URL || "https://test.jetzy.com"
				const interestRes = await fetch(
					`${externalBase}/api/v1/interests/bulk-categories?perPage=10000&page=1&search=`,
					{ headers: { "Content-Type": "application/json", Accept: "application/json" } }
				)
				if (interestRes.ok) {
					const interestData = await interestRes.json()
					const categories: any[] = interestData?.data?.data ?? []
					const matchingIds: string[] = []
					const lc = search.toLowerCase()
					for (const cat of categories) {
						if (cat.name?.toLowerCase().includes(lc)) {
							matchingIds.push(cat._id)
							;(cat.subCategories ?? []).forEach((s: any) => matchingIds.push(s.id))
						}
						for (const sub of cat.subCategories ?? []) {
							if (sub.name?.toLowerCase().includes(lc)) matchingIds.push(sub.id)
						}
					}
					if (matchingIds.length > 0) orClauses.push({ interests: { $in: matchingIds } })
				}
			} catch (_) {
				// external API unavailable — interest name search skipped
			}

			filter.$or = orClauses
		}

		const events = await Events.find(filter).lean()

		// Canonical order: live -> future -> tbd -> past (see src/utils/eventSort.ts)
		const sortedEvents = sortEvents(events)

		// Status filter for the public chips (All / Live / Upcoming / Ended / TBD).
		//
		// Applied HERE, before `total` and the slice, rather than on the client. Status is
		// derived from the start date and the event's timezone, not stored, so it can't be a
		// Mongo query — but this endpoint already sorts and paginates in memory, so filtering
		// the sorted array costs nothing and keeps `total` and `totalPages` describing the
		// filtered set. Filtering on the client instead would narrow the visible page while the
		// count and the pager went on describing every event.
		const requestedStatus = (req.query.status as string)?.trim()
		const statusFiltered = ["live", "future", "past", "tbd"].includes(requestedStatus)
			? sortedEvents.filter((event: any) => getEventStatus(event) === requestedStatus)
			: sortedEvents

		const LIMIT = 20
		const page = Math.max(1, parseInt(req.query.page as string) || 1)
		const total = statusFiltered.length
		const totalPages = Math.ceil(total / LIMIT)
		const skip = (page - 1) * LIMIT
		const paginated = statusFiltered.slice(skip, skip + LIMIT)

		// View counts for the cards — admins only, and only for the page being returned. The
		// field's presence is the gate: everyone else gets the same payload as before.
		// A hidden suggested bid goes only to the hosts/admins of that event.
		const viewerId = (session?.user as any)?._id?.toString()
		const safePage = paginated.map((e: any) => (canManageEvent(e, viewerId, role) ? e : withGuestSafeTickets(e)))
		const data = isAdmin ? await attachEventViewCounts(safePage as any[]) : safePage

		return res.status(200).json({
			data,
			pagination: { total, page, showing: paginated.length, limit: LIMIT, totalPages },
			message: "Events retrieved successfully!",
			status: true,
		})
	} catch (error: any) {
		console.log("Error:", error.message)
		return sendResponse(res, null, error.message, false, ResCode.INTERNAL_SERVER_ERROR)
	}
}
