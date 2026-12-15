import { canHost } from "@/lib/event-hosts"
import { GetServerSideProps } from "next";
import ConsoleLayout from "@/components/layout/ConsoleLayout";
import BookingTableComponent from "@/components/bookings/BookingEventsDetailsTable";
import BookingFilters from "@/components/misc/bookingFilter";
import { Bookings } from "@/models/events/bookings";
import { Events } from "@/models/events";
import { CheckIn } from "@/models/checkIn";
import { ensureDbConnected } from "@/configs/database";
import { escapeRegExp, stripHtml } from "@/utils/text";
import { Pages } from "@/types";
import { Booking } from ".";
import { authorizedOnly } from "@/lib/authSession"
import { getServerSession } from "next-auth"
import { authOptions } from "@/pages/api/auth/[...nextauth]"
import { Text, Flex, Button, Tabs, TabList, Tab, TabPanels, TabPanel } from "@chakra-ui/react";
import { useRouter } from "next/router"
import { Types } from "mongoose";
import { useState } from "react";
import axios from "axios";
import { useQuery } from "@tanstack/react-query";
import { EventWaitingList } from "@/components/events/EventWaitingList";
import { ApprovalRequests } from "@/components/console/ApprovalRequests";
import { showApprovalsSurface } from "@/lib/ticket-approval";
import { isPendingBooking } from "@/lib/booking-status";
import { BookingStatus } from "@/models/events/types";

type Props = {
  bookings: Booking[];
  // `requireApproval`, `tickets` and `questions` are what ApprovalRequests needs: whether the
  // tab exists at all, ticket names, and the guest's answers.
  event: { _id: string; name: string; startsOn: string | null; endsOn: string | null; requireApproval?: boolean; tickets?: any[]; questions?: any[] };
  filters: { status?: string; search?: string; date?: string; amount?: string; minTickets?: string; checkedIn?: string };
  exportable: any[];
  checkInMap: Record<string, { checkedInCount: number; isFullyCheckedIn: boolean }>;
  isAdmin: boolean;
  // Counted server-side and UNFILTERED, so the Approvals tab is right on the first paint and
  // doesn't vanish when the host narrows the table to, say, confirmed bookings only.
  pendingApprovalCount: number;
  /** False for a co-host without "Sales & revenue": amounts are left out of the list and export. */
  canSeeSales?: boolean;
};

export default function BookingsEventPage({ bookings, event, filters, exportable, checkInMap, isAdmin, pendingApprovalCount: initialPendingCount, canSeeSales = true }: Props) {
  const router = useRouter()
  const [tabIndex, setTabIndex] = useState(0)
  // Judged from the SERVER count, not the live query: it is fixed for the life of the page, so
  // approving the last request on an event whose tickets no longer require approval doesn't pull
  // the panel out from under the host mid-session.
  const showApprovals = showApprovalsSurface(event as any, initialPendingCount)

  // Same query key as ApprovalRequests, so the badge and the tab share one fetch and an
  // approve/decline there updates the count here.
  const { data: approvalBookings } = useQuery({
    queryKey: ["event-bookings", event._id],
    queryFn: async () => (await axios.post("/api/get-bookings", { eventId: event._id })).data || [],
    enabled: showApprovals,
  })
  // The server count carries the badge until the query lands, so it never flashes a 0.
  const pendingApprovalCount = approvalBookings
    ? (approvalBookings as any[]).filter((b) => isPendingBooking(b)).length
    : initialPendingCount

  // The Bookings table is server-rendered. Approving a request or a waiting-list entry
  // creates or changes a booking, so reload the props when the host comes back to it.
  const onTabChange = (index: number) => {
    if (index === 0 && tabIndex !== 0) router.replace(router.asPath, undefined, { scroll: false })
    setTabIndex(index)
  }

  const tabProps = {
    fontWeight: 500,
    // Phones: three equal-width tabs that fit the row, instead of a sideways scroll.
    fontSize: { base: "14px", md: "16px" },
    color: "#FFFFFF",
    borderTopRadius: "10px",
    px: { base: 2, md: 5 },
    flex: { base: 1, md: "initial" },
    whiteSpace: { base: "nowrap", md: "normal" },
    _selected: { bg: "#FFFFFF", color: "#0B0B0B", fontWeight: 700, borderColor: "#FFFFFF" },
  }

  return (
    <ConsoleLayout page={Pages.Bookings}>
      <Flex align="center" justify="space-between" mb={4}>
        <Button
          colorScheme="white"
          variant="outline"
          _hover={{ bg: "orange" }}
          onClick={() => router.push("/console/bookings")}
        >
          ← Back to Events
        </Button>
      </Flex>

      {/* `overflowWrap="anywhere"` and not just `break-word`: a 150-character title with no spaces
          is one unbreakable word, and only `anywhere` counts toward min-content, so without it this
          line set the page's width and gave the whole console a horizontal scrollbar on a phone.
          Same rule as the My Events rows. `stripHtml` matches every other display of the name. */}
      <Text fontSize={{ base: 16, md: 20 }} fontWeight="semibold" noOfLines={2} overflowWrap="anywhere" minW={0}>
        Event Name : {stripHtml(event.name || "")}
      </Text>
      <Text fontSize={{ base: 13, md: 17 }} fontWeight="semibold" color={{ base: "#B5B6B7", md: "inherit" }} mt={{ base: 1, md: 0 }}>
        Starts on ({event.startsOn ? new Date(event.startsOn).toLocaleDateString() : "TBD"}) - Ends on ({event.endsOn ? new Date(event.endsOn).toLocaleDateString() : "TBD"})
      </Text>

      <Tabs variant="line" index={tabIndex} onChange={onTabChange} mt={{ base: 4, md: 6 }}>
        <TabList borderBottom="2px solid #9C9C9C" overflowX="auto" overflowY="hidden">
          <Tab {...tabProps}>Bookings</Tab>
          <Tab {...tabProps}>Waiting List</Tab>
          {showApprovals && (
            <Tab {...tabProps}>
              Approvals
              {pendingApprovalCount > 0 && (
                <span className="ml-2 text-xs font-bold rounded-full px-2 py-0.5 bg-[#F79432] text-black">{pendingApprovalCount}</span>
              )}
            </Tab>
          )}
        </TabList>
        <TabPanels>
          <TabPanel px={0}>
            <BookingFilters eventId={event._id} initialFilters={filters} showAmount={canSeeSales} />

            {/* The bordered 70vh scroll box is for the TABLE. On a phone the bookings are cards
                and scroll with the page, so the box is desktop-only. */}
            <div className="mt-4 md:overflow-auto md:border md:rounded md:max-h-[70vh]">
              <BookingTableComponent
                rows={bookings}
                exportable={exportable}
                checkInMap={checkInMap}
                isAdmin={isAdmin}
                showAmounts={canSeeSales}
                // getServerSideProps already redirects anyone who is neither admin nor the
                // event's owner, so everyone who reaches this page may manage these bookings.
                canManage
                // Names for the edit dialog — a booking stores `ticketId` only. Already in
                // the props for the Approvals tab, so nothing extra is fetched.
                // `price` / `memberships` let the pending-request editor refuse, before it
              // sends anything, an added seat on a ticket that is now paid or bundled.
              eventTickets={(event.tickets || []).map((t: any) => ({
                _id: String(t._id),
                name: t.name,
                price: t.price,
                ...(Array.isArray(t.memberships) ? { memberships: t.memberships } : {}),
                ...(t.includesPremium !== undefined ? { includesPremium: t.includesPremium } : {}),
              }))}
                onDeleteSuccess={() => router.replace(router.asPath)}
                onCancelSuccess={() => router.replace(router.asPath)}
                onEditSuccess={() => router.replace(router.asPath)}
              />
            </div>
          </TabPanel>
          <TabPanel px={0}>
            <div className="md:bg-[#181818] rounded-xl p-0 md:p-3">
              <EventWaitingList eventId={event._id} eventName={event.name} />
            </div>
          </TabPanel>
          {showApprovals && (
            <TabPanel px={0}>
              <div className="md:bg-[#181818] rounded-xl p-0 md:p-3">
                <ApprovalRequests eventId={event._id} event={event} />
              </div>
            </TabPanel>
          )}
        </TabPanels>
      </Tabs>
    </ConsoleLayout>
  );
}

export const getServerSideProps: GetServerSideProps<any, any> = async (ctx) => {
  await ensureDbConnected()
  const authResult = await authorizedOnly(ctx)
  if ('redirect' in authResult) return authResult

  const serverSession = await getServerSession(ctx.req, ctx.res, authOptions)
  const userRole = (serverSession?.user as any)?.role
  const userId = (serverSession?.user as any)?._id?.toString()
  const isAdmin = userRole === "admin" || userRole === "super admin"

  const { eventId } = ctx.params as { eventId: string };
  const { status, date, search, amount, minTickets, checkedIn } = ctx.query;

  // Get the event doc
  const eventDoc = await Events.findById(eventId, {
    _id: 1,
    name: 1,
    startsOn: 1,
    endsOn: 1,
    ownerId: 1, coHostIds: 1, coHostRoles: 1,
    requireApproval: 1,
    tickets: 1,
    questions: 1,
  }).lean();

  if (!eventDoc) return { notFound: true };

  // Ownership check — non-admin can only view bookings for their own events
  if (!isAdmin && !canHost(eventDoc, (serverSession as any)?.user, ["guests", "approvals"])) {
    return { redirect: { destination: '/console/bookings', permanent: false } }
  }
  // "Sales & revenue" decides whether this host sees what each booking paid. Without it the
  // Amount column, the Min Amount filter and the export's amounts are gone. The rows keep their
  // money fields: Cancel and Edit must still say what is charged or released.
  const canSeeSales = isAdmin || canHost(eventDoc, (serverSession as any)?.user, "sales")

  const filter: any = { eventId };

  if (status && typeof status === "string") filter.status = status;

  if (date && typeof date === "string") {
    const selectedDate = new Date(date);
    const startOfDay = new Date(selectedDate);
    startOfDay.setUTCHours(0, 0, 0, 0);
    const endOfDay = new Date(selectedDate);
    endOfDay.setUTCHours(23, 59, 59, 999);
    filter.createdAt = { $gte: startOfDay, $lte: endOfDay };
  }

  if (search && typeof search === "string") {
    const searchRegex = escapeRegExp(search)
    filter.$or = [
      { customerName: { $regex: searchRegex, $options: "i" } },
      { customerEmail: { $regex: searchRegex, $options: "i" } },
    ];
  }
  if (canSeeSales && amount && !isNaN(Number(amount))) {
    filter.total = { $gte: Number(amount) };
  }

  if (minTickets && !isNaN(Number(minTickets))) {
    filter["tickets.quantity"] = { $gte: Number(minTickets) };
  }

  // Check-in filter: find booking IDs that have check-in records
  if (checkedIn === "yes" || checkedIn === "no") {
    const checkedInDocs = await CheckIn.find(
      { eventId: new Types.ObjectId(eventId), checkedInCount: { $gt: 0 } },
      { bookingId: 1 }
    ).lean();
    const checkedInIds = checkedInDocs.map((ci: any) => ci.bookingId);
    if (checkedIn === "yes") {
      filter._id = { $in: checkedInIds };
    } else {
      filter._id = { $nin: checkedInIds };
    }
  }

  // query db
  const bookings = await Bookings.find(filter, {
    bookingRef: 1,
    eventId: 1,
    tickets: 1,
    status: 1,
    customerName: 1,
    customerEmail: 1,
    customerPhone: 1,
    total: 1,
    createdAt: 1,
    cancelledAt: 1,
    cancelledBy: 1,
    // Money state for the host, minus the Stripe identifiers — those never reach a browser.
    "payment.status": 1,
    "payment.amount": 1,
    "payment.currency": 1,
    "payment.authExpiresAt": 1,
    "payment.capturedAt": 1,
    "payment.canceledAt": 1,
    // For the pending-request editor on this table. Whether the request sells a membership
    // decides if its quantity may change at all — key + status only, so no subscription or
    // price id reaches the browser — and `adjustedTickets` is the lower number a host has
    // already set on a held request.
    "payment.memberships.key": 1,
    "payment.memberships.status": 1,
    // Amounts too: on a held request the membership is charged in full and only the ticket
    // part shrinks, so the editor's "will be charged" figure needs to know how much is which.
    "payment.memberships.amount": 1,
    "payment.memberships.trialMonths": 1,
    // So the shared Edit dialog can describe a yearly first period, free months and a monthly →
    // yearly upgrade. The upgrade's DATE only — never its subscription or customer id.
    "payment.memberships.interval": 1,
    "payment.memberships.renewalAmount": 1,
    "payment.memberships.upgradeFrom.paidThrough": 1,
    "payment.premiumStatus": 1,
    "payment.premiumAmount": 1,
    adjustedTickets: 1,
    // Which marketing link brought this booking in — labelled below.
    marketingLinkId: 1,
    marketingLinkTag: 1,
  })
    .sort({ createdAt: -1 })
    .lean()
    .exec();

  // "via Instagram bio" on each row that came through a marketing link. Never throws.
  {
    const { attachMarketingLinkLabels } = await import("@/lib/marketing-link-server");
    await attachMarketingLinkLabels(eventId, bookings as any[]);
  }

  // Unfiltered, and deliberately a separate count: the list above is narrowed by whatever the
  // host has typed into the filters, so a pending request can be absent from it while still
  // waiting. `countDocuments` rather than another find — only the number is needed.
  const pendingApprovalCount = await Bookings.countDocuments({ eventId, status: BookingStatus.PENDING });

  // Build check-in map for all returned bookings
  const bookingIds = bookings.map((b: any) => b._id);
  const checkInDocs = await CheckIn.find(
    { eventId: new Types.ObjectId(eventId), bookingId: { $in: bookingIds } },
    { bookingId: 1, checkedInCount: 1, isFullyCheckedIn: 1 }
  ).lean();
  const checkInMap: Record<string, { checkedInCount: number; isFullyCheckedIn: boolean }> = {};
  checkInDocs.forEach((ci: any) => {
    checkInMap[ci.bookingId.toString()] = {
      checkedInCount: ci.checkedInCount,
      isFullyCheckedIn: ci.isFullyCheckedIn,
    };
  });

  //exportable data for excel
  const exportable = await Promise.all(
    bookings.map(async (b: any) => {
      const event = eventDoc;
      const bookedTickets = b.tickets.map((t: any) => {
        return `Ticket ${t.ticketId.toString()} x ${t.quantity}`;
      });
      // `adjustedTickets` holds ObjectIds and the export doesn't use it — left out rather than
      // serialized, since this object is a prop as well.
      const { adjustedTickets: _adjustedTickets, marketingLinkId: _marketingLinkId, ...exportFields } = b;
      // No sales access → no money in the export: the total goes, and the payment keeps its state only.
      const bookingForExport = canSeeSales
        ? exportFields
        : (() => {
          const { total: _total, payment, ...rest } = exportFields as any
          return { ...rest, payment: payment?.status ? { status: payment.status } : null }
        })();
      return {
        booking: {
          ...bookingForExport,
          _id: b._id.toString(),
          eventId: b.eventId.toString(),
          createdAt: b.createdAt ? b.createdAt.toString() : "",
          tickets: bookedTickets,
        },
        event: {
          // Explicit fields only — the doc now also carries tickets/questions, which hold
          // ObjectIds that can't be serialized as props.
          name: event.name,
          _id: event._id.toString(),
          startsOn: event.startsOn?.toISOString() ?? null,
          endsOn: event.endsOn?.toISOString() ?? null,
          ownerId: event.ownerId?.toString() ?? null,
        },
        bookedTickets,
      };
    })
  );

  // Tickets and questions hold ObjectIds and Dates; round-trip them through JSON so Next
  // accepts them as props.
  const { ownerId: _ownerId, coHostIds: _coHostIds, coHostRoles: _coHostRoles, tickets: rawTickets, questions: rawQuestions, ...eventForProps } = eventDoc as any

  return {
    props: {
      event: {
        ...eventForProps,
        _id: eventDoc._id.toString(),
        startsOn: eventDoc.startsOn?.toISOString() ?? null,
        endsOn: eventDoc.endsOn?.toISOString() ?? null,
        requireApproval: !!(eventDoc as any).requireApproval,
        tickets: JSON.parse(JSON.stringify(rawTickets || [])),
        questions: JSON.parse(JSON.stringify(rawQuestions || [])),
      },
      bookings: bookings.map((b: any) => ({
        ...b,
        _id: b._id.toString(),
        eventId: b.eventId.toString(),
        createdAt: b.createdAt ? b.createdAt.toString() : "",
        cancelledAt: b.cancelledAt ? b.cancelledAt.toISOString() : null,
        // Dates inside the payment sub-doc have to be serialized too or Next refuses the props.
        payment: b.payment
          ? {
            ...b.payment,
            authExpiresAt: b.payment.authExpiresAt ? b.payment.authExpiresAt.toISOString() : null,
            capturedAt: b.payment.capturedAt ? b.payment.capturedAt.toISOString() : null,
            canceledAt: b.payment.canceledAt ? b.payment.canceledAt.toISOString() : null,
          }
          : null,
        tickets: b.tickets.map((t: any) => ({
          ticketId: t.ticketId.toString(),
          quantity: t.quantity,
        })),
        // ObjectIds again — and `null` rather than absent, since `undefined` is not a valid prop.
        adjustedTickets: Array.isArray(b.adjustedTickets) && b.adjustedTickets.length > 0
          ? b.adjustedTickets.map((t: any) => ({ ticketId: String(t.ticketId), quantity: t.quantity }))
          : null,
        // ObjectId → string; `null` for a direct booking (`undefined` is not a valid prop).
        marketingLinkId: b.marketingLinkId ? String(b.marketingLinkId) : null,
        marketingLinkTag: b.marketingLinkTag || null,
        marketingLinkLabel: b.marketingLinkLabel || null,
        marketingLinkPlatform: b.marketingLinkPlatform || null,
      })),
      exportable,
      checkInMap,
      filters: {
        status: (status as string) || "",
        date: (date as string) || "",
        search: (search as string) || "",
        amount: canSeeSales ? (amount as string) || "" : "",
        minTickets: (minTickets as string) || "",
        checkedIn: (checkedIn as string) || "",
      },
      isAdmin,
      pendingApprovalCount,
      canSeeSales,
    },
  };
};
