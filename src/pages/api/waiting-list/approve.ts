import { canHost } from "@/lib/event-hosts"
import { NextApiRequest, NextApiResponse } from "next"
import { syncBookingToEventChat } from "@/lib/event-chat-members"
import { WaitingList } from "@/models/waitingList"
import { Bookings } from "@/models/events/bookings"
import { Events } from "@/models/events"
import { ensureDbConnected } from "@/configs/database"
import { sendResponse } from "@/lib/helpers"
import { ResCode } from "@/lib/responseCodes"
import { sendTicketConfirmation } from "@/lib/send-grid"
import { notifyTicketSold } from "@/lib/booking-notify"
import { buildTicketPricing } from "@/lib/ticket-pricing"
import { BookingStatus } from "@/models/events/types"
import mongoose from "mongoose"
import { getServerSession } from "next-auth"
import { authOptions } from "../auth/[...nextauth]"

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
	if (req.method !== "POST") {
		return sendResponse(res, null, "Method not allowed", false, ResCode.BAD_REQUEST)
	}

	await ensureDbConnected()

	const session = await getServerSession(req, res, authOptions)
	const userRole = (session?.user as any)?.role
	const userId = (session?.user as any)?._id?.toString()
	if (!userId) return sendResponse(res, null, "Not authenticated", false, ResCode.UNAUTHORIZED)
	const isAdmin = userRole === "admin" || userRole === "super admin"

	try {
		const { waitingListId, eventName } = req.body

		if (!waitingListId) {
			return sendResponse(res, null, "Waiting list ID is required", false, ResCode.BAD_REQUEST)
		}

		// Find the waiting list entry
		const waitingListEntry = await WaitingList.findById(waitingListId)

		if (!waitingListEntry) {
			return sendResponse(res, null, "Waiting list entry not found", false, ResCode.NOT_FOUND)
		}

		// Get the event details
		const event = await Events.findById(waitingListEntry.eventId).select("+coHostRoles")
		if (!event) {
			return sendResponse(res, null, "Event not found", false, ResCode.NOT_FOUND)
		}

		// Ownership: admin OR owner of the event
		if (!isAdmin && !canHost(event, (session as any)?.user, "guests")) {
			return sendResponse(res, null, "Not authorized", false, ResCode.FORBIDDEN)
		}

		// Check capacity before approving — per ticket, plus the legacy event-wide ceiling.
		//
		// Counted from the bookings rather than read off `EventTracker`. Note the old
		// `if (!eventTracker) return 404` is gone with it: a missing tracker meant nobody could
		// ever be let off the waiting list of an event this portal didn't create.
		{
			const { verifyAvailability } = await import("@/lib/ticket-availability")
			const verdict = await verifyAvailability(
				event,
				waitingListEntry.tickets.map((ticket: any) => ({ id: String(ticket.ticketId), quantity: ticket.quantity })),
			)
			if (!verdict.ok) {
				return sendResponse(res, null, `Cannot approve: ${verdict.reason}`, false, ResCode.BAD_REQUEST)
			}
		}

		// Generate booking reference
		const bookingRef = `JZ-${Math.random().toString(36).substring(2, 15)}`

		// Calculate totals
		const subTotal = waitingListEntry.tickets.reduce((sum, ticket) => sum + (ticket.price * ticket.quantity), 0)
		const tax = 0 // No tax for now
		const total = subTotal + tax

		// Create the booking
		const booking = await Bookings.create({
			bookingRef,
			eventId: waitingListEntry.eventId,
			tickets: waitingListEntry.tickets.map(ticket => ({
				ticketId: new mongoose.Types.ObjectId(ticket.ticketId),
				quantity: ticket.quantity
			})),
			status: BookingStatus.CONFIRMED,
			customerName: `${waitingListEntry.firstName} ${waitingListEntry.lastName}`,
			customerEmail: waitingListEntry.email,
			customerPhone: waitingListEntry.phone,
			subTotal,
			tax,
			total
		})

		// Keep the mirror in step for the mobile app / admin portal, which still read it. The
		// shared method no-ops when the tracker is missing, which the inline `+=` here could not.
		await booking.updateEventTracker()
		// Into the event's chat (JetzyChat), with the host as admin. Best-effort (`event-chat-members.ts`).
		await syncBookingToEventChat(booking as any)

		// Update waiting list status to approved
		await WaitingList.findByIdAndUpdate(waitingListId, { status: 'approved' })

		// Send booking confirmation email
		try {
			console.log("Sending booking confirmation email to:", waitingListEntry.email)
			await sendTicketConfirmation({
				event,
				firstName: waitingListEntry.firstName,
				lastName: waitingListEntry.lastName,
				email: waitingListEntry.email,
				phone: waitingListEntry.phone,
				tickets: waitingListEntry.tickets.map(ticket => ({
					name: ticket.name,
					price: ticket.price,
					quantity: ticket.quantity,
					desc: ''
				})),
				orderNumber: bookingRef,
				// No discounts on a waiting-list conversion, but the buyer still gets a total.
				pricing: buildTicketPricing({ subtotal: subTotal, total }),
			})
			console.log("Booking confirmation email sent successfully")
		} catch (emailError) {
			console.error("Failed to send booking confirmation email:", emailError)
			// Don't fail the request if email fails
		}

		// A waiting-list conversion is a sale, and the host heard nothing about it before.
		await notifyTicketSold({
			event: event as any,
			firstName: waitingListEntry.firstName,
			lastName: waitingListEntry.lastName,
			email: waitingListEntry.email,
			tickets: waitingListEntry.tickets.map((ticket: any) => ({
				name: ticket.name,
				price: ticket.price,
				quantity: ticket.quantity,
			})),
			orderNumber: bookingRef,
			totalAmount: total,
		})

		return sendResponse(res, {
			success: true,
			booking: booking,
			bookingRef: bookingRef
		}, "User approved, booking created and confirmation email sent", true, ResCode.OK)
	} catch (error: any) {
		console.error("Error approving waiting list user:", error)
		return sendResponse(res, null, "Failed to approve user", false, ResCode.INTERNAL_SERVER_ERROR)
	}
}
