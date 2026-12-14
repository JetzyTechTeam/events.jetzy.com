import { canHost } from "@/lib/event-hosts"
import { sendResponse } from "@Jetzy/lib/helpers"
import { ResCode } from "@Jetzy/lib/responseCodes"
import type { NextApiRequest, NextApiResponse } from "next"
import { Events } from "@/models/events"
import { ReferralCodes } from "@/models/events/referral-codes"
import { ensureDbConnected } from "@/configs/database"
import { getServerSession } from "next-auth"
import { authOptions } from "@/pages/api/auth/[...nextauth]"
import { Types } from "mongoose"
import zod from "zod"
import { zodIssuesToMessage } from "@/lib/zod-error"
import { resolveReferralTicketIds } from "@/lib/referral-ticket-scope"

// Validation schema for creating referral code
const createReferralCodeSchema = zod.object({
	code: zod.string().min(3, "Code must be at least 3 characters").max(50, "Code must be 50 characters or fewer").regex(/^\S+$/, "Code cannot contain spaces"),
	discountPercentage: zod.number().min(0, "Discount percentage cannot be negative").max(100, "Discount percentage cannot exceed 100"),
	// Free months of Jetzy Premium on a ticket that already sells it. Whole months only —
	// Stripe's trial is a date, and half a month has no meaning on a receipt.
	freeMembershipMonths: zod.number().int("Free months must be a whole number").min(0, "Free months cannot be negative").max(12, "Free months cannot exceed 12").optional(),
	maxUses: zod.number().positive("Maximum uses must be greater than 0").optional().nullable(),
	// The tickets this code works on. Omitted or empty = every ticket.
	ticketIds: zod.array(zod.string()).max(200).optional(),
})

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
	try {
		// `getServerSession` is JWT-only and never touches Mongo, so nothing below it warms the
		// connection. Connect first or the `Events.findOne` a few lines down races a cold start.
		await ensureDbConnected()

		const session = await getServerSession(req, res, authOptions)

		// Verify admin authentication
		if (!session) {
			return sendResponse(res, null, "You need to be logged in to manage referral codes.", false, ResCode.UNAUTHORIZED)
		}

		const userRole = (session.user as any)?.role
		const userId = (session.user as any)?._id?.toString()
		const isAdmin = userRole === "admin" || userRole === "super admin"

		const { eventId } = req.query

		if (!eventId || typeof eventId !== "string") {
			return sendResponse(res, null, "Event ID is required", false, ResCode.BAD_REQUEST)
		}

		// Verify event exists
		const event = await Events.findOne({ _id: new Types.ObjectId(eventId), isDeleted: false }).select("+coHostRoles")
		if (!event) {
			return sendResponse(res, null, "Event not found", false, ResCode.NOT_FOUND)
		}

		// Allow admin or event owner only
		if (!isAdmin && !canHost(event, (session as any)?.user, "promotion")) {
			return sendResponse(res, null, "Access denied. Only the event owner can manage referral codes.", false, ResCode.FORBIDDEN)
		}

		// Handle POST - Create referral code
		if (req.method === "POST") {
			const body = req.body

			// Validate request body
			const validation = createReferralCodeSchema.safeParse(body)
			if (!validation.success) {
				return sendResponse(res, validation.error.errors, zodIssuesToMessage(validation.error.errors), false, ResCode.BAD_REQUEST)
			}

			const { code, discountPercentage, maxUses } = validation.data
			// Free months are an ADMIN-ONLY term — they give a membership away. A host's value is
			// ignored rather than refused, so a stale tab or an older client still creates its code.
			const freeMembershipMonths = isAdmin ? validation.data.freeMembershipMonths : 0

			const scope = resolveReferralTicketIds(event, validation.data.ticketIds)
			if (!scope.ok) {
				return sendResponse(res, null, scope.message, false, ResCode.BAD_REQUEST)
			}
			// `undefined` = all tickets, stored as an absent field (not `[]`).
			const ticketIdsUpdate = scope.ticketIds ? { ticketIds: scope.ticketIds } : {}

			// ONE lookup, in whatever state the row is in.
			//
			// Two separate traps live here, and both produced the same useless "Referral code
			// already exists" against an empty table:
			//
			//   - `code` is unique ACROSS EVENTS, so a live code on someone else's event blocks
			//     this one while being invisible from here. The host needs to be told that, not
			//     left staring at a table with nothing in it.
			//   - rows written by the mobile app or the admin portal against this shared
			//     collection can carry no `isDeleted` field at all, so a query for
			//     `isDeleted: false` missed them and so did the revive below — the insert then
			//     hit the unique index and reported a duplicate the host could not see.
			//
			// So: fetch the row by code alone, and decide from what comes back. Anything not
			// explicitly deleted counts as live.
			const upperCode = code.toUpperCase()
			// Scoped to THIS event. The same string may run as a campaign across several events,
			// each with its own terms, counter and limit — only a duplicate within one event is a
			// conflict.
			const existingCode = await ReferralCodes.findOne({ code: upperCode, eventId: new Types.ObjectId(eventId) })

			if (existingCode && existingCode.isDeleted !== true) {
				return sendResponse(res, null, "That code already exists on this event.", false, ResCode.BAD_REQUEST)
			}

			// A code the host DELETED still owns the string.
			//
			// Delete is a soft delete and the unique index has no partial filter, so recreating a
			// code you just removed failed while nothing on the page showed it existing. Revive
			// the row rather than inserting beside it — the index makes that the only way to hand
			// the string back.
			//
			// `usageCount` restarts at 0: this is a new offer with its own `maxUses`, and carrying
			// the old count would exhaust it immediately. Past redemptions are unaffected — the
			// stats endpoint counts them from bookings, which store the code string.
			if (existingCode) {
				existingCode.set({
					discountPercentage,
					freeMembershipMonths: freeMembershipMonths || 0,
					maxUses: maxUses || null,
					isActive: true,
					isDeleted: false,
					usageCount: 0,
					createdBy: (session.user as any)?._id || undefined,
					// A revived code is a new offer — it must not inherit the old code's ticket scope.
					ticketIds: scope.ticketIds,
				})
				await existingCode.save()
				console.log("[referral-codes/index] Revived a deleted code:", { code: upperCode, eventId })
				return sendResponse(res, existingCode, "Referral code created successfully", true, ResCode.OK)
			}

			// Create referral code
			const referralCode = await ReferralCodes.create({
				eventId: new Types.ObjectId(eventId),
				code: code.toUpperCase(),
				discountPercentage,
				freeMembershipMonths: freeMembershipMonths || 0,
				maxUses: maxUses || null,
				isActive: true,
				usageCount: 0,
				createdBy: (session.user as any)?._id || undefined,
				...ticketIdsUpdate,
			})

			return sendResponse(res, referralCode, "Referral code created successfully", true, ResCode.OK)
		}

		// Handle GET - List referral codes for event
		if (req.method === "GET") {
			const referralCodes = await ReferralCodes.find({
				eventId: new Types.ObjectId(eventId),
				isDeleted: false,
			}).sort({ createdAt: -1 })

			return sendResponse(res, referralCodes, "Referral codes retrieved successfully", true, ResCode.OK)
		}

		return sendResponse(res, null, "Method not allowed", false, ResCode.BAD_REQUEST)
	} catch (error: any) {
		console.error("[referral-codes/index] Error:", error)
		
		// Duplicate key. Either a race, or the per-event index hasn't been built in this
		// environment yet — `scripts/migrate-referral-code-index.ts` has to run once per database.
		if (error.code === 11000) {
			console.error("[referral-codes/index] Duplicate key — has migrate-referral-code-index.ts run on this database?", error?.keyValue)
			return sendResponse(res, null, "That code is already in use. Try another.", false, ResCode.BAD_REQUEST)
		}

		return sendResponse(res, null, error.message || "An error occurred", false, ResCode.INTERNAL_SERVER_ERROR)
	}
}
