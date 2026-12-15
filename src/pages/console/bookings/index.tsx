import { hostedWithPermissionFilter } from "@/lib/event-hosts"
import ConsoleLayout from "@/components/layout/ConsoleLayout"
import { authorizedOnly } from "@/lib/authSession"
import { Events } from "@/models/events"
import { Bookings } from "@/models/events/bookings"
import { ensureDbConnected } from "@/configs/database"
import { escapeRegExp } from "@/utils/text"
import { IBookings, IEvent } from "@/models/events/types"
import { Pages } from "@/types"
import { GetServerSideProps } from "next"
import { getServerSession } from "next-auth"
import { authOptions } from "@/pages/api/auth/[...nextauth]"
import React, { useState } from "react"
import { useRouter } from "next/router"
import { Input, Flex, Button } from "@chakra-ui/react"
import BookingTableEvents from "@/components/bookings/BookingEventsTable"


type Props = {
	events: IEvent[] | null
	pagination: {
		total: number
		page: number
		showing: number
		limit: number
		totalPages: number
	}
	search: string
}
export type Booking = {
	_id: string;
	bookingRef: string;
	eventId: string;
	tickets: { ticketId: string; quantity: number }[];
	status: string;
	customerName: string;
	customerEmail: string;
	customerPhone: string;
	total: number;
	createdAt: string;
	cancelledAt?: string | null;
	cancelledBy?: "guest" | "host" | "admin" | null;
	/** Stripe money state, minus the identifiers. Absent on free bookings. */
	payment?: {
		status?: string;
		amount?: number;
		currency?: string;
		authExpiresAt?: string | null;
		capturedAt?: string | null;
		canceledAt?: string | null;
		/**
		 * Key, status and amounts only — enough to know the request sells a membership and how
		 * much of the hold it accounts for. No subscription or price id.
		 */
		memberships?: Array<{ key: string; status?: string; amount?: number; trialMonths?: number }>;
		premiumStatus?: string;
		premiumAmount?: number;
	} | null;
	/**
	 * The lower quantity a host intends to approve on a held request. Read through
	 * `plannedTickets()`, never directly.
	 */
	adjustedTickets?: { ticketId: string; quantity: number }[] | null;
};

export type Exportable = {
	booking: IBookings
	event: IEvent
	bookedTickets: string[]
}

export default function BookingsPage({ events, pagination, search }: Props) {
	const router = useRouter()
	const [searchInput, setSearchInput] = useState(search || "")

	React.useEffect(() => {
		setSearchInput(search || "")
	}, [search])

	const runSearch = () => {
		const q = searchInput.trim()
		router.push({ pathname: "/console/bookings", query: { ...(q ? { search: q } : {}), page: 1 } })
	}

	const clearSearch = () => {
		setSearchInput("")
		router.push({ pathname: "/console/bookings", query: { page: 1 } })
	}

	return (
		<ConsoleLayout page={Pages.Bookings}>
			{/* Phones: the search box takes the row, the buttons share the next one. */}
			<Flex
				gap={2}
				mb={4}
				px={2}
				sx={{ "@media screen and (max-width: 47.99em)": { flexWrap: "wrap", paddingLeft: 0, paddingRight: 0, "& > input": { flexBasis: "100%", maxWidth: "none", height: "44px", fontSize: "16px" }, "& > button": { flex: "1 1 0", height: "44px" } } }}
			>
				<Input
					placeholder="Search events by name or location..."
					value={searchInput}
					onChange={(e) => setSearchInput(e.target.value)}
					onKeyDown={(e) => e.key === "Enter" && runSearch()}
					bg="#1E1E1E"
					borderColor="#444444"
					color="white"
					_placeholder={{ color: "gray.400" }}
					maxW="450px"
				/>
				<Button bg="#F79432" color="black" _hover={{ bg: "#E68422" }} onClick={runSearch} px={6}>
					Search
				</Button>
				{search && (
					<Button variant="outline" colorScheme="orange" onClick={clearSearch}>
						Clear
					</Button>
				)}
			</Flex>

			{!events || events.length === 0 ? (
				<div>No events found.</div>
			) : (
				<BookingTableEvents events={events} pagination={pagination} search={search} />
			)}
		</ConsoleLayout>
	)
}
export const getServerSideProps: GetServerSideProps<any, any> = async (context) => {
	await ensureDbConnected()
	//check if user is authorized
	const authResult = await authorizedOnly(context)
	if ('redirect' in authResult) return authResult

	const serverSession = await getServerSession(context.req, context.res, authOptions)
	const userRole = (serverSession?.user as any)?.role
	const userId = (serverSession?.user as any)?._id
	const isAdmin = userRole === "admin" || userRole === "super admin"
	// Same rule as the event's bookings page (`canHost` guests OR approvals): an event listed here
	// that the page then refused looked like a broken button — a Marketer co-host hit exactly that.
	const ownerFilter = isAdmin ? {} : hostedWithPermissionFilter(serverSession?.user as any, ["guests", "approvals"])

	//pagination
	const limit = 10
	const page = context.query.page ? parseInt(context.query.page as string) : 1
	const skip = (page - 1) * limit

	// Optional search by event name or location (case-insensitive)
	const search = (context.query.search as string)?.trim() || ""
	const searchRegex = escapeRegExp(search)
	const searchFilter = search
		? { $or: [{ name: { $regex: searchRegex, $options: "i" } }, { location: { $regex: searchRegex, $options: "i" } }] }
		: {}
	const baseFilter = { isDeleted: false, ...ownerFilter, ...searchFilter }

	//fetch fields
	const events = await Events.find(
		baseFilter,
		{ _id: 1, name: 1, startsOn: 1, endsOn: 1 }
	)
		.sort({ startsOn: -1 })
		.skip(skip)
		.limit(limit)
		.lean(); // plain JS objects

	if (!events || events.length === 0) {
		return {
			props: {
				events: [],
				pagination: { total: 0, page, showing: 0, limit, totalPages: 0 },
				search,
			},
		};
	}


	//booking counts for the events on this page
	const bookingCounts = await Bookings.aggregate([
		{ $match: { eventId: { $in: events.map((e) => e._id) } } },
		{ $group: { _id: "$eventId", count: { $sum: 1 } } },
	])
	const bookingCountMap: Record<string, number> = {}
	bookingCounts.forEach((row: any) => {
		bookingCountMap[row._id.toString()] = row.count
	})

	//serialize _id and Dates
	const serializedEvents = events.map((e) => ({
		...e,
		_id: e._id.toString(),
		startsOn: e.startsOn?.toISOString() ?? null,
		endsOn: e.endsOn?.toISOString() ?? null,
		bookingsCount: bookingCountMap[e._id.toString()] ?? 0,
	}));


	const total = await Events.countDocuments(baseFilter)


	//calculate page total and current page
	const totalPages = Math.ceil(total / limit)

	//pagination object
	const pagination = {
		total,
		page,
		showing: events.length,
		limit,
		totalPages,
	}

	return {
		props: {
			//bookings: JSON.stringify(data),
			events: serializedEvents,
			pagination,
			search,
			//exportable: JSON.stringify(exportable),
		},
	}
}
