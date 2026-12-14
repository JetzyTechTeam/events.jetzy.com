import { isEventHost } from "@/lib/event-hosts"
import EventTicketTable, { TicketsRowData } from "@/components/events/EventTicketTable"
import ConsoleLayout from "@/components/layout/ConsoleLayout"
import { authorizedOnly } from "@/lib/authSession"
import { Events } from "@/models/events"
import { ensureDbConnected } from "@/configs/database"
import { IEventTicket } from "@/models/events/types"
import { Pages } from "@/types"
import { Types } from "mongoose"
import { GetServerSideProps } from "next"
import React from "react"

type Props = {
	tickets: string | null
	eventName: string
	eventId: string
}
export default function EventTicketsPage({ tickets, eventName, eventId }: Props) {
	if (!tickets) {
		return (
			<ConsoleLayout page={Pages.Events}>
				<div>Event not found</div>
			</ConsoleLayout>
		)
	}

	const params = JSON.parse(tickets) as IEventTicket[]

	const data: TicketsRowData[] = params.map((ticket) => ({
		id: ticket._id.toString(),
		title: ticket.name,
		price: ticket.price,
		date: ticket.createdAt,
		desc: ticket.desc,
	}))

	return (
		<ConsoleLayout page={Pages.Events}>
			<EventTicketTable rows={data} eventName={eventName} eventId={eventId} />
		</ConsoleLayout>
	)
}

type Params = {
	eventId: string
}
export const getServerSideProps: GetServerSideProps<any, Params> = async (context) => {
	await ensureDbConnected()
	// check if user is authorized
	const authResult = await authorizedOnly(context)
	if ('redirect' in authResult) return authResult

	const { eventId } = context.params as Params

	// using event id, fetch event tickets from the database

	const event = await Events.findOne({ _id: new Types.ObjectId(eventId), isDeleted: false }, "tickets name ownerId coHostIds")
	if (!event) {
		return {
			props: {
				tickets: null,
				eventName: "",
				eventId: eventId,
			},
		}
	}

	// Admin OR the event's owner, matching the manage page and the ticket APIs this page calls.
	// Without it any logged-in user could open /console/events/<any-id>/tickets and read another
	// host's ticket names and prices — and the props are the leak, so this withholds the data
	// rather than hiding the table.
	const session = (authResult as any)?.props?.session
	const role = (session?.user as any)?.role
	const uid = (session?.user as any)?._id?.toString()
	const isAdmin = role === "admin" || role === "super admin"
	if (!isAdmin && !isEventHost(event, uid)) {
		return {
			props: {
				tickets: null,
				eventName: "",
				eventId: eventId,
			},
		}
	}

	return {
		props: {
			tickets: JSON.stringify(event.tickets),
			eventName: event.name,
			eventId: eventId,
		},
	}
}
