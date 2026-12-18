import { isEventHost, isEventOwner, type HostPermission } from "@/lib/event-hosts"
import type { PublicEventHost } from "@/lib/event-hosts-server"
import React, { useEffect, useMemo, useRef, useState } from "react"
import dynamic from "next/dynamic"
import DiscussionBoard from "@/components/events/DiscussionBoard"
import EventAlbums from "@/components/events/EventAlbums"
import JetzyChatIntegration from "@/components/events/JetzyChatIntegration"
import { ROUTES, homeRouteForRole } from "@/configs/routes"
import EventDescription from "@/components/events/EventDescription"
import { goBackOrTo } from "@/lib/navigation"
import { applyMediaOrder, eventMedia, type EventMedia } from "@/lib/event-media"
import { allowedMediaCount } from "@/lib/event-media-limit"
import { EVENT_TITLE_LIMIT_HINT, EVENT_TITLE_RAW_LIMIT, clampEventTitle, eventTitleCounter, isEventTitleOverLimit } from "@/lib/event-title"
import { uploadFile } from "@/services/upload.service"
import BenefitsField from "@/components/events/BenefitsField"
import { pollAllowsGuestOptions } from "@/lib/date-poll"
import { DATE_POLL_OPTION_LABEL_LIMIT, DATE_POLL_QUESTION_LIMIT, EVENT_ENTRANCE_LIMIT, EVENT_ENTRANCE_WORD_LIMIT, EVENT_FIELD_MESSAGES, EVENT_LOCATION_WORD_LIMIT, benefitChips, eventDescCounter, isEventDescOverLimit, withinWordLimit, wordCounter } from "@/lib/event-field-limits"
import PremiumEventBadge from "@/components/events/PremiumEventBadge"
import type { PlaceSelection } from "@/lib/google-place"
import type { TicketData } from "@/components/events/TicketCard"
import { ticketMemberships, ticketMembershipFreeMonths } from "@/lib/premium-bundle"
import { SortableTicketList, SortableTicketItem } from "@/components/events/SortableTicketList"

/**
 * The very same controls the manage form uses, so the two screens cannot drift apart — but
 * loaded on demand.
 *
 * This is a PUBLIC page and these are host-only controls. Importing them statically pulled
 * Quill, the Google Places widget and `moment-timezone` (which enumerates every zone at module
 * scope) into the event page's module graph, which was enough to run the Next build worker out
 * of heap during "Collecting page data" — and would have shipped all of it to every guest.
 * `ssr: false` because none of them render anything meaningful on the server.
 */
const RichTextEditor = dynamic(() => import("@/components/misc/RichTextEditor"), { ssr: false })
const MediaUploadSection = dynamic(() => import("@/components/media-upload-section"), { ssr: false })
const EventLocationField = dynamic(() => import("@/components/events/fields/EventLocationField"), { ssr: false })
const DatePicker = dynamic(() => import("@/components/form/DatePicker"), { ssr: false })
// The discussion's sign-in pop-up. Lazy: it pulls in Firebase (Google / Apple), which most visitors never need.
const LoginModal = dynamic(() => import("@/components/misc/LoginModal"), { ssr: false })
const TimePicker = dynamic(() => import("@/components/form/TimePicker"), { ssr: false })
const TimezoneSelect = dynamic(() => import("@/components/timezone-select"), { ssr: false })
const TicketEditorModal = dynamic(() => import("@/components/events/TicketEditorModal"), { ssr: false })
const InterestsSelector = dynamic(() => import("@/components/events/InterestsSelector"), { ssr: false })
import type { FileUploadData } from "@/components/misc/DragAndDropUploader"
import { uniqueId } from "@/lib/utils"

import { roboto } from "@/lib/fonts"
import { CalendarDaysIcon, ChevronDownIcon, ClockIcon, PencilIcon } from "@heroicons/react/24/outline"
import EventCheckoutModel from "@Jetzy/components/EventCheckoutModel"
import { useWebShare } from "@Jetzy/hooks/useShare"
import Slider from "react-slick"
import { ChevronLeftSVG, ChevronRightSVG, DateTimeSVG, LocationSVG } from "@Jetzy/assets/icons"


import EventTicketsComponent from "@/components/EventTicketsComponent"
import { ApprovalRequests } from "@/components/console/ApprovalRequests"
import LinkedText from "@Jetzy/components/misc/LinkedText"
import { LOCATION_TBA } from "@/lib/event-location"
import { showApprovalsSurface, ticketApprovalFlag } from "@/lib/ticket-approval"
import { isPendingBooking, isHoldExpired, holdTimeRemaining, isCancelledBooking, deadBookingKind, deadBookingLabel, DEAD_BOOKING_COLOR } from "@/lib/booking-status"
import { isRequestAdjusted, plannedTickets } from "@/lib/booking-request-edit"
import { EditBookingDialog } from "@/components/console/approvals/EditBookingDialog"
import { useBookingEdit } from "@/components/console/approvals/useBookingEdit"
import { describeDiscount } from "@/lib/booking-revenue"
import { bookingMemberships } from "@/lib/booking-memberships"
import { membershipRowKind, membershipRowName, membershipRowSummary } from "@/lib/booking-membership-display"
import CancelBookingDialog from "@/components/bookings/CancelBookingDialog"
import { MoneyState, bookingMoneyAmount, bookingMoneyState } from "@/lib/booking-cancellation"
import { getEventStatus } from "@/utils/eventSort"
import { IEvent } from "@/models/events/types"
import { Badge, Button, Image, Switch, Tabs, TabList, TabPanels, TabPanel, Tab, Box, Text, Heading, useDisclosure, Flex, IconButton, Icon, useToast, Menu, MenuButton, MenuList, MenuItem, Modal, ModalOverlay, ModalContent, ModalHeader, ModalCloseButton, ModalBody, ModalFooter, Input, InputGroup, InputLeftElement, Textarea, FormControl, FormLabel } from "@chakra-ui/react"
import { ShareIcon, QrCodeIcon as QrCodeIconOutline } from "@heroicons/react/24/outline"
import QRCodeModal from "@/components/events/QRCodeModal"
import MediaLightbox from "@/components/events/MediaLightbox"
import MediaBackdrop from "@/components/events/MediaBackdrop"
import Pagination from "@/components/misc/Pagination"
import { EventWaitingList } from "@/components/events/EventWaitingList"
import { useQuery, useQueryClient } from "@tanstack/react-query"
import axios from "axios"
import Link from "next/link"
import { signOut, useSession } from "next-auth/react"
import { useAppDispatch } from "@Jetzy/redux/stores"
import { usePremiumStatus } from "@/hooks/usePremiumStatus"
import { useMembershipDialog } from "@/hooks/useMembershipDialog"
import { destroySession } from "@Jetzy/redux/reducers/appSlice"
import dayjs from "dayjs"
import utc from "dayjs/plugin/utc"
import timezone from "dayjs/plugin/timezone"
import { getEventZone, normalizeTimezone } from "@/utils/eventTime"
import { useRouter } from "next/router";
import { isPreviewQuery } from "@/lib/event-preview"
import PreviewBanner from "@/components/events/PreviewBanner"
import EventAnnouncementSlider from "@/components/events/EventAnnouncementSlider"
import type { PublicAnnouncement } from "@/lib/event-announcements"

dayjs.extend(utc)
dayjs.extend(timezone)

import { stripHtml } from "@/utils/text";
import { FiShare2, FiChevronDown, FiChevronUp, FiMoreHorizontal } from "react-icons/fi"
import MarketingSourceTag from "@/components/bookings/MarketingSourceTag"
import { bookingMarketingSource } from "@/lib/marketing-link"
import { useAnalytics } from "@/hooks/useAnalytics"
import { bidSuggestedValue, isBidOnlyTicket, isBidTicket, ticketBidFields } from "@/lib/ticket-bid"
import { CHAT_LINK_SHARED, CHAT_OPEN, CHAT_QR_OPENED, DISCUSSION_LINK_VISIT, DISCUSSION_QR_PARAM } from "@/lib/discussion-events"

/**
 * Which block of the event page is in edit mode.
 *
 * ONE SECTION PER THING THE HOST CAN SEE (2026-10-01). It used to be two — "details" covered
 * the banner, the title, the schedule, the location, the description, the options, the poll and
 * the interests, all behind a single small "Edit" beside the DESCRIPTION heading near the bottom
 * of the card. Clicking it sprouted boxes from the top of the page, nowhere near where you
 * clicked, and the CEO's verdict was "so many boxes so many confusions".
 *
 * Now each visible thing carries its own pencil and opens only its own fields. "tickets" stays
 * separate for the original reason: tickets carry money and save through a different endpoint.
 *
 * `/api/events/[eventId]/details` already `$set`s only the keys it is sent, so a per-section save
 * needs no API change — `saveEventEdits` just builds a smaller payload.
 */
type EditSection = "media" | "title" | "schedule" | "description" | "options" | "tickets"

/** Everything `details` used to cover, for the one guard that still needs to mean "any of them". */
const DETAIL_SECTIONS: EditSection[] = ["media", "title", "schedule", "description", "options"]

/**
 * What the primary button says. "Update Event" is the CEO's wording and is right for the five
 * sections that describe the event — but tickets save through a DIFFERENT endpoint, write Stripe
 * prices and already report themselves as "Tickets updated", so calling that "Update Event" would
 * misname a money-adjacent action. Derived in one place so the inline button and the floating bar
 * can never say different things about the same save.
 */
const saveLabelFor = (section: EditSection) => (section === "tickets" ? "Update tickets" : "Update Event")


// Same field classes the manage form uses, so the pickers render identically here.
const fieldBase = "w-full h-[48px] rounded-md bg-[#090C10] text-white text-[14px] border border-[#343536] focus:outline-none"
const tzFieldCls = `${roboto.className} appearance-none ${fieldBase} px-3 pr-10 cursor-pointer`
const dtFieldCls = `${roboto.className} ${fieldBase} pl-10 pr-3`

/** Banner videos the page controls — everything except the blurred ambient backdrop. */
const BANNER_VIDEO = "video:not([data-media-backdrop])"

const settings = {
	infinite: true,
	speed: 500,
	slidesToShow: 1,
	slidesToScroll: 1,
	// Carousel autoplay (advancing slides), not video autoplay — those are unrelated.
	autoplay: false,
	arrow: true,
	nextArrow: (
		<CustomArrow>
			<ChevronRightSVG stroke="#fff" width={16} height={16} />
		</CustomArrow>
	),
	prevArrow: (
		<CustomArrow>
			<ChevronLeftSVG stroke="#fff" width={16} height={16} />
		</CustomArrow>
	),
}

type Props = {
	event: IEvent
	/** Admin banners for this page (`/console/admin/announcements`), resolved server-side; shown as slides. */
	announcements?: PublicAnnouncement[]
	/**
	 * What the viewer may do as a host, resolved server-side (`hostPermissions` in
	 * src/lib/event-hosts.ts): "all" (admin / owner), a co-host's modules, or null. Absent = treat
	 * every host as "all" (the APIs still refuse what a role doesn't cover).
	 */
	hostPermissions?: "all" | HostPermission[] | null
	/** "Hosted By": the owner, then the co-hosts unless the owner hid them. Names and photos only. */
	hostedBy?: PublicEventHost[]
}

export default function HostedEvents({ event, announcements = [], hostPermissions, hostedBy = [] }: Props) {
	const [shareUrl, setShareUrl] = useState("")
	const [activeTab, setActiveTab] = useState<"bookings" | "waiting-list" | "approvals">("bookings")
	// Once an event is over, the description and the ticket list are history — the photos are
	// what people come back for. Both collapse (closed by default) so the album sits near the
	// top of the page instead of below a screen of dead detail. Live events are untouched.
	const [endedDescOpen, setEndedDescOpen] = useState(false)
	const [endedTicketsOpen, setEndedTicketsOpen] = useState(false)
	const { isOpen: isQRModalOpen, onOpen: onQRModalOpen, onClose: onQRModalClose } = useDisclosure()
	const { isOpen: isDiscussionQRModalOpen, onOpen: onDiscussionQRModalOpen, onClose: onDiscussionQRModalClose } = useDisclosure()
	const { isOpen: isInviteModalOpen, onOpen: onInviteModalOpen, onClose: onInviteModalClose } = useDisclosure()
	const { isOpen: isPollModalOpen, onOpen: onPollModalOpen, onClose: onPollModalClose } = useDisclosure()
	const [inviteSearch, setInviteSearch] = useState("")
	const [inviteResults, setInviteResults] = useState<{_id:string;firstName:string;lastName:string;email:string;image?:string}[]>([])
	const [selectedInvitees, setSelectedInvitees] = useState<{_id:string;firstName:string;lastName:string;email:string}[]>([])
	const [inviteMessage, setInviteMessage] = useState("")
	const [isSendingInvite, setIsSendingInvite] = useState(false)
	const [isSearching, setIsSearching] = useState(false)
	const [isChatExpanded, setIsChatExpanded] = useState(false)
	// Signed-out "Login" on the Chat opens the sign-in pop-up in place. It used to go to /login, which
	// came back at the TOP of the event page instead of the chat (QA, 2026-12-03).
	const [isChatLoginOpen, setIsChatLoginOpen] = useState(false)
	const [isManageListsOpen, setIsManageListsOpen] = useState(false)

	useEffect(() => {
		const q = inviteSearch.trim()
		if (q.length < 2) { setInviteResults([]); return }
		const timer = setTimeout(async () => {
			setIsSearching(true)
			try {
				const res = await axios.get(`/api/users/search?q=${encodeURIComponent(q)}`)
				setInviteResults(res.data?.data || [])
			} catch { setInviteResults([]) }
			finally { setIsSearching(false) }
		}, 400)
		return () => clearTimeout(timer)
	}, [inviteSearch])
	const toast = useToast()
	const { data: session } = useSession()
	const router = useRouter()
	const dispatch = useAppDispatch()

	const { isPremium: isPremiumMember } = usePremiumStatus()
	// See the note in useMembershipDialog: the member path opens the plan card, which carries
	// both "Switch to $200/year" and "Manage in Stripe".
	const { open: openMembershipDialog, dialog: membershipDialog, label: membershipLabel } = useMembershipDialog()

	// Canonical logout — mirrors src/components/misc/Navbar.tsx (LOGOUT-SAFETY RULE in CLAUDE.md):
	// targeted removeItem only (never localStorage.clear()), then destroySession, then signOut.
	const handleLogout = () => {
		try { sessionStorage.removeItem("api_token") } catch {}
		try { sessionStorage.removeItem("analytics_session_id") } catch {}
		try { localStorage.removeItem("analytics_anon_id") } catch {}
		try { localStorage.removeItem("events_location_pref") } catch {}
		try { localStorage.removeItem("visitor_id") } catch {}
		dispatch(destroySession({}))
		signOut({ callbackUrl: "/" })
	}

	// Validate event data early and safely
	const isValidEvent = event && event._id && event.name

	const clonedEvent = useMemo<IEvent | null>(() => {
		if (!isValidEvent) {
			return null
		}
		try {
			// `event` arrives as JSON.parse'd page props, so the cheap clone is exact.
			// structuredClone is iOS 15.4+; on anything older it throws and the whole
			// page used to fall through to "Event Not Found".
			if (typeof structuredClone === "function") return structuredClone(event)
			return JSON.parse(JSON.stringify(event))
		} catch (error) {
			console.error("Error cloning event:", error)
			try {
				return JSON.parse(JSON.stringify(event))
			} catch {
				return null
			}
		}
	}, [event, isValidEvent])


	// "Preview as a guest" (`?preview=1`). A host opening their own event link otherwise sees
	// the host page — Quick Actions, the bookings / waiting-list / approvals tabs, the guest
	// list, and the real address even on an event set to disclose it only after booking — so
	// the one person who has to check the page before sending it out is the only one who
	// cannot see it. Suppressing the two role flags here suppresses every block downstream,
	// which is why this is done once at the source instead of at each `canManage` site.
	const previewAsGuest = isPreviewQuery(router.query)

	// Discussion-chat analytics (`src/lib/discussion-events.ts`). Never under ?preview=1, and
	// `chat_open` once per page visit, however it was opened.
	const { trackEventInteraction } = useAnalytics()
	const chatOpenTrackedRef = useRef(false)
	const linkVisitTrackedRef = useRef(false)
	const trackDiscussion = (type: string, metadata?: Record<string, unknown>) => {
		const id = event?._id ? String(event._id) : ""
		if (previewAsGuest || !id) return
		trackEventInteraction(id, type, metadata).catch(() => {})
	}
	// Deliberate opens only — the panel also auto-expands when the chat has messages, which would
	// count every signed-in visitor.
	const trackChatOpen = (trigger: "click" | "link") => {
		if (chatOpenTrackedRef.current) return
		chatOpenTrackedRef.current = true
		trackDiscussion(CHAT_OPEN, { trigger })
	}

	// @ts-ignore
	const hasAdminRole = session?.user?.role === "admin" || session?.user?.role === "super admin"
	const userId = (session?.user as any)?._id?.toString()
	const ownsEvent = !!userId && isEventHost(event, userId)

	// Kept unsuppressed: whether the bar itself should appear. For a visitor with no
	// privileges the parameter changes nothing, and announcing a "preview" of the page they
	// are already seeing normally would be a false claim.
	const canManageForReal = hasAdminRole || ownsEvent

	const isAdmin = hasAdminRole && !previewAsGuest
	const isOwner = ownsEvent && !previewAsGuest
	const canManage = isAdmin || isOwner
	// Co-host roles: each host tool below asks for its module. Admin and owner always pass.
	const hostCan = (perm: HostPermission) =>
		isAdmin || (isOwner && (hostPermissions == null || hostPermissions === "all" || hostPermissions.includes(perm)))
	// Who is listed under "Hosted By" is the owner's call (Co-hosts tab), like the co-host list itself.
	const canEditHostedBy = isAdmin || (!previewAsGuest && !!userId && isEventOwner(event, userId))
	const isDatePollActive = !!(clonedEvent?.datePoll?.isActive && clonedEvent?.datePoll?.options?.length)

	// ── Inline editing (admin / event owner) ────────────────────────────────
	// The album page does this already; the CEO's rule is that it should be true everywhere —
	// nobody is sent to another screen to change what they are looking at. Step one covers the
	// presentational fields: title, description, benefits and the banner media.
	//
	// Saved through PATCH /api/events/:id/details, NOT the full-replace `update.ts`, which
	// rewrites tickets, capacity, timezone, status, interests and the date poll on every call.
	// A title edit must not be able to reach any of that.
	// One section at a time. A single global flag put every control on screen at once and gave
	// the host one Save for six unrelated things; per-section editing is what the CEO asked for
	// and it also means a save can send only the fields that section owns.
	const [editingSection, setEditingSection] = useState<EditSection | null>(null)
	// Is the host editing something ABOUT the event, as opposed to the tickets? Used to stand the
	// rest of the page down while a form is open (CEO, 2026-10-01: "so many boxes so many
	// confusions") — the bookings panel, the guest list, tickets, albums and the discussion board
	// all used to stay on screen underneath the form, none of them part of what was being edited.
	const editingEventDetails = !!editingSection && DETAIL_SECTIONS.includes(editingSection)
	const [savingEdits, setSavingEdits] = useState(false)
	const [draftName, setDraftName] = useState("")
	const [draftDesc, setDraftDesc] = useState("")
	const [draftBenefits, setDraftBenefits] = useState("")
	// Media state mirrors the manage form's exactly — same shapes, same handler names — so
	// `MediaUploadSection` behaves identically on both screens. `file` holds a URL, not a File.
	const [draftImages, setDraftImages] = useState<FileUploadData[]>([])
	const [draftVideos, setDraftVideos] = useState<FileUploadData[]>([])
	const [draftMediaOrder, setDraftMediaOrder] = useState<string[]>([])
	const [draftLocation, setDraftLocation] = useState("")
	const [draftVenueName, setDraftVenueName] = useState("")
	const [draftEntrance, setDraftEntrance] = useState("")
	// `{}` = untouched, so the save sends nothing and the stored pick stands. Numbers = a new
	// pick. `null` = the host typed the address by hand, which CLEARS the pick server-side —
	// `undefined` would read as "unchanged" there, which is the whole reason for the third state.
	const [draftCoords, setDraftCoords] = useState<{ latitude?: number | null; longitude?: number | null; placeId?: string | null }>({})
	const [draftTimezone, setDraftTimezone] = useState("")
	const [draftStartDate, setDraftStartDate] = useState("")
	const [draftStartTime, setDraftStartTime] = useState("")
	const [draftEndDate, setDraftEndDate] = useState("")
	const [draftEndTime, setDraftEndTime] = useState("")
	const [draftInterests, setDraftInterests] = useState<string[]>([])
	const [draftRequireApproval, setDraftRequireApproval] = useState(false)
	const [draftLocationDisclosed, setDraftLocationDisclosed] = useState(false)
	const [draftShowOnMobile, setDraftShowOnMobile] = useState(false)
	const [draftPremiumEvent, setDraftPremiumEvent] = useState(false)
	const [draftPrivacy, setDraftPrivacy] = useState<"public" | "private">("public")
	// Poll options are drafted WITHOUT votes — the server preserves those by option id, so the
	// client never has to carry (or risk dropping) what guests voted for.
	type DraftPollOption = { id: string; date: string; time?: string; label?: string }
	const [draftPollActive, setDraftPollActive] = useState(false)
	const [draftPollQuestion, setDraftPollQuestion] = useState("")
	const [draftPollOptions, setDraftPollOptions] = useState<DraftPollOption[]>([])
	// `null` = not stored (means allowed) — left out of the save so the server keeps it absent.
	const [draftPollGuestOptions, setDraftPollGuestOptions] = useState<boolean | null>(null)
	const [newPollDate, setNewPollDate] = useState("")
	const [newPollTime, setNewPollTime] = useState("")
	const [newPollLabel, setNewPollLabel] = useState("")
	// Ticket drafts mirror the manage form's: a working list plus the one being edited.
	const [draftTickets, setDraftTickets] = useState<TicketData[]>([])
	const [ticketEditIndex, setTicketEditIndex] = useState<number | null>(null)
	const [tempTicket, setTempTicket] = useState<TicketData>({ id: "", title: "", description: "", price: 0 })
	const [ticketModalOpen, setTicketModalOpen] = useState(false)
	// The ticket dialog was opened from the Edit button ON a ticket card (CEO, 2026-11-27): its
	// Save writes straight to the server instead of into the inline tickets list.
	const [directTicketSave, setDirectTicketSave] = useState(false)
	const [isUploadingImage, setIsUploadingImage] = useState(false)
	const [isUploadingVideo, setIsUploadingVideo] = useState(false)
	const [imageUploadProgress, setImageUploadProgress] = useState(0)
	const [videoUploadProgress, setVideoUploadProgress] = useState(0)

	// What the page renders. Seeded from props and updated on save, so an edit shows
	// immediately instead of needing a reload.
	/**
	 * What the page renders is simply the server's copy.
	 *
	 * There used to be a `live*` overlay here that patched the saved values in without a
	 * reload. It was always incomplete — `canSeeLocation`, `isEnded`, the approvals gate,
	 * the date-poll components and the checkout modal all read `clonedEvent` directly, so
	 * toggling "disclose location after booking" saved but the location line kept the old
	 * visibility. A save now re-runs `getServerSideProps` instead (see `saveEventEdits`),
	 * which is correct for every consumer rather than the handful the overlay knew about.
	 */
	const shownName = clonedEvent?.name || ""
	const shownDesc = clonedEvent?.desc || ""
	const shownBenefits = clonedEvent?.benefits || ""
	// One split for both renderings below (over the banner from `md`, under it on a phone).
	const benefitList = benefitChips(shownBenefits)
	// `eventMedia` applies the host's `mediaOrder` across the two arrays — never read
	// `images` directly, or a video lead and any hand-arranged order are lost.
	const shownMedia = clonedEvent ? eventMedia(clonedEvent) : []

	const shownEvent = clonedEvent
	// Remount key for the ticket list. `EventTicketsComponent` seeds its ticket state ONCE, so it
	// must remount whenever ANY stored ticket field changes. The key used to be id + price + name
	// only, so an edit to the description, approval, bidding, suggested bid or quantity saved but
	// stayed invisible until a page refresh.
	const ticketsRenderKey = useMemo(() => JSON.stringify(shownEvent?.tickets || []), [shownEvent?.tickets])

	/**
	 * Mobile "… more" on the title.
	 *
	 * The title may now run to 150 non-whitespace characters, which is several lines on a phone and
	 * would push the date, the location and Get Tickets off the first screen. It is clamped to two
	 * lines below `sm` and shown in full from `sm` up, where there is room for it to simply grow
	 * downward.
	 *
	 * Whether the toggle is needed is MEASURED, not guessed from the character count — which is how
	 * `TicketDescription` and the album description decide. How many characters fit on two lines
	 * depends on the width, the font and where the words break, and a guess is visibly wrong in both
	 * directions: a "… more" under a title that isn't clipped, or a clipped title with no way to open
	 * it, which is the complaint this exists to fix.
	 *
	 * Measuring also gates the button to mobile for free. From `sm` up the clamp is
	 * `line-clamp-none`, so the element cannot overflow, so `titleClamped` stays false and nothing
	 * renders — no breakpoint hook needed. Safe to touch the DOM at all because `[slug].tsx` loads
	 * this component with `ssr: false`, so there is no hydration pass to mismatch.
	 */
	const titleRef = useRef<HTMLHeadingElement>(null)
	const [titleExpanded, setTitleExpanded] = useState(false)
	const [titleClamped, setTitleClamped] = useState(false)

	useEffect(() => {
		const el = titleRef.current
		if (!el) return
		const measure = () => {
			// Only meaningful while the clamp is on. Expanding removes it, so measuring then would
			// always report "fits" and take the Show less button away mid-interaction.
			if (titleExpanded) return
			setTitleClamped(el.scrollHeight > el.clientHeight + 1)
		}
		measure()
		window.addEventListener("resize", measure)
		// Webfonts land after first paint and change the line count.
		document.fonts?.ready?.then(measure).catch(() => {})
		return () => window.removeEventListener("resize", measure)
	}, [titleExpanded, shownName])

	const startEventEdit = (section: EditSection) => {
		// `stripHtml` on load, raw on save — the same asymmetry manage has, so the two forms
		// seed from the stored value identically.
		setDraftName(stripHtml(shownName))
		setDraftDesc(shownDesc)
		setDraftBenefits(shownBenefits)
		setDraftImages(shownMedia.filter((m) => m.type !== "video").map((m) => ({ id: uniqueId(10), file: m.url })))
		setDraftVideos(shownMedia.filter((m) => m.type === "video").map((m) => ({ id: uniqueId(10), file: m.url })))
		setDraftMediaOrder(shownMedia.map((m) => m.url))

		// Dates are split into date + time IN THE EVENT'S ZONE, exactly the way the manage form
		// seeds its own pickers — an instant rendered in the browser's zone would show the host
		// a different day than the one guests see.
		const zone = getEventZone(shownEvent?.timezone)
		const start = shownEvent?.startsOn ? dayjs.utc(shownEvent.startsOn).tz(zone) : null
		const end = shownEvent?.endsOn ? dayjs.utc(shownEvent.endsOn).tz(zone) : null
		setDraftTimezone(normalizeTimezone(shownEvent?.timezone))
		setDraftStartDate(start ? start.format("YYYY-MM-DD") : "")
		setDraftStartTime(start && shownEvent?.hasStartTime !== false ? start.format("HH:mm") : "")
		setDraftEndDate(end ? end.format("YYYY-MM-DD") : "")
		setDraftEndTime(end && shownEvent?.hasEndTime !== false ? end.format("HH:mm") : "")

		setDraftInterests(((shownEvent?.interests ?? []) as any[]).map((id: any) => id?.toString?.() ?? id))
		setDraftRequireApproval(!!shownEvent?.requireApproval)
		setDraftLocationDisclosed(!!shownEvent?.locationDisclosedAfterBooking)
		setDraftShowOnMobile(!!(shownEvent as any)?.showOnMobile)
		setDraftPremiumEvent(!!(shownEvent as any)?.premiumEvent)
		setDraftPrivacy(shownEvent?.privacy === "private" ? "private" : "public")
		setDraftPollActive(!!shownEvent?.datePoll?.isActive)
		setDraftPollQuestion(shownEvent?.datePoll?.question || "")
		setDraftPollGuestOptions(typeof shownEvent?.datePoll?.pollOptionConfigurableByJoinees === "boolean" ? shownEvent.datePoll.pollOptionConfigurableByJoinees : null)
		setDraftPollOptions(
			((shownEvent?.datePoll?.options || []) as any[]).map((o: any) => ({
				id: o.id,
				date: o.date,
				time: o.time || "",
				label: o.label || "",
			})),
		)
		setNewPollDate("")
		setNewPollTime("")
		setNewPollLabel("")
		setDraftTickets(seedDraftTickets())
		setDraftLocation(shownEvent?.location || "")
		setDraftVenueName((shownEvent as any)?.venueName || "")
		setDraftEntrance((shownEvent as any)?.entrance || "")
		setDraftCoords({})
		setEditingSection(section)
	}

	// Same mapping the manage form makes: stored `_id` becomes the client `id`, which is what
	// keeps a ticket's identity (and its Stripe price) across an edit.
	function seedDraftTickets(): TicketData[] {
		return ((shownEvent?.tickets || []) as any[]).map((ticket: any) => ({
				id: ticket._id?.toString() || uniqueId(10),
				title: stripHtml(ticket.name),
				price: Number(ticket.price),
				// RAW, never stripHtml(). The description is written in the rich-text editor and
				// stored as HTML; seeding the form with the tags removed showed the host one
				// run-on paragraph and, on the next save, wrote that flattened text back over
				// their markup. `title` is a plain input, so stripping there is still right.
				description: ticket.desc || "",
				requireApproval: ticket.requireApproval,
				memberships: ticketMemberships(ticket),
				membershipInterval: ticket.membershipInterval,
				membershipFreeMonths: ticket.membershipFreeMonths,
				membershipFreeDays: ticket.membershipFreeDays,
				// Same preserve rule as the interval and free months above — without it the
				// inline editor shows "unlimited" and the next save removes the host's cap.
				quantity: ticket.quantity,
				includesPremium: ticketMemberships(ticket).includes("premium"),
				...ticketBidFields(ticket),
			})) as TicketData[]
	}

	/**
	 * Edit ONE ticket straight from its card (CEO, 2026-11-27): the dialog opens on that ticket and
	 * its Save writes at once — no inline list, no second Save. Same endpoint and payload as the
	 * inline editor, built from the full stored list so no other ticket can change.
	 */
	const openTicketEditor = (ticketId: string) => {
		if (editingSection && !window.confirm("Discard the changes you're making to the other section?")) return
		const seeded = seedDraftTickets()
		const index = seeded.findIndex((t) => String(t.id) === String(ticketId))
		if (index < 0) return
		if (editingSection) setEditingSection(null)
		setDraftTickets(seeded)
		setTicketEditIndex(index)
		setTempTicket(seeded[index])
		setDirectTicketSave(true)
		setTicketModalOpen(true)
	}

	const saveTicketDirect = async (list: TicketData[]) => {
		setSavingEdits(true)
		try {
			await patchTickets(list)
			setTicketModalOpen(false)
			setDirectTicketSave(false)
			toast({ title: "Ticket updated", status: "success", duration: 2500, isClosable: true })
			router.replace(router.asPath)
		} catch (err: any) {
			// The dialog stays open with the host's edits, so they can fix it and save again.
			toast({ title: "Couldn't save the ticket", description: err?.response?.data?.message, status: "error", duration: 5000, isClosable: true })
		} finally {
			setSavingEdits(false)
		}
	}

	const cancelEventEdit = () => {
		setEditingSection(null)
	}

	// Upload handlers, matching manage's: sequential, `posts` folder, one shared progress
	// number per kind.
	const handleEventImageUpload = async (files: FileList | null) => {
		if (!files || files.length === 0 || isUploadingImage) return
		setIsUploadingImage(true)
		try {
			for (const file of Array.from(files)) {
				const res = await uploadFile(file, { folder: "posts", onProgressChange: setImageUploadProgress })
				setDraftImages((prev) => [...prev, { id: uniqueId(10), file: res.url }])
			}
		} catch (error) {
			toast({ title: "Error", description: "Failed to upload file", status: "error", duration: 4000, isClosable: true })
		} finally {
			setIsUploadingImage(false)
			setImageUploadProgress(0)
		}
	}

	const handleEventVideoUpload = async (files: FileList | null) => {
		if (!files || files.length === 0 || isUploadingVideo) return
		setIsUploadingVideo(true)
		try {
			for (const file of Array.from(files)) {
				const res = await uploadFile(file, { folder: "posts", onProgressChange: setVideoUploadProgress })
				setDraftVideos((prev) => [...prev, { id: uniqueId(10), file: res.url }])
			}
		} catch (error) {
			console.error("Error uploading video", error)
		} finally {
			setIsUploadingVideo(false)
			setVideoUploadProgress(0)
		}
	}

	/**
	 * Deleting an image is IMMEDIATE, exactly as it is in the manage form — the API call
	 * happens on the click, not on Save, so Cancel does not bring it back. That asymmetry is
	 * deliberate (the two screens must not disagree about what a delete means), which is why
	 * the edit panel says so out loud.
	 *
	 * `liveMedia` is updated too: the banner behind the editor has to stop showing a file that
	 * is already gone from the record.
	 */
	const handleEventImageDelete = async (imageUrl: string) => {
		try {
			await axios.post("/api/delete-image", { eventId: clonedEvent?._id, url: imageUrl })
			setDraftImages((prev) => prev.filter((img) => img.file !== imageUrl))
			setDraftMediaOrder((prev) => prev.filter((u) => u !== imageUrl))
		} catch (error: any) {
			toast({
				title: "Couldn't remove that image",
				description: error?.response?.data?.message,
				status: "error",
				duration: 4000,
				isClosable: true,
			})
		}
	}

	// Local-only, like manage's: there is no delete-video endpoint, so it lands on Save.
	const handleEventVideoDelete = async (videoUrl: string) => {
		setDraftVideos((prev) => prev.filter((v) => v.file !== videoUrl))
		setDraftMediaOrder((prev) => prev.filter((u) => u !== videoUrl))
	}

	/**
	 * Saves ONE section. Each sends only the keys it owns, so editing the description cannot
	 * touch the schedule and vice versa — `/details` writes only what it is given.
	 *
	 * Tickets go to their own endpoint: they mint Stripe prices and bookings reference their
	 * ids, so they never travel with presentational fields.
	 */
	/** The tickets PATCH — shared by the inline editor's Save and a card's direct Edit. */
	const patchTickets = (list: TicketData[]) =>
		axios.patch(`/api/events/${clonedEvent?._id}/tickets`, {
			tickets: list.map((t) => ({
				id: t.id,
				title: t.title,
				description: t.description,
				price: Number(t.price),
				...(t.requireApproval !== undefined ? { requireApproval: t.requireApproval } : {}),
				...((t as any).memberships !== undefined ? { memberships: (t as any).memberships } : {}),
				...((t as any).membershipInterval !== undefined ? { membershipInterval: (t as any).membershipInterval } : {}),
				...((t as any).membershipFreeMonths !== undefined ? { membershipFreeMonths: Number((t as any).membershipFreeMonths) || 0 } : {}),
				...((t as any).membershipFreeDays !== undefined ? { membershipFreeDays: Number((t as any).membershipFreeDays) || 0 } : {}),
				// Takes bids ("name your price") — sent only when set; "fixed" turns bidding off.
				...((t as any).pricingMode !== undefined
					? {
							pricingMode: (t as any).pricingMode,
							// Suggestion: a number sets it, `null` clears it, absent leaves it alone.
							...((t as any).pricingMode === "bid" && (t as any).bidSuggested === null ? { bidSuggested: null } : {}),
							...((t as any).pricingMode === "bid" && typeof (t as any).bidSuggested === "number" && Number.isFinite((t as any).bidSuggested)
								? { bidSuggested: Number((t as any).bidSuggested) }
								: {}),
							...((t as any).pricingMode === "bid" && typeof (t as any).bidShowSuggested === "boolean" ? { bidShowSuggested: (t as any).bidShowSuggested } : {}),
						}
					: {}),
				// `null` is sent through as null — it is the host clearing the cap, which
				// is a different instruction from omitting the key.
				...((t as any).quantity !== undefined
					? { quantity: (t as any).quantity === null ? null : Math.max(0, Math.floor(Number((t as any).quantity))) }
					: {}),
			})),
		})

	const saveEventEdits = async (section: EditSection) => {
		const name = draftName.trim()

		// Each check belongs to the section that owns the field. They all used to fire on the one
		// "details" save, which meant an in-flight image upload blocked a title edit.
		if (section === "title" && !name) {
			toast({ title: "The event needs a name", status: "warning", duration: 3000, isClosable: true })
			return
		}
		if (section === "media") {
			if (draftImages.length === 0 && draftVideos.length === 0) {
				toast({ title: "Keep at least one photo or video", status: "warning", duration: 3000, isClosable: true })
				return
			}
			if (isUploadingImage || isUploadingVideo) {
				toast({ title: "Still uploading", description: "Wait for the uploads to finish first.", status: "warning", duration: 3000, isClosable: true })
				return
			}
		}

		setSavingEdits(true)
		try {
			if (section === "tickets") {
				await patchTickets(draftTickets)
				setEditingSection(null)
				toast({ title: "Tickets updated", status: "success", duration: 2500, isClosable: true })
				// Re-runs getServerSideProps, so the ticket list, the checkout modal and the
				// approval gates all see the new prices rather than the ones they mounted with.
				router.replace(router.asPath)
				return
			}

			const payload: any = {}

			if (section === "media") {
				// `images` and `videos` are two separate arrays that cannot express order between
				// them; `mediaOrder` is what carries the host's arrangement across both. All three
				// go together — the endpoint rejects them apart, and rejects an order that isn't
				// exactly the set of stored urls.
				//
				// `applyMediaOrder` produces that exact set: the same function the media grid and
				// the public banner order by, and it appends anything the stored order doesn't
				// name (a file just uploaded, or one the mobile app added) rather than dropping it.
				const ordered = applyMediaOrder(
					[
						...draftImages.map((m) => ({ ...m, type: "image" as const, url: m.file })),
						...draftVideos.map((m) => ({ ...m, type: "video" as const, url: m.file })),
					],
					draftMediaOrder,
				)
				payload.images = draftImages.map((m) => m.file)
				payload.videos = draftVideos.map((m) => m.file)
				payload.mediaOrder = ordered.map((m) => m.url)
				// Benefits are edited in the media panel, over the banner they render on.
				payload.benefits = draftBenefits
			}

			if (section === "title") payload.name = name

			if (section === "schedule") {
				// Limited in WORDS, which the textarea's character `maxLength` cannot express.
				// Refused here so the host is told what to shorten, rather than reading a 400.
				if (!withinWordLimit(draftLocation, EVENT_LOCATION_WORD_LIMIT)) {
					toast({ title: EVENT_FIELD_MESSAGES.locationTooLong, status: "error", duration: 4000, isClosable: true })
					setSavingEdits(false)
					return
				}
				if (!withinWordLimit(draftEntrance, EVENT_ENTRANCE_WORD_LIMIT)) {
					toast({ title: EVENT_FIELD_MESSAGES.entranceTooLong, status: "error", duration: 4000, isClosable: true })
					setSavingEdits(false)
					return
				}
				payload.location = draftLocation
				payload.venueName = draftVenueName
				payload.entrance = draftEntrance
				payload.timezone = draftTimezone
				if (draftCoords.latitude !== undefined && draftCoords.longitude !== undefined) {
					Object.assign(payload, draftCoords)
				}
				// Dates go out as resolved instants. The date + time the host typed are read IN
				// THE EVENT'S ZONE — the same combination manage makes on submit — so 7pm means
				// 7pm where the event is, not where the browser is.
				const zone = getEventZone(draftTimezone)
				const toInstant = (date: string, time: string) =>
					date ? dayjs.tz(`${date} ${time || "00:00"}`, "YYYY-MM-DD HH:mm", zone).utc().toISOString() : ""
				// Only when this event isn't running a poll — a poll and fixed dates are mutually
				// exclusive, and the poll is edited in Manage Event.
				if (!draftPollActive) {
					payload.startsOn = toInstant(draftStartDate, draftStartTime)
					payload.endsOn = toInstant(draftEndDate, draftEndTime)
					payload.hasStartTime = !!draftStartTime
					payload.hasEndTime = !!draftEndTime
				}
			}

			if (section === "description") payload.desc = draftDesc

			// Interests, the option toggles and the date poll are one screen to the host, so they
			// save together. Note what scoping buys beyond tidiness: a title edit no longer ships
			// `datePoll`, and turning a poll on server-side CLEARS the fixed dates — so the old
			// all-in-one payload let an unrelated edit rewrite the event's dates.
			if (section === "options") {
				payload.interests = draftInterests

				payload.requireApproval = draftRequireApproval
				payload.locationDisclosedAfterBooking = draftLocationDisclosed
				payload.showOnMobile = draftShowOnMobile
				// Admin-only, and OMITTED for a host rather than sent as false — `/details` moves
				// a key only when it is sent, so leaving it out is what keeps an admin's tag.
				if (isAdmin) payload.premiumEvent = draftPremiumEvent
			// `capacity` is no longer sent from here — there is no input for it any more, and
			// sending a value this form no longer collects would write `0` (= unlimited) over a
			// ceiling a live event still relies on. `/details` still accepts the key; nothing
			// on this page supplies it.
				payload.privacy = draftPrivacy
				payload.datePoll = {
					isActive: draftPollActive,
					question: draftPollQuestion,
					options: draftPollOptions,
					...(draftPollGuestOptions !== null ? { pollOptionConfigurableByJoinees: draftPollGuestOptions } : {}),
				}
			}

			await axios.patch(`/api/events/${clonedEvent?._id}/details`, payload)
			setEditingSection(null)
			toast({ title: "Event updated", status: "success", duration: 2500, isClosable: true })
			// Re-runs getServerSideProps rather than patching state locally: half the page reads
			// the event document directly, so anything short of this leaves some of it stale.
			router.replace(router.asPath)
		} catch (err: any) {
			toast({ title: "Couldn't save those changes", description: err?.response?.data?.message, status: "error", duration: 5000, isClosable: true })
		} finally {
			setSavingEdits(false)
		}
	}

	// Cancel-own-booking flow. This used to be gated to free events, which meant a paid
	// booking could never be cancelled from anywhere in the product. The API decides
	// eligibility now (see lib/booking-cancellation.ts) and returns `canCancel` with it.
	const { data: myBookingResp, refetch: refetchMyBooking } = useQuery({
		queryKey: ["myBookingForEvent", clonedEvent?._id?.toString()],
		queryFn: () => axios.get(`/api/bookings/my-for-event?eventId=${clonedEvent?._id}`).then((r) => r.data),
		enabled: !!session && !!clonedEvent?._id,
	})
	const myBooking = myBookingResp?.data ?? null

	// "Location disclosed after registration" means registering EARNS you the address — so a
	// guest holding a live booking, and the host who typed it, must see the real thing.
	//
	// The endpoint already excludes cancelled / rejected / expired bookings, so the only extra
	// exclusion is PENDING: someone still awaiting the host's approval hasn't been approved yet.
	// `myBooking.eventLocation` comes back from the same call, which is what lets the address
	// appear straight after a booking made on this page rather than only on the next load.
	const hasLiveBooking = !!myBooking && !isPendingBooking(myBooking)
	const canSeeLocation = !clonedEvent?.locationDisclosedAfterBooking || hasLiveBooking || canManage
	const disclosedLocation = (hasLiveBooking && myBooking?.eventLocation) || shownEvent?.location

	// A media url that 404s and an event with no media at all used to look identical
	// on screen ("No image available"), which made bug reports unfalsifiable — the
	// same screenshot could mean stripped props or a dead S3 object.
	const [failedMedia, setFailedMedia] = useState<Record<string, true>>({})
	const markMediaFailed = (url: string) => setFailedMedia((prev) => (prev[url] ? prev : { ...prev, [url]: true }))

	// ── Banner sound ────────────────────────────────────────────────────────
	// Banner video still starts muted, because Chrome and Safari refuse to begin an unmuted
	// video and render a stalled player instead. The button below is the user gesture that
	// makes sound legal, so "video with music" costs one tap rather than being impossible.
	//
	// Only ONE video may carry audio at a time. `infinite: true` makes react-slick clone
	// slides, so the same file can be mounted two or three times; unmuting via a React prop
	// would unmute every copy and play the soundtrack over itself. `applyBannerAudio` therefore
	// mutes every banner video and then unmutes the one inside `.slick-current`.
	//
	// BANNER_VIDEO excludes the ambient blurred backdrop, which is the frame's first child and
	// would otherwise win every `querySelector` here — the sound button would unmute a copy
	// nobody can hear, and the carousel would set the backdrop playing.
	const bannerRef = React.useRef<HTMLDivElement>(null)
	const [bannerMuted, setBannerMuted] = useState(true)
	const bannerMutedRef = React.useRef(true)
	bannerMutedRef.current = bannerMuted

	const applyBannerAudio = React.useCallback(() => {
		const root = bannerRef.current
		if (!root) return
		const videos = Array.from(root.querySelectorAll<HTMLVideoElement>(BANNER_VIDEO))
		videos.forEach((v) => {
			v.muted = true
		})
		if (bannerMutedRef.current) return
		const active = root.querySelector<HTMLVideoElement>(`.slick-current ${BANNER_VIDEO}`) ?? videos[0]
		if (active) active.muted = false
	}, [])

	React.useEffect(() => {
		applyBannerAudio()
	}, [bannerMuted, applyBannerAudio])

	// Built here rather than at module scope so the slide handlers can see component state.
	// Both handlers are now scoped to `bannerRef` — the old ones ran
	// `document.querySelectorAll('video')`, which paused album tiles, discussion videos and the
	// lightbox along with the banner.
	const sliderSettings = React.useMemo(
		() => ({
			...settings,
			beforeChange: () => {
				bannerRef.current?.querySelectorAll<HTMLVideoElement>(BANNER_VIDEO).forEach((v) => v.pause())
			},
			// Counterpart to the pause above: without this, sliding onto a video leaves it frozen.
			afterChange: () => {
				applyBannerAudio()
				bannerRef.current?.querySelectorAll<HTMLVideoElement>(`.slick-current ${BANNER_VIDEO}`).forEach((v) => {
					// A rejected play() must not throw. Unmuted playback is only attempted after the
					// viewer has pressed the sound button, which is the gesture that permits it.
					v.play().catch(() => {})
				})
			},
		}),
		[applyBannerAudio],
	)

	// ── Click to open large ─────────────────────────────────────────────────
	const [lightboxIndex, setLightboxIndex] = useState<number | null>(null)

	const renderMedia = (media: EventMedia, key?: React.Key, index = 0) => (
		<div key={key} className="relative w-full h-52 md:h-[335px] bg-black rounded-xl overflow-hidden">
			{/* FIRST child, deliberately: the ambient fill is absolute with no z-index, so DOM
			    order is what keeps it under the sharp media and under the overlay buttons. */}
			{!failedMedia[media.url] && <MediaBackdrop url={media.url} type={media.type} />}
			{failedMedia[media.url] ? (
				<div className="absolute inset-0 flex items-center justify-center bg-gray-800">
					<p className="text-gray-400">{media.type === "video" ? "Video couldn't load" : "Image couldn't load"}</p>
				</div>
			) : media.type === "video" ? (
				/* Plays on arrival. Starts muted — Chrome and Safari refuse to start an unmuted
				   video and render a stalled player instead; the sound button below is what turns
				   audio on. With `infinite: true` react-slick clones slides, so the same file may
				   also be mounted off-screen: harmless while muted, and `applyBannerAudio` is what
				   guarantees only the visible one is ever audible. Don't "fix" the clones by
				   dropping autoPlay — a single-media event renders with no Slider at all, and this
				   attribute is the only thing that starts it. */
				<video
					src={media.url}
					controls
					autoPlay
					muted
					loop
					playsInline
					preload="metadata"
					className="absolute inset-0 w-full h-full object-contain"
					onError={() => markMediaFailed(media.url)}
				/>
			) : (
				/* An image opens the viewer from anywhere on it. A video cannot: its own controls
				   own those clicks, so the expand button beside them is its way in. */
				<img
					src={media.url}
					alt="Event Banner"
					onClick={() => setLightboxIndex(index)}
					className="absolute inset-0 w-full h-full object-contain cursor-zoom-in"
					onError={() => markMediaFailed(media.url)}
				/>
			)}

			{!failedMedia[media.url] && (
				<div className="absolute top-3 right-3 z-20 flex gap-2" data-analytics-ignore="">
					{media.type === "video" && (
						<button
							type="button"
							onClick={() => setBannerMuted((m) => !m)}
							aria-label={bannerMuted ? "Turn sound on" : "Mute"}
							title={bannerMuted ? "Turn sound on" : "Mute"}
							className="rounded-full bg-black/60 px-3 py-1.5 text-xs text-white hover:bg-black/80"
						>
							{bannerMuted ? "🔇 Sound on" : "🔊 Mute"}
						</button>
					)}
					<button
						type="button"
						onClick={() => setLightboxIndex(index)}
						aria-label="View larger"
						title="View larger"
						className="rounded-full bg-black/60 px-3 py-1.5 text-xs text-white hover:bg-black/80"
					>
						⤢ Expand
					</button>
				</div>
			)}
		</div>
	)

	const [isCancelling, setIsCancelling] = useState(false)
	const [showCancelDialog, setShowCancelDialog] = useState(false)

	// Badge counts for the admin Approvals tab, so a host sees there's something waiting —
	// and that a card hold is about to lapse — without having to open the tab.
	// Fetched for every host, NOT only when a ticket currently requires approval: that was
	// circular — with the flag switched off the bookings were never loaded, so the pending
	// requests that should have kept the tab alive could not be seen.
	const { data: approvalBookings } = useQuery({
		queryKey: ["event-bookings", clonedEvent?._id?.toString()],
		queryFn: async () => (await axios.post("/api/get-bookings", { eventId: clonedEvent?._id })).data || [],
		enabled: (hostCan("guests") || hostCan("approvals")) && !!clonedEvent?._id,
	})
	const pendingApprovalCount = (approvalBookings as any[] | undefined)?.filter((b) => isPendingBooking(b)).length ?? 0
	// Latched: once the host has been shown the tab it stays for the life of the page. Approving
	// the last request on an event whose tickets no longer require approval must not make the
	// panel they are looking at disappear. Unlike the console pages there is no server-side count
	// here — the event page is public, and a host-only badge is no reason to query bookings in the
	// getServerSideProps that every guest goes through — so the tab appears once the fetch lands.
	const sawPendingApprovalsRef = React.useRef(false)
	if (pendingApprovalCount > 0) sawPendingApprovalsRef.current = true
	const showApprovals = showApprovalsSurface(clonedEvent as any, sawPendingApprovalsRef.current ? 1 : 0)
	const expiringHoldCount = (approvalBookings as any[] | undefined)?.filter((b) => {
		const remaining = holdTimeRemaining(b)
		return isPendingBooking(b) && remaining !== null && remaining > 0 && remaining < 48 * 60 * 60 * 1000
	}).length ?? 0

	// Opens the confirm dialog, after checking there is actually something to cancel.
	const requestCancelBooking = () => {
		// Not logged in → push to login with callback
		if (!session) {
			toast({ title: "Please log in to cancel your booking", status: "info" })
			const cb = typeof window !== "undefined" ? window.location.pathname + window.location.search : "/"
			router.push(`/login?_cb=${encodeURIComponent(cb)}`)
			return
		}

		// Logged in but no matching booking
		if (!myBooking?.bookingRef) {
			toast({
				title: "No active booking found",
				description:
					"If you booked as a guest, use the cancel link in your confirmation email.",
				status: "warning",
			})
			return
		}

		if (!myBooking.canCancel) {
			toast({ title: myBooking.cancelBlockedReason || "This booking can no longer be cancelled.", status: "warning" })
			return
		}

		setShowCancelDialog(true)
	}

	const handleCancelBooking = async () => {
		if (!myBooking?.bookingRef) return

		setIsCancelling(true)
		try {
			const res = await axios.post("/api/bookings/cancel", { bookingRef: myBooking.bookingRef })
			if (res.data?.status) {
				toast({ title: "Booking cancelled", status: "success" })
				setShowCancelDialog(false)
				await refetchMyBooking()
			} else {
				toast({ title: res.data?.message || "Cancel failed", status: "error" })
			}
		} catch (e: any) {
			toast({ title: e?.response?.data?.message || "Cancel failed", status: "error" })
		} finally {
			setIsCancelling(false)
		}
	}

	useEffect(() => {
		if (typeof window !== "undefined") {
			// Base share URL for the top share/QR buttons, without the view/scrollTo params.
			const url = new URL(window.location.href);
			url.searchParams.delete("view");
			url.searchParams.delete("scrollTo");
			setShareUrl(url.toString());

			// Auto focus on discussion section only if scroll parameter is present
			if (router.query.view === "feed" || router.query.scrollTo === "feed") {
				setTimeout(() => {
					const discussionBoard = document.getElementById("discussion-board");
					if (discussionBoard) {
						discussionBoard.scrollIntoView({ behavior: "smooth" });
					}
				}, 1000);
			}
			if (router.query.view === "discussion") {
				setIsChatExpanded(true)
				// Once per page visit — this effect re-runs when the query changes.
				if (!linkVisitTrackedRef.current) {
					linkVisitTrackedRef.current = true
					trackDiscussion(DISCUSSION_LINK_VISIT, { via: router.query.via === DISCUSSION_QR_PARAM.via ? "qr" : "link" })
				}
				trackChatOpen("link")
				setTimeout(() => {
					document.getElementById("discussion-chat")?.scrollIntoView({ behavior: "smooth" })
				}, 1000)
			}
		}
	}, [router.query.view, router.query.scrollTo])

	// Share the URL only (no title/description) so mobile native share matches
	// desktop behaviour — copying the bare event link, not the description text.
	const sharer = useWebShare({
		url: shareUrl,
	})

	const { formattedDate, formattedTime } = useMemo(() => {
		if (!shownEvent?.startsOn) return { formattedDate: "", formattedTime: "" }

		try {
			const userTimeZone = getEventZone(shownEvent?.timezone)
			const date = dayjs.utc(shownEvent.startsOn).tz(userTimeZone)

			const formattedDate = date.format("MMMM DD, YYYY")
			const formattedTime = shownEvent?.hasStartTime !== false ? date.format("hh:mm A") : ""

			return { formattedDate, formattedTime }
		} catch (error) {
			console.error("Error formatting date:", error)
			return { formattedDate: "", formattedTime: "" }
		}
	}, [shownEvent?.startsOn, shownEvent?.timezone, shownEvent?.hasStartTime])

	/**
	 * Ticket editing, inline. The list, the reordering and the dialog are the manage form's own
	 * components, so the two screens cannot disagree about what a ticket is.
	 *
	 * Nothing is written until Save: the draft list is local, and only then does it go to the
	 * tickets endpoint, which preserves each ticket's id and Stripe price.
	 */
	const TicketsInlineEditor = () => (
		<div className="max-w-4xl mx-auto bg-[#5656561e] border border-[#434343] rounded-2xl shadow-2xl overflow-hidden mt-8" id="event-tickets">
			<div className="p-4 sm:p-8">
				{/* No edit control here: this editor only mounts when tickets are ALREADY being
				    edited, and `SectionEditControls` returns null for the section it is in — so the
				    one that used to sit here could never render. The way in is the "Edit tickets"
				    button further down the page. */}
				<Box mb={4}>
					<h2 className="text-xl sm:text-2xl font-bold">Tickets</h2>
					<p className="text-[#bbbbbb] text-sm">Drag to reorder — the order here is the order guests see.</p>
				</Box>

				<SortableTicketList
					items={draftTickets.map((t, i) => String(t.id || i))}
					onReorder={(from: number, to: number) =>
						setDraftTickets((prev) => {
							const arr = [...prev]
							const [moved] = arr.splice(from, 1)
							arr.splice(to, 0, moved)
							return arr
						})
					}
				>
					{draftTickets.map((ticket, index) => (
						<SortableTicketItem key={ticket.id || index} id={String(ticket.id || index)}>
							<Flex align="center" justify="space-between" gap={3} pl="10">
								<Box minW={0}>
									<Flex align="center" gap={2}>
										<Text color="white" fontWeight="600">{ticket.title}</Text>
										{ticketApprovalFlag(shownEvent as any, ticket as any) && (
											<Badge colorScheme="orange">Approval</Badge>
										)}
									</Flex>
									<Text color="#9C9C9C" fontSize="sm">
										{isBidOnlyTicket(ticket as any)
											? `Bid only${bidSuggestedValue(ticket as any) !== null ? ` · suggested $${bidSuggestedValue(ticket as any)}${(ticket as any).bidShowSuggested === false ? " (hidden)" : ""}` : ""}`
											: `$${ticket.price}${isBidTicket(ticket as any) ? " · takes bids" : ""}`}
									</Text>
								</Box>
								<Flex gap={2} flexShrink={0}>
									<button
										type="button"
										onClick={() => { setTicketEditIndex(index); setTempTicket(ticket); setTicketModalOpen(true) }}
										className="border border-[#434343] py-1 px-3 text-xs rounded-lg hover:border-white"
									>
										Edit
									</button>
									<button
										type="button"
										onClick={() => setDraftTickets((prev) => prev.filter((_, i) => i !== index))}
										className="border border-[#434343] text-red-300 py-1 px-3 text-xs rounded-lg hover:border-red-400"
									>
										Delete
									</button>
								</Flex>
							</Flex>
						</SortableTicketItem>
					))}
				</SortableTicketList>

				{draftTickets.length === 0 && (
					<Text color="#9C9C9C" fontSize="sm" mt={3}>No tickets yet.</Text>
				)}

				<button
					type="button"
					onClick={() => {
						setTicketEditIndex(null)
						setTempTicket({ id: "", title: "", description: "", price: 0 })
						setTicketModalOpen(true)
					}}
					className="mt-4 border border-dashed border-[#666] w-full py-2 text-sm rounded-lg hover:bg-[#1C1F24]"
				>
					+ Add ticket
				</button>

				<Text fontSize="xs" color="#8a8a8a" mt={3}>
					Changing a price creates a new Stripe price. Existing bookings keep the price they were sold at.
				</Text>

				<InlineEditActions section="tickets" />
			</div>
		</div>
	)

	/**
	 * The pencil beside a thing the host can edit. It opens ONLY that thing's fields.
	 *
	 * A pencil rather than the word "Edit" (CEO, 2026-10-01: "just add a pen next to it and let
	 * the user edit it simple"). `label` still renders when given, for the places where a bare
	 * icon would be ambiguous.
	 */
	const SectionEditControls = ({ section, label, title = "Edit" }: { section: EditSection; label?: string; title?: string }) => {
		if (!hostCan(section === "tickets" ? "tickets" : "details") || editingSection === section) return null
		return (
			<button
				type="button"
				aria-label={title}
				title={title}
				onClick={() => {
					// Opening another section while one is mid-edit would silently drop that work.
					if (editingSection && !window.confirm("Discard the changes you're making to the other section?")) return
					startEventEdit(section)
				}}
				className={`border border-[#F79432] text-[#F79432] rounded-lg hover:bg-[#F79432] hover:text-black transition-colors flex-shrink-0 inline-flex items-center gap-1.5 ${label ? "py-1 px-3 text-xs" : "p-1.5"}`}
			>
				<PencilIcon className="w-3.5 h-3.5" />
				{label}
			</button>
		)
	}

	/**
	 * Save / Cancel for ONE section, rendered directly beneath that section's fields. The ONLY
	 * save on this page (2026-10-02).
	 *
	 * There used to be a floating bar at the bottom of the window as well, from when one "Edit"
	 * opened the whole event and a Save pinned to a heading would scroll out of reach. Splitting
	 * the editor per section removed that reason, and keeping both left two Update buttons for
	 * one save — the duplication the CEO objected to in the first place.
	 *
	 * The bar's "Nothing is visible to guests until you save" came with it: it is the one thing
	 * the bar said that nothing else does, and it is reassurance worth keeping at the moment of
	 * saving. Tickets are exempt — that panel already carries its own Stripe-price note.
	 */
	const InlineEditActions = ({ section }: { section: EditSection }) => {
		if (editingSection !== section) return null
		return (
			<div className="mt-4 flex flex-wrap items-center gap-x-3 gap-y-2">
				<button
					type="button"
					onClick={() => saveEventEdits(section)}
					disabled={savingEdits}
					className="bg-[#F79432] text-black font-bold py-2 px-5 text-sm rounded-lg hover:bg-[#e58220] disabled:opacity-50"
				>
					{savingEdits ? "Saving…" : saveLabelFor(section)}
				</button>
				<button
					type="button"
					onClick={cancelEventEdit}
					disabled={savingEdits}
					className="border border-[#434343] py-2 px-4 text-sm rounded-lg hover:border-white disabled:opacity-50"
				>
					Cancel
				</button>
				{section !== "tickets" && (
					<span className="text-xs text-[#8a8a8a]">Nothing is visible to guests until you save.</span>
				)}
			</div>
		)
	}

	// Add error boundary for event data - only show if event is truly invalid
	if (!isValidEvent || !clonedEvent) {
		return (
			<div className="min-h-screen bg-gradient-to-br from-purple-900 to-indigo-900 py-8 px-4 sm:px-6 lg:px-8">
				<div className="max-w-4xl mx-auto bg-white/90 backdrop-blur-lg rounded-2xl shadow-2xl overflow-hidden transform transition-all">
					<div className="p-6 sm:p-8 text-center">
						<div className="mb-6">
							<svg className="w-16 h-16 mx-auto text-red-500" fill="none" stroke="currentColor" viewBox="0 0 24 24" xmlns="http://www.w3.org/2000/svg">
								<path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M6 18L18 6M6 6l12 12"></path>
							</svg>
						</div>
						<h1 className="text-3xl sm:text-4xl font-bold text-gray-800 mb-4">Event Not Found</h1>
						<p className="text-gray-600 mb-6">We couldn&apos;t find the event you were looking for. Please try again or contact the event organizer for more information.</p>
					</div>
				</div>
			</div>
		)
	}

	// Use the canonical status (start-date driven, timezone-aware, matches the "ENDED" badge
	// in the listing) — not a raw endsOn check, which misses start-only events.
	const isEnded = clonedEvent ? getEventStatus(clonedEvent) === "past" : false

	try {
		return (
			<>
				{previewAsGuest && canManageForReal && (
					<PreviewBanner eventId={String(clonedEvent._id)} slugOrId={clonedEvent.slug || String(clonedEvent._id)} query={router.query} />
				)}
				{/* `pb-32` while editing is gone with the floating save bar it was clearing. */}
				<div className="min-h-screen py-8 px-4 sm:px-6 lg:px-7">
					{announcements.length > 0 && (
						<div className={`${isDatePollActive ? "max-w-6xl" : "max-w-4xl"} mx-auto mb-8 sm:mb-6`}>
							<EventAnnouncementSlider announcements={announcements} />
						</div>
					)}
					<div className={`${isDatePollActive ? "max-w-6xl" : "max-w-4xl"} mx-auto mb-6 flex flex-wrap items-center justify-between gap-3`}>
						<div className="flex items-center gap-3">
							{/* Most traffic to an event page arrives from OUTSIDE Jetzy — email, QR, blast,
							    WhatsApp — into a tab whose history has one entry, where `router.back()`
							    either did nothing or threw the visitor off the site. `goBackOrTo` falls back
							    to their home when there is genuinely nowhere to go back to. */}
							<button
								onClick={() => goBackOrTo(router, homeRouteForRole((session?.user as any)?.role))}
								className="border border-[#434343] py-2 px-3 sm:px-4 text-sm sm:text-base rounded-lg hover:border-white text-white flex items-center gap-2"
							>
								<svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
									<path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 19l-7-7 7-7" />
								</svg>
								Back
							</button>
						</div>
						{/* Up to four buttons here — Back, Manage Event, Manage membership, Logout —
						    which cannot fit 360px in one row. They used to wrap, which stair-stepped
						    three right-aligned buttons down the page above the banner. On mobile they
						    collapse into one menu instead; the desktop row is unchanged. */}
						<div className="hidden sm:flex flex-wrap items-center justify-end gap-2">
							{/* The Edit affordance lives beside each section heading now, not here —
							    one button that opened six unrelated regions at once was the thing being
							    replaced. "Manage Event" stays: it is the way to what the inline editor
							    deliberately doesn't touch. */}
							{canManage && (
								<Link href={`/console/events/${clonedEvent._id}/manage`} className="border border-[#434343] py-2 px-3 sm:px-4 text-sm sm:text-base rounded-lg hover:border-white">
									Manage Event
								</Link>
							)}
							{/* A membership can be bought from this very page, so the way to cancel it
							    has to be reachable from here too — not only from /my-bookings. */}
							{session && isPremiumMember && (
								<button
									type="button"
									onClick={openMembershipDialog}
									className="border py-2 px-3 sm:px-4 text-sm sm:text-base rounded-lg disabled:opacity-50"
									style={{ borderColor: "#F5C518", color: "#F5C518" }}
								>
									{membershipLabel}
								</button>
							)}
							{session ? (
								<button
									data-analytics-ignore=""
									onClick={handleLogout}
									className="border border-[#434343] py-2 px-3 sm:px-4 text-sm sm:text-base rounded-lg hover:border-white text-red-400"
								>
									Logout
								</button>
							) : (
								<Link
									href={`/login?_cb=${encodeURIComponent(router.asPath)}`}
									className="border border-[#434343] py-2 px-3 sm:px-4 text-sm sm:text-base rounded-lg hover:border-white"
								>
									Login
								</Link>
							)}
						</div>

						{/* Mobile: one entry point. Logged out there is only ever one action, so it
						    stays a plain button rather than a menu holding a single item. */}
						<div className="sm:hidden">
							{session ? (
								<Menu placement="bottom-end">
									<MenuButton
										as={IconButton}
										aria-label="Account menu"
										icon={<Icon as={FiMoreHorizontal} boxSize={5} />}
										variant="outline"
										borderColor="#434343"
										color="white"
										borderRadius="lg"
										_hover={{ borderColor: "white", bg: "transparent" }}
										_active={{ bg: "transparent" }}
									/>
									<MenuList bg="#1E1E1E" borderColor="#434343" minW="200px" py={1}>
										{canManage && (
											<MenuItem as={Link} href={`/console/events/${clonedEvent._id}/manage`} bg="#1E1E1E" color="white" _hover={{ bg: "#2B2B2B" }} _focus={{ bg: "#2B2B2B" }}>
												Manage Event
											</MenuItem>
										)}
										{isPremiumMember && (
											<MenuItem onClick={openMembershipDialog} bg="#1E1E1E" color="#F5C518" _hover={{ bg: "#2B2B2B" }} _focus={{ bg: "#2B2B2B" }}>
												{membershipLabel}
											</MenuItem>
										)}
										{/* LOGOUT-SAFETY RULE (CLAUDE.md): the click tracker must not see this. */}
										<MenuItem data-analytics-ignore="" onClick={handleLogout} bg="#1E1E1E" color="red.300" _hover={{ bg: "#2B2B2B" }} _focus={{ bg: "#2B2B2B" }}>
											Logout
										</MenuItem>
									</MenuList>
								</Menu>
							) : (
								<Link
									href={`/login?_cb=${encodeURIComponent(router.asPath)}`}
									className="border border-[#434343] py-2 px-4 text-sm rounded-lg hover:border-white"
								>
									Login
								</Link>
							)}
						</div>
					</div>
					<div className={`${isDatePollActive ? "max-w-6xl mx-auto flex flex-col lg:flex-row lg:gap-6 lg:items-start" : "max-w-4xl mx-auto"}`}>
					{/* The LEFT COLUMN — everything on the page except the date-poll sidebar.
					    It used to hold only the event card, with the admin panel, tickets, albums
					    and discussion following AFTER the flex row and reserving a right gutter with
					    `lg:pr-[384px]`. That made the row exactly as tall as the taller of the card
					    and the sidebar, so a short description left a band of empty space above the
					    tickets — visible to anyone without the admin panel to fill it, which is why
					    it showed up first in `?preview=1`.
					    `contents` when there is no poll: the wrapper then has no layout effect at
					    all and the ordinary page renders exactly as it did. */}
					<div className={isDatePollActive ? "flex-1 min-w-0" : "contents"}>
					<div className="bg-[#4a49491e] border border-[#434343] backdrop-blur-lg rounded-2xl shadow-2xl overflow-hidden transform transition-all">
						{/* Banner Media (images + videos combined) */}
						<div className="relative p-3">
							{editingSection === "media" ? (
								<div className="rounded-xl border border-[#2a2a2a] bg-[#181818] p-4">
									<Heading size="md" color="white" mb={4}>Banner &amp; benefits</Heading>
									{/* Same component, same props, same handler names as the manage form's
									    Event Media box — including that deleting an IMAGE is immediate. */}
									<MediaUploadSection
										uploadedImages={draftImages}
										uploadedVideos={draftVideos}
										onImageChange={handleEventImageUpload}
										onVideoChange={handleEventVideoUpload}
										isUploadingImage={isUploadingImage}
										isUploadingVideo={isUploadingVideo}
										imageUploadProgress={imageUploadProgress}
										videoUploadProgress={videoUploadProgress}
										handleImageDelete={handleEventImageDelete}
										handleVideoDelete={handleEventVideoDelete}
										mediaOrder={draftMediaOrder}
										onReorder={setDraftMediaOrder}
										maxItems={allowedMediaCount(hasAdminRole, draftImages.length + draftVideos.length)}
									/>
									{/* Said out loud because it contradicts the Cancel button beside it:
									    an image delete is written immediately, exactly as in Manage Event. */}
									<p className="text-xs text-[#E9A23B] mt-3">
										Removing a photo takes effect straight away — Cancel won&apos;t bring it back. Everything else waits for Save.
									</p>

									<div className="mt-5">
										<BenefitsField value={draftBenefits} onChange={setDraftBenefits} />
									</div>
									<InlineEditActions section="media" />
								</div>
							) : (
							<>
							{/* Pencil over the banner. `z-20` clears the media itself; the benefits chips
							    and the Premium ribbon already own the TOP-LEFT corner of this box, so this
							    sits top-right where nothing else does. */}
							{hostCan("details") && (
								<div className="absolute top-6 right-6 z-20">
									<SectionEditControls section="media" title="Edit banner and benefits" />
								</div>
							)}
							{/* `bannerRef` scopes the slide handlers and the audio rule to this carousel —
							    they used to query every <video> on the page. */}
							<div ref={bannerRef}>
							{(() => {
								const allMedia = shownMedia
								if (allMedia.length > 1) {
									return (
										<Slider {...sliderSettings}>
											{allMedia.map((media, idx) => renderMedia(media, idx, idx))}
										</Slider>
									)
								} else if (allMedia.length === 1) {
									return renderMedia(allMedia[0], undefined, 0)
								} else {
									return (
										<div className="w-full h-52 md:h-[335px] bg-gray-800 flex items-center justify-center rounded-xl">
											<p className="text-gray-400">No image available</p>
										</div>
									)
								}
							})()}
							</div>

							{/* Premium tag + Benefits overlay share ONE top-left column — two absolutes
							    at the same corner would sit on top of each other. The tag leads,
							    benefits follow underneath.
							    The benefits are in this column from `md` up ONLY. A phone's banner is
							    208px tall and the tag plus six chips stack to ~300px, so there they
							    buried the artwork and ran down over the title; they render as a
							    wrapping row under the banner instead (below). The tag stays here at
							    every width — it is one chip. */}
							{(!!clonedEvent?.premiumEvent || benefitList.length > 0) && (
								<div className={`absolute top-6 left-6 z-20 flex-col gap-2 max-w-[80%] ${clonedEvent?.premiumEvent ? "flex" : "hidden md:flex"}`}>
									{!!clonedEvent?.premiumEvent && (
										<div>
											<PremiumEventBadge className="px-4 py-2 text-sm shadow-xl" />
										</div>
									)}
									{benefitList.map((benefit, index) => (
										<div
											key={index}
											className="hidden md:block bg-[#F79432] backdrop-blur-md border border-white/20 rounded-lg px-4 py-2 text-black text-sm font-bold shadow-xl transform transition-all duration-300 hover:scale-105"
											style={{
												animation: `fadeInUp 0.5s ease-out forwards ${index * 0.1}s`,
												opacity: 0,
												transform: "translateY(10px)",
											}}
										>
											{benefit}
										</div>
									))}
								</div>
							)}
							{/* Phones: the same benefits, under the banner. `px-1` lines the row up with
							    the title below (this box pads 12px, the content section 16px). */}
							{benefitList.length > 0 && (
								<div className="md:hidden flex flex-wrap gap-1.5 mt-3 px-1">
									{benefitList.map((benefit, index) => (
										<span
											key={index}
											className="bg-[#F79432] rounded-full px-2.5 py-1 text-black text-xs font-bold max-w-full [overflow-wrap:anywhere]"
										>
											{benefit}
										</span>
									))}
								</div>
							)}
							<style jsx>{`
								@keyframes fadeInUp {
									to {
										opacity: 1;
										transform: translateY(0);
									}
								}
							`}</style>
							</>
							)}
						</div>

						{/* Content Section */}
						<div className="p-4 sm:p-8">
							{/* Title block, then the actions beneath it — stacked at EVERY width (2026-10-01).
							    It used to become a row at `sm`, which made the title a shrink-to-fit column
							    next to a `flex-shrink-0` button group: the buttons reserved their width on
							    every line, not just the first, so a long title wrapped inside ~530px of an
							    832px card and left dead space to the right of every line after the first.
							    Titles now hold up to 150 non-whitespace characters, so that cost real lines.
							    Stacking gives the title the full width and resolves it in fewer.

							    Mobile is unchanged by construction — it was already `flex-col` there, and the
							    CTA keeps `flex-1` so it stays a full-width tap target on a phone.

							    Left-aligned: the title was centred while the date and location lines under it
							    are icon-led and wrap, so a long venue produced ragged centred text under a
							    centred heading. */}
							<div className="flex flex-col mb-2 gap-4 sm:gap-6">
								{/* Full width in both modes now that nothing sits beside it. This used to be
								    `sm:w-auto`, a shrink-to-fit basis that also made the details EDITOR render as
								    a narrow strip on desktop; stacking fixes both with one rule. `min-w-0` stays —
								    it is what lets a 150-character word wrap instead of setting the card's width. */}
								<div className="text-left min-w-0 w-full">
									{editingSection === "title" ? (
										// Same field as the manage form's Event title. The cap lives in
										// `@/lib/event-title` — 150 characters that are not whitespace — so the
										// two screens cannot disagree about what a host is allowed to type.
										<>
										<InputGroup>
											<Input
												value={draftName}
												onChange={(e) => setDraftName(clampEventTitle(e.target.value))}
												placeholder="Event title"
												className={roboto.className}
												bg="#090C10"
												color="white"
												fontSize="14px"
												h="48px"
												border="1px solid #343536"
												_focus={{ borderColor: "#343536", boxShadow: "none" }}
												// Raw backstop only; `clampEventTitle` enforces the real rule. 500 is what
												// `/api/events/[eventId]/details` accepts, which is where Save posts this name.
												maxLength={EVENT_TITLE_RAW_LIMIT}
												// The counter is an `InputLeftElement` pushed to the right with
												// `left="auto" right="3"`. Chakra does not know that: seeing a LEFT element
												// on a real `<Input>`, `InputGroup` injects `paddingStart: var(--input-height)`
												// (40px) to clear an element that is not there, leaving a dead gutter before
												// the first character. `pl` is a different key from `paddingStart` and is
												// spread after it, so this is what overrides it. The two console forms pass
												// `<Field as={Input}>`, whose `type.id` is not "Input", so Chakra skips the
												// injection there and they never had the gutter.
												pl="16px"
												pr="60px"
											/>
											<InputLeftElement h="48px" w="auto" right="3" left="auto" pointerEvents="none" fontSize="xs" color={isEventTitleOverLimit(draftName) ? "#F79432" : "gray.500"}>
												{eventTitleCounter(draftName)}
											</InputLeftElement>
										</InputGroup>
										<p className="text-xs text-[#9C9C9C] mt-1">{EVENT_TITLE_LIMIT_HINT}</p>
										<InlineEditActions section="title" />
										</>
									) : (
										<>
											{/* Two lines on a phone so the date, location and Get Tickets stay on the first
											    screen; full title from `sm` up, where it simply grows downward. `line-clamp-none`
											    resets `display`/`overflow`, so the desktop rendering is what it was before. */}
											{/* The pencil is a flex sibling of the heading, not inside it — a button nested
											    in a heading that also clamps would be clipped with the text. `items-start`
											    keeps it on the first line of a title that wraps. */}
											<div className="flex items-start gap-2">
												<h2
													ref={titleRef}
													className={`min-w-0 flex-1 text-2xl sm:text-3xl font-bold break-words [overflow-wrap:anywhere] ${titleExpanded ? "" : "line-clamp-2 sm:line-clamp-none"}`}
												>
													{stripHtml(shownName)}
												</h2>
												<span className="mt-1.5"><SectionEditControls section="title" title="Edit title" /></span>
											</div>
											{titleClamped && (
												// `sm:hidden` on top of the measurement: resizing phone -> desktop while expanded
												// skips the re-measure, and without this the button would linger on a title that is
												// no longer clamped.
												<button
													type="button"
													onClick={() => setTitleExpanded((v) => !v)}
													aria-expanded={titleExpanded}
													className="sm:hidden mt-1 text-sm font-semibold text-jetzy underline underline-offset-2"
												>
													{titleExpanded ? "Show less" : "… more"}
												</button>
											)}
										</>
									)}
									{editingSection === "schedule" && (
										<Box mt={4} mb={2} bg="#15181C" border="1px solid #343536" borderRadius="10px" p={4}>
											<Heading size="md" color="white" mb={4}>When &amp; where</Heading>
											{/* Time zone — same control and same class as the manage form. */}
											<Text className={roboto.className} color="#FFFFFF" fontSize="12px" mb={2}>Time zone</Text>
											<Box position="relative" mb={4}>
												<TimezoneSelect
													className={tzFieldCls}
													value={draftTimezone}
													onChange={(tz: string) => setDraftTimezone(tz)}
												/>
												<ChevronDownIcon className="w-5 h-5 text-gray-400 absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none" />
											</Box>

											{/* A poll and fixed dates are mutually exclusive, and the poll (with
											    its votes) is edited in Manage Event — so the dates are read-only
											    here rather than silently ignored on save. */}
											{draftPollActive ? (
												<Text fontSize="xs" color="orange.400" mb={4}>
													The date poll below decides this event&apos;s dates, so the fixed dates are off.
												</Text>
											) : (
												<Flex direction="column" gap={3} mb={4}>
													<Flex gap={3} flexWrap={{ base: "wrap", md: "nowrap" }}>
														<Box position="relative" flex="1" minW="140px">
															<CalendarDaysIcon className="w-5 h-5 text-gray-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none z-10" />
															<DatePicker className={dtFieldCls} onChange={(date: string) => setDraftStartDate(date)} placeholder="Start Date" defaultDate={draftStartDate} />
														</Box>
														<Box position="relative" flex="1" minW="120px">
															<ClockIcon className="w-5 h-5 text-gray-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none z-10" />
															<TimePicker className={dtFieldCls} onChange={(time: string) => setDraftStartTime(time)} placeholder="Start Time" defaultValue={draftStartTime} />
														</Box>
													</Flex>
													<Flex gap={3} flexWrap={{ base: "wrap", md: "nowrap" }}>
														<Box position="relative" flex="1" minW="140px">
															<CalendarDaysIcon className="w-5 h-5 text-gray-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none z-10" />
															<DatePicker className={dtFieldCls} onChange={(date: string) => setDraftEndDate(date)} placeholder="End Date" defaultDate={draftEndDate} />
														</Box>
														<Box position="relative" flex="1" minW="120px">
															<ClockIcon className="w-5 h-5 text-gray-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none z-10" />
															<TimePicker className={dtFieldCls} onChange={(time: string) => setDraftEndTime(time)} placeholder="End Time" defaultValue={draftEndTime} />
														</Box>
													</Flex>
												</Flex>
											)}

											{/* Google Places, the same component the manage form uses — picking a
											    place keeps the venue name and the coordinates together. */}
											<Text className={roboto.className} color="#FFFFFF" fontSize="12px" mb={2}>Location</Text>
											<Box mb={4}>
												<EventLocationField
													value={draftLocation}
													onTextChange={(text) => {
														setDraftLocation(text)
														// Typed by hand → the Google pick is dropped (CEO, 2026-10-01).
														// The guest gets the host's words, and the host's own link if
														// they pasted one, never a map link resolved for a place that
														// has been typed over.
														setDraftVenueName("")
														setDraftCoords({ latitude: null, longitude: null, placeId: null })
													}}
													onPick={(picked: PlaceSelection) => {
														setDraftLocation(picked.location)
														setDraftVenueName(picked.venueName)
														setDraftCoords({ latitude: picked.latitude, longitude: picked.longitude, placeId: picked.placeId })
													}}
													id="inline-location"
												/>
												{/* Pick from the dropdown OR type it yourself — typing is not
												    second-class, it just means no map link of our own goes out. */}
												<Flex justify="space-between" gap={2} mt={1}>
													<Text fontSize="xs" color="gray.500">
														Pick a place for a map link in the ticket email, or type the address and your own directions. Any link you paste stays clickable.
													</Text>
													<Text fontSize="xs" color={withinWordLimit(draftLocation, EVENT_LOCATION_WORD_LIMIT) ? "gray.500" : "red.300"} whiteSpace="nowrap">
														{wordCounter(draftLocation, EVENT_LOCATION_WORD_LIMIT)}
													</Text>
												</Flex>
											</Box>

											<Text className={roboto.className} color="#FFFFFF" fontSize="12px" mb={2}>
												Entrance <span style={{ color: "#868686" }}>(optional)</span>
											</Text>
											{/* A textarea, not an input: 150 WORDS of arrival directions now, with a map
											    link often pasted into the middle of them. */}
											<Textarea
												value={draftEntrance}
												onChange={(e) => setDraftEntrance(e.target.value)}
												placeholder="e.g. Entrance is from Central Park South, 59th St and 6th Avenue. Map: https://..."
												maxLength={EVENT_ENTRANCE_LIMIT}
												rows={3}
												className={roboto.className}
												bg="#090C10"
												color="white"
												fontSize="14px"
												border="1px solid #343536"
												_focus={{ borderColor: "#343536", boxShadow: "none" }}
											/>
											<Flex justify="space-between" gap={2} mt={1}>
												<Text fontSize="xs" color="gray.500">
													Sent in the ticket confirmation email and shown on the booking confirmation page, just below the venue. Not shown on the event page. Any link you paste stays clickable.
												</Text>
												<Text fontSize="xs" color={withinWordLimit(draftEntrance, EVENT_ENTRANCE_WORD_LIMIT) ? "gray.500" : "red.300"} whiteSpace="nowrap">
													{wordCounter(draftEntrance, EVENT_ENTRANCE_WORD_LIMIT)}
												</Text>
											</Flex>
											<InlineEditActions section="schedule" />

										</Box>
									)}

									{/* `items-start` + a non-shrinking icon: a wrapping date or venue used to
									    squash the icon to a sliver and vertically centre it against two
									    lines of text. */}
									{/* Hidden while the schedule editor is open. These two lines used to render in BOTH
									    states, so the host saw the date and the venue restated as plain text directly
									    beneath the inputs editing them — and they read from `shownEvent`, the SAVED event,
									    so they showed the OLD value beside the new one and never updated as the host typed.
									    That is the "so many boxes" in the CEO's screenshot. */}
									{editingSection !== "schedule" && (
									<div className="flex items-start gap-2">
									<div className="min-w-0 flex-1">
									<p className="text-sm sm:text-base mt-4 sm:mt-5 flex items-start gap-x-2 text-[#bbbbbb] break-words">
										<span className="flex-shrink-0 mt-0.5"><DateTimeSVG /></span>
										{!shownEvent?.startsOn && !shownEvent?.endsOn && shownEvent?.datePoll?.isActive
											? "Date to be decided (Polling)"
											: shownEvent?.startsOn
											? `${formattedDate}${formattedTime ? `, ${formattedTime}` : ""} ${normalizeTimezone(shownEvent?.timezone)}`
											: "Date to be decided"}
									</p>
									<p className="text-sm sm:text-base mt-1 flex items-start gap-x-2 text-[#bbbbbb] break-words">
										{!canSeeLocation ? (
											<span className="break-words [overflow-wrap:anywhere]">
												📍 Location will be disclosed after registration
											</span>
										) : (
											<>
												<span className="flex-shrink-0 mt-0.5"><LocationSVG /></span>
												{/* The host may have typed their own map link into the address — it is
												    the one thing they want clicked, so it is a link here too, exactly as
												    it is in the ticket email. The rest stays plain text. */}
												<span className="break-words [overflow-wrap:anywhere]">
													{/* No venue set is a supported state, not a fault — `location` is optional
													    on create. Without this the line was a map pin with nothing beside it.
													    Mirrors the date line's "Date to be decided" directly above. */}
													<LinkedText text={disclosedLocation || LOCATION_TBA} />
												</span>
											</>
										)}
									</p>
									</div>
									{/* One pencil for the date, the time zone, the venue and the entrance — they are one
									    "When & where" panel, and a pencil per line would be four buttons for one box. */}
									<span className="mt-4 sm:mt-5"><SectionEditControls section="schedule" title="Edit date and location" /></span>
									</div>
									)}
								</div>

								{/* Icon buttons stay in a row; the CTAs take the remaining width on a
								    phone so the primary action is a full-size tap target instead of a
								    pill squeezed between icons. From `sm` the group is right-aligned under
								    the title — `sm:w-auto`/`flex-shrink-0`/`sm:items-end` were all about
								    sitting BESIDE the title and mean nothing now that it sits below it. */}
								<div className="w-full flex items-center gap-2 sm:gap-x-3 sm:justify-end flex-wrap">
									{canManage && (
										<button
											onClick={onQRModalOpen}
											className="bg-[#333333] border-[#474747] font-bold text-gray-700 p-2.5 whitespace-nowrap rounded-full transition-all hover:bg-[#444]"
											title="Show Event QR Code"
										>
											<QrCodeIconOutline className="w-5 h-5 sm:w-6 sm:h-6 text-white inline-block" />
										</button>
									)}
									<button onClick={() => sharer.share()} aria-label="Share event" className="bg-[#333333] border-[#474747] font-bold text-gray-700 p-2.5 whitespace-nowrap rounded-full transition-all hover:bg-[#444]">
										<ShareIcon className="w-5 h-5 sm:w-6 sm:h-6 text-white inline-block" />
									</button>
									{/* The Invite Friends button was removed from this row (2026-09-02).
									    The modal below and its `onInviteModalOpen` handler are kept intact,
									    so restoring it is putting this button back — nothing else. */}

									{/* Hidden once the event has ended (host/admin keep it for reference). */}
									{(!isEnded || canManage) && (
										<a
											role="button"
											href="#event-tickets"
											className="flex-1 min-w-[130px] text-center sm:flex-none bg-[#F79432] text-black font-bold px-6 py-3 whitespace-nowrap rounded-full transition-all transform hover:scale-105 shadow-lg text-sm"
										>
											Get Tickets
										</a>
									)}
									{/* Only shown when the viewer actually has a cancellable booking — the
									    API decides that, including the event-start cutoff. */}
									{myBooking?.canCancel && !isEnded && (
										<button
											onClick={requestCancelBooking}
											disabled={isCancelling}
											className="w-full sm:w-auto bg-[#7C1D1D] text-white font-bold px-6 py-3 whitespace-nowrap rounded-full transition-all transform hover:scale-105 shadow-lg text-sm disabled:opacity-60 disabled:cursor-not-allowed"
										>
											{isCancelling ? "Cancelling..." : "Cancel Booking"}
										</button>
									)}
								</div>
							</div>

							{/* Full-width teaser + description below the header row */}
							<div className="mt-5">
								{isDatePollActive && (
									<DatePollTeaser event={clonedEvent} onOpenPoll={onPollModalOpen} />
								)}
								{hostedBy.length > 0 && (
									<div className="mb-5 pb-5 border-b border-[#2a2e34]">
										<div className="flex items-center justify-between gap-2 mb-3">
											<h3 className="text-sm sm:text-base font-semibold">Hosted By</h3>
											{canEditHostedBy && (
												<Link
													href={`/console/events/${clonedEvent._id}/manage?tab=co-hosts`}
													aria-label="Edit who is shown as hosting"
													title="Edit who is shown as hosting"
													className="border border-[#F79432] text-[#F79432] rounded-lg hover:bg-[#F79432] hover:text-black transition-colors flex-shrink-0 inline-flex items-center p-1.5"
												>
													<PencilIcon className="w-3.5 h-3.5" />
												</Link>
											)}
										</div>
										<div className="flex flex-wrap items-center gap-x-6 gap-y-3 rounded-xl border border-[#2a2e34] bg-[#15181C] px-4 py-3">
											{hostedBy.map((h, i) => (
												<div key={`${h.name}-${i}`} className="flex items-center gap-2.5 min-w-0">
													{h.image ? (
														// eslint-disable-next-line @next/next/no-img-element
														<img src={h.image} alt="" className="w-8 h-8 rounded-full object-cover flex-shrink-0 bg-[#2a2e34]" />
													) : (
														<span className="w-8 h-8 rounded-full flex-shrink-0 bg-[#F79432] text-black text-sm font-bold inline-flex items-center justify-center">
															{h.name.charAt(0).toUpperCase()}
														</span>
													)}
													<span className="text-sm text-white truncate max-w-[200px]" title={h.name}>{h.name}</span>
												</div>
											))}
										</div>
									</div>
								)}
								{(editingSection === "description" || editingSection === "options") ? (
									<>
										{editingSection === "description" && (<>
										<Heading size="md" color="white" mb={3}>Description</Heading>
										{/* The same editor as the manage form, so both screens read and write
										    the same HTML. A plain textarea here would have flattened markup a
										    host wrote in the console. `EventDescription` below already
										    sanitises and renders that HTML for guests. */}
										<RichTextEditor value={draftDesc} onChange={setDraftDesc} placeholder="Add Description" />
										<p className={`text-xs mt-1 text-right ${isEventDescOverLimit(draftDesc) ? "text-red-300" : "text-[#8a8a8a]"}`}>
											{isEventDescOverLimit(draftDesc) && `${EVENT_FIELD_MESSAGES.descOverWithFormatting} `}
											{eventDescCounter(stripHtml(draftDesc || ""))}
										</p>
										<InlineEditActions section="description" />
										</>)}

										{/* Options, the date poll and interests are one screen to the host, so they
										    share a section and one Save. They used to be nested inside the DESCRIPTION
										    editor, which is why editing a description also opened eight toggles and a
										    poll builder — part of the "so many boxes" the CEO reported. */}
										{editingSection === "options" && (<>
										<Box bg="#15181C" border="1px solid #343536" borderRadius="10px" p={{ base: 4, md: 6 }} mt={5}>
											<Heading size="md" color="white" mb={4}>Event Options</Heading>
											<Flex direction="column" gap={4}>
												<Flex align="center" justify="space-between" gap={4}>
													<Box>
														<Text color="white" fontWeight={500}>Privacy</Text>
														<Text fontSize="12px" color="#868686">Who can view and join this event</Text>
														{/* Becoming public re-opens admin review, which takes the event off
														    the public list until it is approved. Said here rather than
														    discovered afterwards. */}
														{draftPrivacy === "public" && shownEvent?.privacy === "private" && (
															<Text fontSize="12px" color="#E9A23B" mt={1} maxW="420px">
																Making this public sends it back for admin review, and it won&apos;t appear in the events list until approved.
															</Text>
														)}
													</Box>
													<select
														value={draftPrivacy}
														onChange={(e) => setDraftPrivacy(e.target.value === "private" ? "private" : "public")}
														className="bg-[#090C10] block w-[110px] h-10 rounded-md border border-[#2A2D31] text-white text-sm px-2"
													>
														<option value="private">Private</option>
														<option value="public">Public</option>
													</select>
												</Flex>
												{/* Event-wide Capacity was REMOVED from this editor. Capacity is set PER
												    TICKET now — "Quantity Available" in the ticket editor, which this page
												    also opens. A non-zero `event.capacity` left on an existing event is still
												    honoured as an overall ceiling by `src/lib/ticket-availability.ts`, so
												    nothing became unlimited; nothing new sets it. */}
												<Flex align="center" justify="space-between" gap={4}>
													<Box>
														<Text color="white" fontWeight={500}>Require Approval</Text>
														<Text fontSize="12px" color="#868686" maxW="420px" lineHeight="140%">
															Default for tickets that don&apos;t set their own. Paid tickets authorize the card at checkout and are only charged when you approve.
														</Text>
													</Box>
													<Switch colorScheme="orange" isChecked={draftRequireApproval} onChange={(e) => setDraftRequireApproval(e.target.checked)} />
												</Flex>
												<Flex align="center" justify="space-between" gap={4}>
													<Box>
														<Text color="white" fontWeight={500}>Disclose Location After Booking</Text>
														<Text fontSize="12px" color="#868686">Attendees see location only in booking email</Text>
													</Box>
													<Switch colorScheme="orange" isChecked={draftLocationDisclosed} onChange={(e) => setDraftLocationDisclosed(e.target.checked)} />
												</Flex>
												<Flex align="center" justify="space-between" gap={4}>
													<Box>
														<Text color="white" fontWeight={500}>Show on Mobile</Text>
														<Text fontSize="12px" color="#868686">Display this event in the Jetzy mobile app</Text>
													</Box>
													<Switch colorScheme="orange" isChecked={draftShowOnMobile} onChange={(e) => setDraftShowOnMobile(e.target.checked)} />
												</Flex>
												{/* Same toggle as both event forms — a curation tag that badges and
												    filters the event. Nothing to do with the retired member-discount
												    "Premium Event", or with the per-ticket Jetzy Premium bundle.
												    ADMIN-ONLY: the tag is Jetzy's curation, not the host's to award. */}
												{isAdmin && (
												<Flex align="center" justify="space-between" gap={4}>
													<Box>
														<Text color="white" fontWeight={500}>Premium Event</Text>
														<Text fontSize="12px" color="#868686" maxW="420px" lineHeight="140%">
															Shows a Premium badge on the listing and this page, and makes the event findable under the Premium filter. Changes no pricing or membership.
														</Text>
													</Box>
													<Switch colorScheme="orange" isChecked={draftPremiumEvent} onChange={(e) => setDraftPremiumEvent(e.target.checked)} />
												</Flex>
												)}
												{/* Draft/published is a workflow, not an edit — publishing from the
												    public page would be a surprising place to do it. */}
												<Text fontSize="xs" color="#8a8a8a">
													Draft / published status is in Manage Event.
												</Text>
											</Flex>
										</Box>

										<Box bg="#15181C" border="1px solid #343536" borderRadius="10px" p={{ base: 4, md: 6 }} mt={4}>
											<Flex align="center" justify="space-between" gap={4} mb={draftPollActive ? 4 : 0}>
												<Box>
													<Heading size="md" color="white">Date Poll</Heading>
													<Text fontSize="12px" color="#868686" mt={1}>
														Let attendees vote on a date instead of fixing one.
													</Text>
												</Box>
												<Switch
													colorScheme="orange"
													isChecked={draftPollActive}
													onChange={(e) => {
														const next = e.target.checked
														setDraftPollActive(next)
														// A poll and fixed dates are mutually exclusive — the poll IS the
														// date. Clearing them here is what manage does on the same toggle.
														if (next) {
															setDraftStartDate("")
															setDraftStartTime("")
															setDraftEndDate("")
															setDraftEndTime("")
														}
													}}
												/>
											</Flex>

											{draftPollActive && (
												<>
													<Text className={roboto.className} color="#FFFFFF" fontSize="12px" mb={2}>Question (optional)</Text>
													<Input
														value={draftPollQuestion}
														onChange={(e) => setDraftPollQuestion(e.target.value)}
														placeholder="e.g. Which date suits you best?"
														maxLength={DATE_POLL_QUESTION_LIMIT}
														className={roboto.className}
														bg="#090C10"
														color="white"
														fontSize="14px"
														h="48px"
														border="1px solid #343536"
														_focus={{ borderColor: "#343536", boxShadow: "none" }}
														mb={4}
													/>

													{draftPollOptions.map((opt, idx) => (
														<Flex key={opt.id} align="center" justify="space-between" bg="#2B2B2B" rounded="md" px="3" py="2" mb="2" border="1px solid #464646">
															<Box minW={0}>
																<Text fontSize="sm" fontWeight="bold" color="white">{opt.date} {opt.time}</Text>
																{opt.label && <Text fontSize="xs" color="gray.400">{opt.label}</Text>}
															</Box>
															<button
																type="button"
																onClick={() => setDraftPollOptions((prev) => prev.filter((_, i) => i !== idx))}
																className="text-red-400 text-xs px-2 py-1 rounded hover:bg-[#3A3A3A] flex-shrink-0"
															>
																Remove
															</button>
														</Flex>
													))}

													{draftPollOptions.length === 0 && (
														<Text fontSize="xs" color="#8a8a8a" mb={2}>
															No dates yet — add at least one, or turn the poll off.
														</Text>
													)}

													{/* Added inline rather than behind a modal: a modal to type one date
													    is a lot of ceremony inside an editor the host is already in. */}
													<Flex gap={2} mt={3} wrap="wrap" align="center">
														<Box position="relative" flex="1" minW="140px">
															<CalendarDaysIcon className="w-5 h-5 text-gray-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none z-10" />
															<DatePicker key={`poll-date-${draftPollOptions.length}`} className={dtFieldCls} onChange={(d: string) => setNewPollDate(d)} defaultDate={newPollDate} placeholder="Date" />
														</Box>
														<Box position="relative" flex="1" minW="120px">
															<ClockIcon className="w-5 h-5 text-gray-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none z-10" />
															<TimePicker key={`poll-time-${draftPollOptions.length}`} className={dtFieldCls} onChange={(t: string) => setNewPollTime(t)} defaultValue={newPollTime} placeholder="Time" />
														</Box>
														<Input
															value={newPollLabel}
															onChange={(e) => setNewPollLabel(e.target.value)}
															placeholder="Label (optional)"
															maxLength={DATE_POLL_OPTION_LABEL_LIMIT}
															className={roboto.className}
															bg="#090C10"
															color="white"
															fontSize="14px"
															h="48px"
															border="1px solid #343536"
															_focus={{ borderColor: "#343536", boxShadow: "none" }}
															flex="1"
															minW="140px"
														/>
														<button
															type="button"
															onClick={() => {
																if (!newPollDate) {
																	toast({ title: "Pick a date first", status: "warning", duration: 2500, isClosable: true })
																	return
																}
																// A fresh id: the server keys votes off it, so a new option
																// correctly starts with none.
																setDraftPollOptions((prev) => [
																	...prev,
																	{ id: uniqueId(10), date: newPollDate, time: newPollTime, label: newPollLabel },
																])
																setNewPollDate("")
																setNewPollTime("")
																setNewPollLabel("")
															}}
															className="border border-dashed border-[#666] px-4 h-[48px] text-sm rounded-md hover:bg-[#1C1F24] flex-shrink-0"
														>
															+ Add date
														</button>
													</Flex>

													<Text fontSize="xs" color="#8a8a8a" mt={3}>
														Votes already cast are kept — only a date you remove loses its votes.
													</Text>

													<Flex align="center" justify="space-between" gap={3} mt={4}>
														<Box>
															<Text className={roboto.className} color="white" fontWeight={500} fontSize="14px">Allow others to add poll options</Text>
															<Text className={roboto.className} fontSize="12px" color="#868686" mt={1}>Guests can suggest another date for everyone to vote on</Text>
														</Box>
														{/* Absent = allowed — the mobile app's rule (`src/lib/date-poll.ts`). */}
														<Switch colorScheme="orange" isChecked={draftPollGuestOptions !== false} onChange={(e) => setDraftPollGuestOptions(e.target.checked)} />
													</Flex>
												</>
											)}
										</Box>

										<Box bg="#15181C" border="1px solid #343536" borderRadius="10px" p={{ base: 4, md: 6 }} mt={4}>
											{/* The same selector the manage form uses, `bare` and all. */}
											<InterestsSelector bare selected={draftInterests} onChange={setDraftInterests} />
										</Box>
										<InlineEditActions section="options" />
										</>)}
									</>
								) : isEnded ? (
									<>
										{/* The Edit control is a SIBLING of the collapse toggle, never inside
										    it — a button nested in a button is invalid and swallows the click. */}
										<div className="flex items-center gap-2">
											<button
												type="button"
												onClick={() => setEndedDescOpen((v) => !v)}
												aria-expanded={endedDescOpen}
												className="flex flex-1 items-center justify-between gap-2 text-left"
											>
												<h3 className="text-sm sm:text-base font-semibold">Description</h3>
												{endedDescOpen ? <FiChevronUp className="text-[#9C9C9C]" /> : <FiChevronDown className="text-[#9C9C9C]" />}
											</button>
											<SectionEditControls section="description" title="Edit description" />
										</div>
										{endedDescOpen && <EventDescription description={shownDesc} />}
									</>
								) : (
									<>
										<div className="flex items-center justify-between gap-2">
											<h3 className="text-sm sm:text-base font-semibold">Description</h3>
											<SectionEditControls section="description" title="Edit description" />
										</div>
										<EventDescription description={shownDesc} />
									</>
								)}

								{/* The one thing with no guest-facing representation to hang a pencil on:
								    privacy, approval, the date poll and interests are settings, not content,
								    so a host would have had nowhere to click. This strip is the anchor, and
								    it states the current values so the pencil is worth pressing. Host only —
								    `canManage` is already suppressed under `?preview=1`. */}
								{hostCan("details") && !editingSection && (
									<div className="mt-5 flex items-start gap-2 rounded-lg border border-[#2a2e34] bg-[#15181C] px-3 py-2.5">
										<div className="min-w-0 flex-1">
											<p className="text-xs font-semibold text-white">Event options</p>
											<p className="text-xs text-[#8a8a8a] break-words">
												{[
													shownEvent?.privacy === "private" ? "Private" : "Public",
													shownEvent?.requireApproval ? "Approval required" : null,
													shownEvent?.locationDisclosedAfterBooking ? "Address after booking" : null,
													shownEvent?.premiumEvent ? "Premium" : null,
													shownEvent?.datePoll?.isActive ? "Date poll on" : null,
												]
													.filter(Boolean)
													.join(" · ")}
											</p>
										</div>
										<SectionEditControls section="options" title="Edit event options" />
									</div>
								)}
							</div>
						</div>
					</div>

					{hostCan("guests") && clonedEvent?._id && !editingSection && (
						<div className={`${isDatePollActive ? "" : "max-w-4xl mx-auto"} mt-8`}>
							{/* Admin Tabs */}
							<div className="bg-[#5656561e] border border-[#434343] rounded-2xl shadow-2xl overflow-hidden">
								{/* Section header toggle */}
								<button
									onClick={() => setIsManageListsOpen((v) => !v)}
									className="w-full flex items-center justify-between px-6 py-4 text-left font-semibold text-white hover:bg-[#434343] transition-colors"
									aria-expanded={isManageListsOpen}
								>
									<span>Bookings & Waiting List</span>
									<Icon as={isManageListsOpen ? FiChevronUp : FiChevronDown} color="white" boxSize={5} />
								</button>

								{isManageListsOpen && (
									<>
										{/* Tab Headers */}
										<div className="flex border-y border-[#434343]">
											<button
												onClick={() => setActiveTab("bookings")}
												className={`flex-1 px-2 py-3 md:px-6 md:py-4 text-center md:text-left text-sm md:text-base whitespace-nowrap font-semibold transition-colors ${activeTab === "bookings" ? "bg-[#F79432] text-black" : "text-white hover:bg-[#434343]"}`}
											>
												Bookings
											</button>
											<button
												onClick={() => setActiveTab("waiting-list")}
												className={`flex-1 px-2 py-3 md:px-6 md:py-4 text-center md:text-left text-sm md:text-base whitespace-nowrap font-semibold transition-colors ${activeTab === "waiting-list" ? "bg-[#F79432] text-black" : "text-white hover:bg-[#434343]"}`}
											>
												Waiting List
											</button>
											{showApprovals && (
												<button
													onClick={() => setActiveTab("approvals")}
													className={`flex-1 px-2 py-3 md:px-6 md:py-4 text-center md:text-left text-sm md:text-base whitespace-nowrap font-semibold transition-colors flex items-center justify-center md:justify-start gap-1.5 md:gap-2 ${activeTab === "approvals" ? "bg-[#F79432] text-black" : "text-white hover:bg-[#434343]"}`}
												>
													Approvals
													{pendingApprovalCount > 0 && (
														<span className={`text-xs font-bold rounded-full px-2 py-0.5 ${activeTab === "approvals" ? "bg-black text-[#F79432]" : "bg-[#F79432] text-black"}`}>
															{pendingApprovalCount}
														</span>
													)}
													{expiringHoldCount > 0 && (
														<span className="text-xs font-bold rounded-full px-2 py-0.5 bg-red-500 text-white" title="Card hold(s) expiring within 48 hours">
															!
														</span>
													)}
												</button>
											)}
										</div>

										{/* Tab Content */}
										<div className="p-4 md:p-6">
											{activeTab === "bookings" && <EventBookings eventId={clonedEvent._id.toString()} eventName={clonedEvent.name} canManage={canManage} eventTickets={clonedEvent.tickets as any} />}
											{activeTab === "waiting-list" && <EventWaitingList eventId={clonedEvent._id.toString()} eventName={clonedEvent.name} />}
											{/* `surfaceBg` is what the frozen Actions/Guest columns paint themselves
											    with so the scrolling columns don't show through. This panel is a
											    translucent grey over the dark page rather than a flat colour, so this
											    is the composite it resolves to. */}
											{activeTab === "approvals" && showApprovals && <ApprovalRequests eventId={clonedEvent._id.toString()} event={clonedEvent} surfaceBg="#1A1A1A" />}
										</div>
									</>
								)}
							</div>
						</div>
					)}

					<div>
					{hostCan("guests") && clonedEvent?._id && !editingSection && <GuestsList eventId={clonedEvent._id.toString()} />}

					{/* Tickets are hidden once the event has ended, except for host/admin — and for
					    them it collapses, since nothing is on sale any more. */}
					{clonedEvent && !isEnded && !editingEventDetails && (
						editingSection === "tickets" ? (
							<TicketsInlineEditor />
						) : (
							<EventTicketsComponent
								// Remounted by key after a save: the component seeds its ticket state
								// once, so a mutated prop alone would leave the host looking at the
								// rows they just changed.
								key={ticketsRenderKey}
								event={shownEvent as IEvent}
								canManage={hostCan("tickets")}
								onEditTicket={openTicketEditor}
								onEditTickets={() => {
									if (editingSection && !window.confirm("Discard the changes you're making to the other section?")) return
									startEventEdit("tickets")
								}}
							/>
						)
					)}
					{clonedEvent && isEnded && hostCan("tickets") && (
						<div className={isDatePollActive ? "mt-8" : "max-w-4xl mx-auto mt-8"}>
							{/* An ended event's tickets are still editable — prices and names get
							    corrected after the fact, and the host shouldn't have to go to
							    Manage Event for that. The Edit control is a SIBLING of the collapse
							    toggle, never inside it: a button within a button is invalid and
							    swallows the click. */}
							<div className="flex items-center gap-2">
								<button
									type="button"
									onClick={() => setEndedTicketsOpen((v) => !v)}
									aria-expanded={endedTicketsOpen}
									className="flex flex-1 items-center justify-between gap-2 rounded-2xl border border-[#434343] bg-[#5656561e] px-4 py-3 text-left"
								>
									<span className="text-sm sm:text-base font-semibold">Tickets</span>
									{endedTicketsOpen ? <FiChevronUp className="text-[#9C9C9C]" /> : <FiChevronDown className="text-[#9C9C9C]" />}
								</button>
								{editingSection !== "tickets" && (
									<button
										type="button"
										onClick={() => {
											if (editingSection && !window.confirm("Discard the changes you're making to the other section?")) return
											// Opening the editor opens the panel with it — editing a list
											// the host can't see would be its own small trap.
											setEndedTicketsOpen(true)
											startEventEdit("tickets")
										}}
										className="border border-[#F79432] text-[#F79432] py-1 px-3 text-xs rounded-lg hover:bg-[#F79432] hover:text-black transition-colors flex-shrink-0"
									>
										Edit tickets
									</button>
								)}
							</div>
							{/* The component carries its own `mt-8`, which would leave a gap between
							    the toggle and the panel it opens. */}
							{endedTicketsOpen && (
								<div className="[&>div]:!mt-2">
									{editingSection === "tickets" ? (
										<TicketsInlineEditor />
									) : (
										<EventTicketsComponent
											key={ticketsRenderKey}
											event={shownEvent as IEvent}
										/>
									)}
								</div>
							)}
						</div>
					)}

					{clonedEvent?._id && !editingSection && (
						<div className={isDatePollActive ? "" : "max-w-4xl mx-auto"}>
							{/* Once the event is over the photos are why anyone is still here, so the
							    album CARDS get bigger. The section keeps its normal width — widening
							    that just left small cards adrift in a wide box. */}
							<EventAlbums
								eventId={clonedEvent._id.toString()}
								eventSlug={clonedEvent.slug}
								eventName={stripHtml(shownName)}
								canManage={hostCan("albums")}
								largeCards={isEnded}
							/>
						</div>
					)}

					{clonedEvent?._id && !editingSection && (
						<div id="discussion-section" className={`${isDatePollActive ? "" : "max-w-4xl mx-auto"} mt-8`}>
							<div className="bg-[#4a49491e] border border-[#434343] backdrop-blur-lg rounded-2xl shadow-2xl overflow-hidden mt-8">
							<Box mt={4} px={4}>
								{/* Discussion/Chat Section */}
								<Box id="discussion-chat" mb={10}>
									{isChatLoginOpen && <LoginModal isOpen onClose={() => setIsChatLoginOpen(false)} />}
									<Flex justify="space-between" align="center" mb={4} pl={2}>
										<Box
											cursor="pointer"
											onClick={() => {
												if (!isChatExpanded) trackChatOpen("click")
												setIsChatExpanded((v) => !v)
											}}
											role="button"
											aria-expanded={isChatExpanded}
											aria-controls="discussion-chat-body"
										>
											<Flex align="center" gap={2}>
												<Heading size="md" color="white">Discussion</Heading>
												<Icon as={isChatExpanded ? FiChevronUp : FiChevronDown} color="white" boxSize={5} />
											</Flex>
											<Text color="#bbbbbb" fontSize="sm" mt={1}>
												Chat with other attendees.
											</Text>
										</Box>
										{canManage && (
											<Flex gap={3}>
												<Button
													size="sm"
													leftIcon={<FiShare2 />}
													bg="whiteAlpha.100"
													color="white"
													_hover={{ bg: "whiteAlpha.200" }}
													borderRadius="full"
													onClick={() => {
														const discussionUrl = `${window.location.origin}${window.location.pathname}?view=discussion`
														navigator.clipboard.writeText(discussionUrl)
														trackDiscussion(CHAT_LINK_SHARED)
														toast({ title: "Discussion Link Copied!", description: "Share this link to bring users directly to the discussion.", status: "success", duration: 2000, isClosable: true })
													}}
												>
													Share Chat
												</Button>
												<IconButton
													aria-label="Show Chat QR Code"
													icon={<Icon as={QrCodeIconOutline} />}
													size="sm"
													bg="whiteAlpha.100"
													color="white"
													_hover={{ bg: "whiteAlpha.200" }}
													borderRadius="full"
													onClick={() => {
														trackDiscussion(CHAT_QR_OPENED)
														onDiscussionQRModalOpen()
													}}
												/>
											</Flex>
										)}
									</Flex>
									{session ? (
										// Keep the chat iframe mounted even when collapsed so it can load and
										// report its message state (jetzychat-state) to auto-expand this dropdown.
										// Hidden via CSS, not unmounted.
										<Box id="discussion-chat-body" display={isChatExpanded ? "block" : "none"}>
											<JetzyChatIntegration
												eventId={clonedEvent._id.toString()}
												eventName={stripHtml(shownName)}
												onHasMessages={() => setIsChatExpanded(true)}
											/>
										</Box>
									) : (
										isChatExpanded && (
											<Box id="discussion-chat-body" p={8} textAlign="center" bg="#2b2b2b" borderRadius="lg" border="1px solid" borderColor="#434343">
												<Text fontSize="lg" fontWeight="bold" color="white" mb={2}>
													Login Required
												</Text>
												<Text color="#bbbbbb" mb={4}>
													Please login to access the discussion.
												</Text>
												<Button
													onClick={() => setIsChatLoginOpen(true)}
													bg="#F79432"
													color="black"
													_hover={{ bg: "#e58220" }}
												>
													Login
												</Button>
											</Box>
										)
									)}
								</Box>

							</Box>
							</div>

							{/* Feed Section (Formerly DiscussionBoard) */}
							<Box id="discussion-board">
								<DiscussionBoard eventId={clonedEvent._id.toString()} canManage={canManage} />
							</Box>
						</div>
					)}
					</div>
					</div>

					{/* The sidebar is the flex row's SECOND child, beside the whole left column
					    rather than beside the card alone — which is what lets `sticky` actually
					    travel: a sticky element only moves within its own container, and its
					    container used to end at the bottom of the card. */}
					{isDatePollActive && (
						<div className="hidden lg:block w-[360px] flex-shrink-0 sticky top-8 self-start">
							<DatePollSidebar event={clonedEvent} isAdmin={isAdmin} />
						</div>
					)}
					</div>
				</div>

			<TicketEditorModal
				isOpen={ticketModalOpen}
				onClose={() => {
					setTicketModalOpen(false)
					setDirectTicketSave(false)
				}}
				isSaving={directTicketSave && savingEdits}
				ticket={tempTicket}
				onTicketChange={setTempTicket}
				isEditing={ticketEditIndex !== null}
				eventRequireApproval={!!shownEvent?.requireApproval}
				canManageMemberships={isAdmin}
				onSave={(normalised: TicketData) => {
					// Opened from a ticket card: write it now.
					if (directTicketSave && ticketEditIndex !== null) {
						const list = [...draftTickets]
						list[ticketEditIndex] = normalised
						setDraftTickets(list)
						saveTicketDirect(list)
						return
					}
					setDraftTickets((prev) => {
						if (ticketEditIndex !== null) {
							const arr = [...prev]
							arr[ticketEditIndex] = normalised
							return arr
						}
						return [...prev, { ...normalised, id: uniqueId(10) }]
					})
					setTicketModalOpen(false)
				}}
			/>

			{/* Banner media opened large. Video plays unmuted here: it is only ever reached by a
			    click, and that click is the gesture the autoplay policy requires. */}
			<MediaLightbox
				media={shownMedia}
				index={lightboxIndex}
				onClose={() => setLightboxIndex(null)}
				onIndexChange={setLightboxIndex}
				title={stripHtml(shownName)}
			/>

			{clonedEvent?.name && <EventCheckoutModel event={stripHtml(shownName)} eventData={clonedEvent} />}

			{/* Buy Premium, or manage what you already have — one dialog, opened from the
			    membership entry in both menus on this page. */}
			{membershipDialog}

			{/* Cancelling is irreversible and, for a paid booking, costs the guest their
			    money — so it goes through the shared warning dialog, never window.confirm. */}
			<CancelBookingDialog
				isOpen={showCancelDialog}
				onClose={() => setShowCancelDialog(false)}
				onConfirm={handleCancelBooking}
				isLoading={isCancelling}
				eventName={stripHtml(clonedEvent?.name || "")}
				moneyState={(myBooking?.moneyState || "free") as MoneyState}
				amount={Number(myBooking?.moneyAmount || 0)}
				memberships={bookingMemberships((myBooking as any)?.payment) as any}
			/>
	
				{/* QR Code Modal for Event */}
				{canManage && (
					<QRCodeModal
						isOpen={isQRModalOpen}
						onClose={onQRModalClose}
						url={shareUrl}
						title={`${stripHtml(shownName)}`}
					/>
				)}

				{/* QR Code Modal for Discussion/Chat */}
				{canManage && (
					<QRCodeModal
						isOpen={isDiscussionQRModalOpen}
						onClose={onDiscussionQRModalClose}
						url={`${typeof window !== 'undefined' ? window.location.origin : ''}${router.asPath.split('?')[0]}?view=discussion&via=${DISCUSSION_QR_PARAM.via}`}
						title="Event Discussion"
					/>
				)}
				{/* Invite Friends Modal */}
				{/* Mobile Date Poll Modal */}
				{isDatePollActive && (
					<Modal isOpen={isPollModalOpen} onClose={onPollModalClose} isCentered size="lg" blockScrollOnMount={false}>
						<ModalOverlay />
						<ModalContent bg="#1a1c20" color="white" borderRadius="2xl" border="1px solid #333" mx={3}>
							<ModalHeader fontSize="md" pb={0}>Event Date Poll</ModalHeader>
							<ModalCloseButton />
							<ModalBody pb={6} px={4}>
								<DatePollSidebar event={clonedEvent} isAdmin={isAdmin} />
							</ModalBody>
						</ModalContent>
					</Modal>
				)}
				<Modal
		isOpen={isInviteModalOpen}
		onClose={() => { onInviteModalClose(); setInviteSearch(""); setInviteResults([]); setSelectedInvitees([]); setInviteMessage("") }}
		isCentered
		size="md"
		blockScrollOnMount={false}
	>
					<ModalOverlay />
					<ModalContent bg="#1E1E1E" color="white">
						<ModalHeader>Invite Friends</ModalHeader>
						<ModalCloseButton />
						<ModalBody>
							{/* Search input */}
							<FormControl mb={3}>
								<FormLabel fontSize="sm" color="gray.400">Search by name or email</FormLabel>
								<Input
									placeholder="Type a name or email..."
									bg="#090C10"
									border="1px solid #444"
									value={inviteSearch}
									onChange={(e) => setInviteSearch(e.target.value)}
								/>
							</FormControl>
							{/* Search results */}
							{isSearching && <Text fontSize="sm" color="gray.500" mb={2}>Searching...</Text>}
							{!isSearching && inviteSearch.trim().length >= 2 && (
								<Box bg="#090C10" border="1px solid #444" rounded="md" mb={3} maxH="220px" overflowY="auto">
									{inviteResults.map((u) => {
										const alreadySelected = selectedInvitees.some((s) => s._id === u._id)
										return (
											<Flex
												key={u._id}
												align="center"
												justify="space-between"
												px={3}
												py={2}
												_hover={{ bg: "#1C1F24" }}
												cursor="pointer"
												onClick={() => {
													if (!alreadySelected) {
														setSelectedInvitees((prev) => [...prev, u])
													}
													setInviteSearch("")
													setInviteResults([])
												}}
											>
												<Flex align="center" gap={2}>
													{u.image
														? <img src={u.image} alt="" className="w-7 h-7 rounded-full object-cover" />
														: <Box w="28px" h="28px" rounded="full" bg="#F79432" display="flex" alignItems="center" justifyContent="center" fontSize="xs" fontWeight="bold" color="black">{u.firstName[0]}{u.lastName[0]}</Box>
													}
													<Box>
														<Text fontSize="sm">{u.firstName} {u.lastName}</Text>
														<Text fontSize="xs" color="gray.500">{u.email}</Text>
													</Box>
												</Flex>
												{alreadySelected && <Text fontSize="xs" color="green.400">Added</Text>}
											</Flex>
										)
									})}
									{/* Email fallback: always show if typed value looks like an email */}
									{/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(inviteSearch.trim()) &&
										!selectedInvitees.some((s) => s.email === inviteSearch.trim()) && (
										<Flex
											align="center"
											gap={2}
											px={3}
											py={2}
											_hover={{ bg: "#1C1F24" }}
											cursor="pointer"
											borderTop={inviteResults.length > 0 ? "1px solid #333" : undefined}
											onClick={() => {
												const email = inviteSearch.trim()
												setSelectedInvitees((prev) => [...prev, { _id: email, firstName: email, lastName: "", email }])
												setInviteSearch("")
												setInviteResults([])
											}}
										>
											<Box w="28px" h="28px" rounded="full" bg="#333" display="flex" alignItems="center" justifyContent="center" fontSize="lg" color="#F79432">+</Box>
											<Box>
												<Text fontSize="sm" color="#F79432">Invite <strong>{inviteSearch.trim()}</strong></Text>
												<Text fontSize="xs" color="gray.500">Send invite directly to this email</Text>
											</Box>
										</Flex>
									)}
									{inviteResults.length === 0 && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(inviteSearch.trim()) && (
										<Text fontSize="sm" color="gray.500" px={3} py={2}>No users found. Enter a full email address to invite directly.</Text>
									)}
								</Box>
							)}
							{/* Selected users chips */}
							{selectedInvitees.length > 0 && (
								<Box mb={3}>
									<Text fontSize="xs" color="gray.400" mb={1}>Selected ({selectedInvitees.length})</Text>
									<Flex flexWrap="wrap" gap={2}>
										{selectedInvitees.map((u) => (
											<Flex key={u._id} align="center" gap={1} bg="#2B2B2B" px={2} py={1} rounded="full" fontSize="xs">
												<Text>{u.lastName ? `${u.firstName} ${u.lastName}` : u.email}</Text>
												<Box as="button" color="gray.400" _hover={{ color: "red.400" }} onClick={() => setSelectedInvitees((prev) => prev.filter((s) => s._id !== u._id))}>&times;</Box>
											</Flex>
										))}
									</Flex>
								</Box>
							)}
							{/* Optional message */}
							<FormControl mb={2}>
								<FormLabel fontSize="sm" color="gray.400">Personal message (optional)</FormLabel>
								<Textarea
									placeholder="Hey, join me at this event!"
									bg="#090C10"
									border="1px solid #444"
									rows={3}
									value={inviteMessage}
									onChange={(e) => setInviteMessage(e.target.value)}
								/>
							</FormControl>
						</ModalBody>
						<ModalFooter gap={3}>
							<Button
								bg="#F79432"
								color="black"
								isDisabled={selectedInvitees.length === 0}
								isLoading={isSendingInvite}
								onClick={async () => {
									if (selectedInvitees.length === 0) return
									setIsSendingInvite(true)
									try {
										await axios.post("/api/send-invites", {
											emails: selectedInvitees.map((u) => u.email),
											eventId: clonedEvent._id,
											eventLink: shareUrl,
											subject: `You're invited to ${stripHtml(shownName)}`,
											message: inviteMessage || `Join me at ${stripHtml(shownName)}!`,
										})
										toast({ title: "Invitations sent!", status: "success", duration: 3000, isClosable: true })
										setSelectedInvitees([])
										setInviteMessage("")
										onInviteModalClose()
									} catch {
										toast({ title: "Failed to send invitations", status: "error", duration: 3000, isClosable: true })
									} finally {
										setIsSendingInvite(false)
									}
								}}
							>
								Send Invites ({selectedInvitees.length})
							</Button>
							<Button variant="ghost" color="white" _hover={{ color: "black", bg: "orange" }} onClick={onInviteModalClose}>Cancel</Button>
						</ModalFooter>
					</ModalContent>
				</Modal>
			</>
		)
	} catch (error) {
		console.error("Error in HostedEvents render:", error)
		return (
			<div className="min-h-screen bg-gradient-to-br from-purple-900 to-indigo-900 py-8 px-4 sm:px-6 lg:px-8">
				<div className="max-w-4xl mx-auto bg-white/90 backdrop-blur-lg rounded-2xl shadow-2xl overflow-hidden transform transition-all">
					<div className="p-6 sm:p-8 text-center">
						<div className="mb-6">
							<svg className="w-16 h-16 mx-auto text-red-500" fill="none" stroke="currentColor" viewBox="0 0 24 24" xmlns="http://www.w3.org/2000/svg">
								<path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M6 18L18 6M6 6l12 12"></path>
							</svg>
						</div>
						<h1 className="text-3xl sm:text-4xl font-bold text-gray-800 mb-4">Something went wrong</h1>
						<p className="text-gray-600 mb-6">We encountered an error while loading the event. Please try refreshing the page.</p>
						<button
							onClick={() => window.location.reload()}
							className="mt-6 bg-gradient-to-r from-purple-600 to-indigo-600 text-white px-6 py-3 rounded-full hover:from-purple-700 hover:to-indigo-700 transition-all transform hover:scale-105 shadow-lg"
						>
							Refresh Page
						</button>
					</div>
				</div>
			</div>
		)
	}
}

function CustomArrow(props: { className?: string; onClick?: () => void; children?: React.ReactNode }) {
	const { className, onClick, children } = props
	return (
		<div className={`absolute top-1/2 transform -translate-y-1/2 z-10 cursor-pointer ${className?.includes("slick-next") ? "right-4" : "left-4"}`} onClick={onClick}>
			<div className="p-2 bg-[#00000033] rounded-full w-max backdrop-blur-md">{children}</div>
		</div>
	)
}

function GuestsList({ eventId }: { eventId: string }) {
	const [isOpen, setIsOpen] = React.useState(false)
	const [page, setPage] = React.useState(1)
	const perPage = 10

	const { data: guests, isLoading } = useQuery({
		queryKey: ["eventGuests", eventId],
		queryFn: () => axios.get(`/api/events/guests?eventId=${eventId}`),
	})

	// Every invitation, any status — the endpoint used to return `accepted` only, which on most
	// events is nobody: an app invite sits at `pending`, and an invite emailed from this page
	// links to the event rather than to the accept page, so it can never reach `accepted`.
	const list: {
		_id: string
		name: string
		email?: string
		status?: string
		source?: "email" | "app"
	}[] = Array.isArray(guests?.data?.data) ? guests.data.data : []

	const accepted = list.filter((g) => g?.status === "accepted").length
	const paged = list.slice((page - 1) * perPage, page * perPage)

	// Plain markup rather than Chakra, matching the rest of this panel.
	const statusChip = (status?: string) => {
		const map: Record<string, { label: string; className: string }> = {
			accepted: { label: "Accepted", className: "bg-[#1f3d2b] text-[#6ee7a8] border-[#2f5c41]" },
			declined: { label: "Declined", className: "bg-[#3d1f1f] text-[#f8a3a3] border-[#5c2f2f]" },
			cancelled: { label: "Invite cancelled", className: "bg-[#2f2f2f] text-[#b5b6b7] border-[#454545]" },
			pending: { label: "Invited", className: "bg-[#2a2a3d] text-[#b3b6f8] border-[#3f3f5c]" },
		}
		const chip = map[status || "pending"] || map.pending
		return <span className={`rounded-full border px-2 py-0.5 text-[11px] font-medium ${chip.className}`}>{chip.label}</span>
	}

	return (
		<div className="max-w-4xl mx-auto bg-[#5656561e] border border-[#434343] rounded-2xl shadow-2xl overflow-hidden mt-8">
			<button
				onClick={() => setIsOpen((v) => !v)}
				className="w-full flex items-center justify-between px-6 py-4 text-left font-semibold text-white hover:bg-[#434343] transition-colors"
				aria-expanded={isOpen}
			>
				{/* The count is invitations SENT, with accepted called out separately — one number
				    covering both would have to pick a meaning and would be wrong half the time. */}
				<span>
					Guests{!isLoading ? ` (${list.length})` : ""}
					{!isLoading && list.length > 0 && (
						<span className="ml-2 text-sm font-normal text-gray-400">{accepted} accepted</span>
					)}
				</span>
				<Icon as={isOpen ? FiChevronUp : FiChevronDown} color="white" boxSize={5} />
			</button>

			{isOpen && (
				<div className="px-6 pb-4 border-t border-[#434343] pt-4">
					<ul className="space-y-3">
						{isLoading && <li className="text-gray-400 text-sm">Loading guests...</li>}

						{!isLoading && list.length === 0 && <li className="text-gray-500 italic text-sm">Nobody has been invited to this event yet.</li>}

						{paged.map((guest) => {
							if (!guest) return null
							const initial = (guest.name || guest.email || "?").charAt(0)
							return (
								<li key={guest._id} className="flex items-center justify-between gap-3 bg-[#2a2a2a] border border-[#3a3a3a] rounded-lg px-4 py-3 shadow-sm hover:bg-[#333] transition">
									<div className="flex items-center gap-4 min-w-0">
										<div className="w-9 h-9 shrink-0 rounded-full bg-[#444] flex items-center justify-center text-white font-semibold uppercase">{initial}</div>
										<div className="min-w-0">
											<span className="block text-white font-medium truncate">{guest.name || guest.email || "Unknown Guest"}</span>
											{/* Only when it adds something — repeating the address under itself is noise. */}
											{guest.email && guest.name && <span className="block text-xs text-gray-400 truncate">{guest.email}</span>}
										</div>
									</div>
									<div className="flex items-center gap-2 shrink-0">
										{guest.source === "app" && (
											<span className="rounded-full border border-[#2f4f5c] bg-[#1f333d] px-2 py-0.5 text-[11px] font-medium text-[#8fd8f8]">via app</span>
										)}
										{statusChip(guest.status)}
									</div>
								</li>
							)
						})}
					</ul>

					<Pagination totalItems={list.length} perPageItems={perPage} pageNo={page} onPageChange={setPage} />
				</div>
			)}
		</div>
	)
}
interface TicketInfo {
	ticketId: string
	quantity: number
	_id: string
}

interface Booking {
	_id: string
	bookingRef: string
	tickets: TicketInfo[]
	status: string
	customerName: string
	customerEmail: string
	customerPhone: string
	subTotal: number
	tax: number
	total: number
	createdAt: string
	/** Marketing link that brought this booking in (label attached by the API). Absent = direct. */
	marketingLinkId?: string
	marketingLinkTag?: string
	marketingLinkLabel?: string
	marketingLinkPlatform?: string | null
	/** Absent on free bookings and on anything predating paid approval. */
	payment?: {
		status?: string
		amount?: number
		authExpiresAt?: string
		capturedAt?: string
		lastError?: string
	}
}

/** Status pill for the admin bookings list — must distinguish "money held" from "money taken". */
function BookingStatusPill({ booking }: { booking: Booking }) {
	const paymentStatus = booking.payment?.status
	const amount = booking.payment?.amount

	if (paymentStatus === "authorized" || paymentStatus === "capturing") {
		const expired = booking.payment?.authExpiresAt && new Date(booking.payment.authExpiresAt) < new Date()
		return (
			<span className={`text-xs font-semibold ${expired ? "text-red-400" : "text-amber-400"}`}>
				{expired ? "hold expired" : `pending · $${Number(amount || 0).toFixed(2)} on hold`}
			</span>
		)
	}
	if (paymentStatus === "failed") return <span className="text-xs font-semibold text-red-400">charge failed</span>
	if (paymentStatus === "expired") return <span className="text-xs font-semibold text-red-400">hold expired</span>
	if (paymentStatus === "canceled") return <span className="text-xs font-semibold text-gray-400">{booking.status} · hold released</span>
	if (paymentStatus === "captured") return <span className="text-xs font-semibold text-green-400">{booking.status} · charged</span>

	// Free bookings / legacy rows: pending is not the same as confirmed, so don't paint it green.
	// A dead one is named rather than printed raw — `failed` means the card hold lapsed before
	// the host approved, which is not something a host can read off the word itself.
	const deadKind = deadBookingKind(booking)
	if (deadKind) {
		return (
			<span className={`text-xs font-semibold ${DEAD_BOOKING_COLOR[deadKind] === "gray" ? "text-gray-400" : "text-red-400"}`}>
				{deadBookingLabel(booking)}
			</span>
		)
	}
	const color = booking.status === "pending" ? "text-amber-400" : "text-green-400"
	return <span className={`text-xs font-semibold ${color}`}>{booking.status}</span>
}

function EventBookings({
	eventId,
	eventName,
	canManage,
	eventTickets,
}: {
	eventId: string
	eventName?: string
	canManage?: boolean
	/** The event's ticket types — names (and price / memberships) for the pending-request editor. */
	eventTickets?: any[]
}) {
	const [page, setPage] = React.useState(1)
	const [openId, setOpenId] = React.useState<string | null>(null)
	// One dialog for the panel; the row only names which booking it is about.
	const [cancelTarget, setCancelTarget] = React.useState<Booking | null>(null)
	const [cancelling, setCancelling] = React.useState(false)
	const queryClient = useQueryClient()
	const toast = useToast()
	const perPage = 10

	// Any live booking in this list can be corrected — the name on it and how many tickets it is
	// for — through the same editor as every other screen. Both lists are refreshed: this
	// panel's (`eventBookings`) and the Approvals tab's (`event-bookings`), which are different
	// queries over the same bookings, plus the counters and the check-in figures a confirmed
	// booking's edit moves.
	const requestEditor = useBookingEdit({
		onSettled: () => {
			queryClient.invalidateQueries({ queryKey: ["eventBookings", eventId] })
			queryClient.invalidateQueries({ queryKey: ["event-bookings", eventId] })
			queryClient.invalidateQueries({ queryKey: ["eventTotals", eventId] })
			queryClient.invalidateQueries({ queryKey: ["event-availability", eventId] })
			queryClient.invalidateQueries({ queryKey: ["checkInStats", eventId] })
		},
	})

	const handleCancelBooking = async () => {
		const bookingRef = cancelTarget?.bookingRef
		if (!bookingRef) return
		setCancelling(true)
		try {
			const res = await axios.post("/api/bookings/cancel", { bookingRef })
			if (res.data?.status === false) {
				toast({ title: res.data?.message || "Failed to cancel booking.", status: "error", duration: 6000, isClosable: true })
				return
			}
			queryClient.invalidateQueries({ queryKey: ["eventBookings", eventId] })
			// The Active / Inactive counters at the top of this panel come from the totals
			// query, not from the rows — without this they contradict the row just cancelled.
			queryClient.invalidateQueries({ queryKey: ["eventTotals", eventId] })
			queryClient.invalidateQueries({ queryKey: ["event-availability", eventId] })
			setCancelTarget(null)
			toast({ title: "Booking cancelled.", status: "success", duration: 5000, isClosable: true })
		} catch (err: any) {
			toast({ title: err?.response?.data?.message || "Failed to cancel booking.", status: "error", duration: 6000, isClosable: true })
		} finally {
			setCancelling(false)
		}
	}

	const { data: bookings, isLoading } = useQuery({
		queryKey: ["eventBookings", eventId],
		queryFn: () => axios.get(`/api/events/${eventId}/event-bookings`),
	})

	const { data: totals, isLoading: totalsLoading } = useQuery({
		queryKey: ["eventTotals", eventId],
		queryFn: () => axios.get(`/api/events/${eventId}/totals`),
	})

	const { totalTickets, uniqueCustomers, cancelledTickets, cancelledGuests, pendingTickets, pendingGuests } = React.useMemo(() => {
		if (!totals?.data) return { totalTickets: 0, uniqueCustomers: 0, cancelledTickets: 0, cancelledGuests: 0, pendingTickets: 0, pendingGuests: 0 }

		return {
			totalTickets: totals.data.totalTickets || 0,
			uniqueCustomers: totals.data.uniqueGuests || 0,
			cancelledTickets: totals.data.cancelledTickets || 0,
			cancelledGuests: totals.data.cancelledGuests || 0,
			pendingTickets: totals.data.pendingTickets || 0,
			pendingGuests: totals.data.pendingGuests || 0,
		}
	}, [totals?.data])

	const list: Booking[] = Array.isArray(bookings?.data) ? bookings.data : []
	const paged = list.slice((page - 1) * perPage, page * perPage)

	return (
		<div>
			{/* PHONES: the six figures as a small grid under the title. On one row beside it (the
			    desktop layout below) the labels wrapped into a ragged block. Same numbers, same
			    colours, and the amber / red rows appear under the same conditions. */}
			<div className="md:hidden mb-4">
				<h3 className="text-lg font-semibold text-white">Bookings</h3>
				{!isLoading && !totalsLoading && (
					<div className="mt-3 grid grid-cols-[1fr_auto_auto] gap-x-6 gap-y-2 rounded-lg border border-[#343536] bg-[#15181C] px-4 py-3 text-sm">
						<span />
						<span className="text-right text-xs font-medium uppercase tracking-wide text-[#9C9C9C]">Tickets</span>
						<span className="text-right text-xs font-medium uppercase tracking-wide text-[#9C9C9C]">Customers</span>
						<span className="font-semibold text-white">Active</span>
						<span className="text-right font-semibold text-green-400">{totalTickets}</span>
						<span className="text-right font-semibold text-green-400">{uniqueCustomers}</span>
						{(pendingTickets > 0 || pendingGuests > 0) && (
							<>
								<span className="font-semibold text-white">Pending</span>
								<span className="text-right font-semibold text-amber-400">{pendingTickets}</span>
								<span className="text-right font-semibold text-amber-400">{pendingGuests}</span>
							</>
						)}
						{(cancelledTickets > 0 || cancelledGuests > 0) && (
							<>
								<span className="font-semibold text-white">Inactive</span>
								<span className="text-right font-semibold text-red-400">{cancelledTickets}</span>
								<span className="text-right font-semibold text-red-400">{cancelledGuests}</span>
							</>
						)}
					</div>
				)}
			</div>
			<div className="hidden md:flex items-center justify-between mb-4">
				<h3 className="text-lg font-semibold text-white">Bookings</h3>
				{!isLoading && !totalsLoading && (
					<div className="text-sm text-white">
						<div className="flex flex-col space-y-1">
							<div className="flex space-x-4">
								<span className="font-semibold text-white">Active Tickets:</span>
								<span className="text-green-400">{totalTickets}</span>
								<span className="font-semibold text-white">Active Customers:</span>
								<span className="text-green-400">{uniqueCustomers}</span>
							</div>
							{(pendingTickets > 0 || pendingGuests > 0) && (
								<div className="flex space-x-4">
									<span className="font-semibold text-white">Awaiting Approval:</span>
									<span className="text-amber-400">{pendingTickets}</span>
									<span className="font-semibold text-white">Pending Customers:</span>
									<span className="text-amber-400">{pendingGuests}</span>
								</div>
							)}
							{(cancelledTickets > 0 || cancelledGuests > 0) && (
								<div className="flex space-x-4">
									<span className="font-semibold text-white">Inactive Tickets:</span>
									<span className="text-red-400">{cancelledTickets}</span>
									<span className="font-semibold text-white">Inactive Customers:</span>
									<span className="text-red-400">{cancelledGuests}</span>
								</div>
							)}
						</div>
					</div>
				)}
			</div>

			{isLoading && <p className="text-gray-300">Loading bookings...</p>}

			{!isLoading && list.length === 0 && <p className="text-gray-300">No bookings found for this event.</p>}

			{!isLoading &&
				paged.map((booking: Booking) => {
					const isOpen = openId === booking._id
					// Rejected and expired rows are just as dead as cancelled ones and were
					// rendering at full opacity beside live bookings.
					const cancelled = isCancelledBooking(booking)
					// Authorized funds are not collected funds — never render them as plain revenue.
					const onHold = booking.payment?.status === "authorized" || booking.payment?.status === "capturing" || booking.payment?.status === "failed"
					const bookingDiscount = describeDiscount(booking as any)
					// Memberships sold with the ticket. `booking.total` is the TICKET; the card was
					// charged ticket + the first period of each of these, so without them the panel
					// shows a $90 total above a $110 charge and never says where the $20 came from.
					const bookingMembershipRows = bookingMemberships(booking.payment as any)
					// What a pending request WILL be approved for. Same rows, same order, as
					// `booking.tickets` — only the quantity differs once a host has edited it down.
					const planned = plannedTickets(booking as any)
					const adjusted = isRequestAdjusted(booking as any)
					return (
						<div key={booking._id} className={`border-b border-[#434343] last:border-b-0 ${cancelled ? "opacity-60" : ""}`}>
							<button
								type="button"
								onClick={() => setOpenId(isOpen ? null : booking._id)}
								className="w-full flex items-center justify-between gap-2 md:gap-4 py-4 text-left"
								aria-expanded={isOpen}
							>
								<div className="min-w-0">
									<p className="text-sm font-semibold text-white truncate">{booking.customerName}</p>
									<p className="text-xs text-[#bbbbbb] mt-0.5 truncate">Ref: {booking.bookingRef}</p>
									{bookingMarketingSource(booking) && (
										<div className="mt-1">
											<MarketingSourceTag booking={booking} />
										</div>
									)}
									<div className="mt-1 md:hidden">
										<BookingStatusPill booking={booking} />
									</div>
								</div>
								<div className="flex items-center gap-2 md:gap-4 flex-shrink-0">
									<div className="hidden md:contents">
										<BookingStatusPill booking={booking} />
									</div>
									<span className={`text-sm font-semibold ${onHold ? "text-amber-400" : "text-white"}`}>${booking.total}</span>
									<Icon as={isOpen ? FiChevronUp : FiChevronDown} color="white" boxSize={5} />
								</div>
							</button>

							{isOpen && (
								<div className="pb-4">
									<p className="text-sm text-[#bbbbbb]">
										<span className="font-semibold text-white">Email:</span> {booking.customerEmail}
									</p>
									<p className="text-sm text-[#bbbbbb] mt-1">
										<span className="font-semibold text-white">Phone:</span> {booking.customerPhone}
									</p>
									<p className="text-sm text-[#bbbbbb] mt-1">
										<span className="font-semibold text-white">Created:</span> {new Date(booking.createdAt).toLocaleString()}
									</p>
									<p className="text-sm text-[#bbbbbb] mt-1">
										<span className="font-semibold text-white">Source:</span>{" "}
										{bookingMarketingSource(booking)?.label ? `Marketing link — ${bookingMarketingSource(booking)!.label}` : "Direct (no marketing link)"}
									</p>

									<div className="mt-3">
										<p className="font-semibold text-white text-sm">Tickets:</p>
										{booking.tickets.length > 0 ? (
											<ul className="list-disc pl-5 mt-1 text-[#bbbbbb] text-sm">
												{booking.tickets.map((ticket, i) => {
													const quantity = planned[i]?.quantity ?? ticket.quantity
													return (
														<li key={ticket._id}>
															Quantity: <span className="text-white">{quantity}</span>
															{adjusted && quantity !== ticket.quantity && (
																<span className="text-amber-400"> — edited, asked for {ticket.quantity}</span>
															)}
														</li>
													)
												})}
											</ul>
										) : (
											<p className="mt-1 text-[#bbbbbb] text-sm">No-ticket event (registration only)</p>
										)}
									</div>

									{/* Subtotal and Total used to sit either side of a Tax line that is
									    structurally always $0 — nothing writes a non-zero value — while the
									    discount that actually explains the gap wasn't shown at all. A $95
									    subtotal next to a $0 total read as a broken calculation instead of a
									    comped ticket. Tax now only appears if it is ever non-zero. */}
									<div className="flex items-center flex-wrap gap-x-6 gap-y-1 text-sm mt-3 text-[#bbbbbb]">
										<p>
											<span className="font-semibold text-white">Subtotal:</span> ${booking.subTotal}
										</p>
										{bookingDiscount.discounted && (
											<p className="text-[#F5C518]">
												<span className="font-semibold">Discount:</span> −${bookingDiscount.amount.toFixed(2)}
												{bookingDiscount.code ? ` (${bookingDiscount.code})` : ""}
											</p>
										)}
										{Number(booking.tax) > 0 && (
											<p>
												<span className="font-semibold text-white">Tax:</span> ${booking.tax}
											</p>
										)}
										<p>
											<span className="font-semibold text-white">{onHold ? "On hold:" : "Total:"}</span> ${booking.total}
										</p>
									</div>

									{booking.payment?.status && (
										<div className={`mt-3 rounded-lg p-3 text-sm border ${
											booking.payment.status === "captured"
												? "bg-green-500/10 border-green-500/40"
												: booking.payment.status === "authorized" || booking.payment.status === "capturing"
													? "bg-amber-500/10 border-amber-500/40"
													: "bg-red-500/10 border-red-500/40"
										}`}>
											{booking.payment.status === "captured" && (
												<p className="text-green-300">
													Charged <span className="font-semibold">${Number(booking.payment.amount || 0).toFixed(2)}</span>
													{booking.payment.capturedAt ? ` on ${new Date(booking.payment.capturedAt).toLocaleString()}` : ""}.
												</p>
											)}
											{(booking.payment.status === "authorized" || booking.payment.status === "capturing") && (
												<>
													<p className="text-amber-300 font-semibold">
														Awaiting approval — ${Number(booking.payment.amount || 0).toFixed(2)} held, not charged.
													</p>
													{booking.payment.authExpiresAt && (
														<p className="text-[#bbbbbb] text-xs mt-1">
															Hold expires {new Date(booking.payment.authExpiresAt).toLocaleString()} — after that it is released automatically and cannot be recovered. Approve or decline in the Approvals tab.
														</p>
													)}
												</>
											)}
											{booking.payment.status === "failed" && (
												<>
													<p className="text-red-300 font-semibold">Charge failed — the guest has not been charged.</p>
													{booking.payment.lastError && <p className="text-[#bbbbbb] text-xs mt-1">{booking.payment.lastError}</p>}
												</>
											)}
											{booking.payment.status === "expired" && (
												<p className="text-red-300">Card hold expired before review. Never charged — the guest must book again.</p>
											)}
											{booking.payment.status === "canceled" && (
												<p className="text-[#bbbbbb]">
													Hold of ${Number(booking.payment.amount || 0).toFixed(2)} released. The guest was not charged.
												</p>
											)}

											{/* Why the card amount differs from the ticket total. A bundled order
											    charges the ticket PLUS the first period of each membership sold
											    with it, so this panel otherwise showed "Total: $90" above
											    "Charged $110.00" with nothing to account for the $20. */}
											{bookingMembershipRows.length > 0 && (
												<div className="mt-2 pt-2 border-t border-white/15 text-xs text-[#bbbbbb]">
													<p className="font-semibold text-white/80 mb-1">What this covers</p>
													<div className="flex justify-between gap-3">
														<span>Ticket</span>
														<span>${Number(booking.total || 0).toFixed(2)}</span>
													</div>
													{bookingMembershipRows.map((row: any) => {
														// The shared wording: yearly, monthly → yearly upgrade, free months,
														// or included / already held (not charged — no amount shown).
														const kind = membershipRowKind(row, bookingMembershipRows as any)
														return (
															<div key={row.key} className="flex justify-between gap-3">
																<span>
																	{membershipRowName(row)}{" "}
																	<span className="text-[#8a8a8a]">({membershipRowSummary(row, bookingMembershipRows as any)})</span>
																</span>
																<span className="flex-shrink-0">
																	{kind === "included" || kind === "held" ? "—" : `$${(Number(row.amount) || 0).toFixed(2)}`}
																</span>
															</div>
														)
													})}
												</div>
											)}
										</div>
									)}

									{/* Cancel sits at the BOTTOM of the opened row, so the money state above
									    it — charged, on hold, or free — is on screen when the host decides.
									    Live bookings only: a pending request is declined with Reject in the
									    Approvals tab, which releases the hold and emails the guest. */}
									{canManage && !cancelled && !isPendingBooking(booking as any) && (
										<div className="mt-4 flex justify-end">
											<button
												type="button"
												onClick={() => setCancelTarget(booking)}
												className="text-sm font-semibold text-orange-300 hover:text-orange-200 hover:underline"
											>
												Cancel booking
											</button>
										</div>
									)}

									{/* Every live booking — pending request or confirmed — can have its name
									    and ticket quantity corrected right here, in the same editor every
									    screen opens; it says what the quantity may do (a paid confirmed
									    booking shows it locked). Not on a request whose card hold has lapsed —
									    it can no longer be approved. */}
									{canManage && !cancelled && !(isPendingBooking(booking as any) && isHoldExpired(booking as any)) && (
										<div className="mt-4 flex justify-end">
											<button
												type="button"
												onClick={() => requestEditor.requestEdit(booking)}
												className="text-sm font-semibold text-[#F79432] hover:text-orange-300 hover:underline"
											>
												Edit name or tickets
											</button>
										</div>
									)}
								</div>
							)}
						</div>
					)
				})}

			<Pagination totalItems={list.length} perPageItems={perPage} pageNo={page} onPageChange={setPage} />

			{/* `asManager` — the host is ending somebody else's booking. The dialog's job is the
			    money warning: a captured payment is never refunded. */}
			<CancelBookingDialog
				isOpen={!!cancelTarget}
				onClose={() => setCancelTarget(null)}
				onConfirm={handleCancelBooking}
				isLoading={cancelling}
				eventName={eventName}
				guestName={cancelTarget?.customerName}
				asManager
				moneyState={bookingMoneyState(cancelTarget as any) as MoneyState}
				amount={bookingMoneyAmount(cancelTarget as any)}
				memberships={bookingMemberships((cancelTarget as any)?.payment) as any}
			/>

			<EditBookingDialog controller={requestEditor} eventTickets={eventTickets} />
		</div>
	)
}


function DatePollSidebar({ event, isAdmin }: { event: IEvent; isAdmin: boolean }) {
	const [localSelectedId, setLocalSelectedId] = React.useState<string | null>(null)
	const [submittedId, setSubmittedId] = React.useState<string | null>(null)
	const [pollData, setPollData] = React.useState<any>(event.datePoll)
	const [isVoting, setIsVoting] = React.useState(false)
	const [showVotesModal, setShowVotesModal] = React.useState(false)
	const toast = useToast()
	const { data: session } = useSession()
	// "Suggest another date" — guests add a date when the host allows it (absent = allowed).
	const [addOpen, setAddOpen] = React.useState(false)
	const [newDate, setNewDate] = React.useState("")
	const [newTime, setNewTime] = React.useState("")
	const [newLabel, setNewLabel] = React.useState("")
	const [adding, setAdding] = React.useState(false)
	const mayAddOption = pollAllowsGuestOptions(pollData)

	React.useEffect(() => {
		if (!(event as any)?._id) return
		fetch(`/api/events/${(event as any)?._id}/poll`)
			.then((res) => res.json())
			.then((data) => {
				if (data?.status && data?.data) {
					setPollData(data.data)
					if (data.data.yourVote) {
						setLocalSelectedId(data.data.yourVote)
						setSubmittedId(data.data.yourVote)
					}
				}
			})
			.catch(console.error)
	}, [(event as any)?._id])

	const totalVotes = pollData?.totalVotes || (pollData?.options || []).reduce((sum: number, o: any) => sum + (o.voters?.length || o.voteCount || o.votes?.length || 0), 0)
	const allVoters = (pollData?.options || []).flatMap((o: any) => o.voters || [])

	const handleSubmit = async () => {
		if (!localSelectedId || isAdmin || isVoting) return
		setIsVoting(true)
		try {
			const res = await fetch(`/api/events/${(event as any)._id}/poll/vote`, {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ optionId: localSelectedId }),
			})
			const data = await res.json()
			if (data.status) {
				setSubmittedId(localSelectedId)
				setPollData(data.data)
				toast({ title: "Vote recorded!", status: "success", duration: 2000 })
			} else {
				toast({ title: "Action Denied", description: data.message || "Failed to submit vote.", status: "warning", position: "top", duration: 4000, isClosable: true })
			}
		} catch {
			toast({ title: "Failed to vote.", description: "Network or server error.", status: "error", duration: 2000 })
		} finally {
			setIsVoting(false)
		}
	}

	const resetAdd = () => { setAddOpen(false); setNewDate(""); setNewTime(""); setNewLabel("") }

	const handleAddOption = async () => {
		if (adding) return
		if (!newDate) {
			toast({ title: "Pick a date first", status: "warning", duration: 2500, isClosable: true })
			return
		}
		setAdding(true)
		try {
			const res = await fetch(`/api/events/${(event as any)._id}/poll/options`, {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ date: newDate, time: newTime || undefined, label: newLabel.trim() || undefined }),
			})
			const data = await res.json()
			if (data.status) {
				setPollData(data.data)
				resetAdd()
				toast({ title: "Date added", description: "It's in the poll — vote for it if it suits you.", status: "success", duration: 3000, isClosable: true })
			} else {
				toast({ title: "Couldn't add that date", description: data.message, status: "warning", position: "top", duration: 4000, isClosable: true })
			}
		} catch {
			toast({ title: "Couldn't add that date", description: "Network or server error.", status: "error", duration: 3000, isClosable: true })
		} finally {
			setAdding(false)
		}
	}

	if (!pollData?.isActive || !pollData.options?.length) return null

	return (
		<div className="bg-gradient-to-br from-[#1E2024] to-[#141619] rounded-2xl border border-[#333] shadow-lg overflow-hidden">
			{/* Header */}
			<div className="px-5 pt-5 pb-4 border-b border-[#232323]">
				<div className="flex items-center gap-3">
					<div className="w-9 h-9 rounded-full bg-[#F79432]/20 flex items-center justify-center flex-shrink-0">
						<svg className="w-5 h-5 text-[#F79432]" fill="currentColor" viewBox="0 0 20 20">
							<path d="M9.049 2.927c.3-.921 1.603-.921 1.902 0l1.07 3.292a1 1 0 00.95.69h3.462c.969 0 1.371 1.24.588 1.81l-2.8 2.034a1 1 0 00-.364 1.118l1.07 3.292c.3.921-.755 1.688-1.54 1.118l-2.8-2.034a1 1 0 00-1.175 0l-2.8 2.034c-.784.57-1.838-.197-1.539-1.118l1.07-3.292a1 1 0 00-.364-1.118L2.98 8.72c-.783-.57-.38-1.81.588-1.81h3.461a1 1 0 00.951-.69l1.07-3.292z" />
						</svg>
					</div>
					<div>
						<p className="font-bold text-white text-sm leading-tight">Help finalize this event</p>
						<p className="text-xs text-[#777] mt-0.5">Your vote decides the night</p>
					</div>
				</div>
			</div>

			{/* Poll body */}
			<div className="px-5 py-4">
				{/* Poll title + count */}
				<div className="flex items-center justify-between mb-1">
					<span className="text-sm font-semibold text-white">Event Date Poll</span>
					<span className="bg-[#2a2a2a] text-xs px-2.5 py-1 rounded-full text-[#aaa] font-medium">{totalVotes} vote{totalVotes !== 1 ? "s" : ""}</span>
				</div>

				{/* Options */}
				<div className="flex flex-col gap-3 mb-4">
					{pollData.options.map((opt: any) => {
						const voteCount = opt.voters?.length || opt.voteCount || opt.votes?.length || 0
						const pct = totalVotes > 0 ? Math.round((voteCount / totalVotes) * 100) : 0
						const isSelected = localSelectedId === opt.id
						let dayLabel = opt.label || ""
						if (!dayLabel && opt.date) {
							try {
								const d = new Date(opt.date)
								const day = d.getDay()
								dayLabel = day === 0 || day === 6 ? "Weekend" : "Weekday"
							} catch {}
						}
						return (
							<div key={opt.id}>
								<button
									onClick={() => !isAdmin && setLocalSelectedId(opt.id)}
									disabled={isAdmin}
									className={`w-full text-left rounded-xl border transition-all p-3 ${isSelected ? "border-[#F79432] bg-[#F79432]/5" : "border-[#2a2a2a] bg-[#1a1a1a] hover:border-[#444]"} ${isAdmin ? "cursor-default" : "cursor-pointer"}`}
								>
									<div className="flex items-start gap-3">
										<div className={`w-4 h-4 rounded-full border-2 flex items-center justify-center mt-0.5 flex-shrink-0 transition-colors ${isSelected ? "border-[#F79432]" : "border-[#555]"}`}>
											{isSelected && <div className="w-2 h-2 rounded-full bg-[#F79432]" />}
										</div>
										<div className="flex-1 min-w-0">
											<div className="flex items-center justify-between mb-0.5">
												<span className={`font-semibold text-sm ${isSelected ? "text-[#F79432]" : "text-white"}`}>{opt.date}</span>
												<span className={`text-xs font-bold ${isSelected ? "text-[#F79432]" : "text-[#888]"}`}>{pct}%</span>
											</div>
											<div className="flex items-center justify-between mb-2">
												<div className="flex items-center gap-2">
													{opt.time && <span className="text-xs text-[#777]">{opt.time}</span>}
													{dayLabel && <span className="text-xs text-[#666] border border-[#333] px-1.5 py-0.5 rounded">{dayLabel}</span>}
												</div>
												<span className="text-xs text-[#666]">{voteCount} Vote{voteCount !== 1 ? "s" : ""}</span>
											</div>
											<div className="w-full bg-[#252525] rounded-full h-1.5">
												<div className="bg-[#F79432] h-1.5 rounded-full transition-all duration-500" style={{ width: `${pct}%` }} />
											</div>
										</div>
									</div>
								</button>
							</div>
						)
					})}
				</div>

				{/* Suggest another date */}
				{mayAddOption && (addOpen ? (
					<div className="mb-4 rounded-xl border border-[#2a2a2a] bg-[#1a1a1a] p-3 flex flex-col gap-2">
						<p className="text-xs font-semibold text-white">Suggest another date</p>
						<div className="relative">
							<CalendarDaysIcon className="w-5 h-5 text-gray-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none z-10" />
							<DatePicker className={dtFieldCls} onChange={(d: string) => setNewDate(d)} defaultDate={newDate} placeholder="Date" />
						</div>
						<div className="relative">
							<ClockIcon className="w-5 h-5 text-gray-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none z-10" />
							<TimePicker className={dtFieldCls} onChange={(t: string) => setNewTime(t)} defaultValue={newTime} placeholder="Time (optional)" />
						</div>
						<input
							value={newLabel}
							onChange={(e) => setNewLabel(e.target.value)}
							maxLength={DATE_POLL_OPTION_LABEL_LIMIT}
							placeholder="Label (optional)"
							className={`${roboto.className} ${fieldBase} px-3`}
						/>
						<div className="flex gap-2 mt-1">
							<button type="button" onClick={resetAdd} className="flex-1 py-2.5 rounded-full text-sm text-[#aaa] border border-[#333] hover:bg-[#222]">
								Cancel
							</button>
							<button
								type="button"
								onClick={handleAddOption}
								disabled={adding || !newDate}
								className={`flex-1 py-2.5 rounded-full text-sm font-bold ${adding || !newDate ? "bg-[#F79432]/40 text-black/50 cursor-not-allowed" : "bg-[#F79432] text-black hover:bg-[#e58220]"}`}
							>
								{adding ? "Adding..." : "Add date"}
							</button>
						</div>
					</div>
				) : (
					<button
						type="button"
						onClick={() => {
							if (!session) {
								toast({ title: "Sign in to suggest a date", status: "info", position: "top", duration: 3000, isClosable: true })
								return
							}
							setAddOpen(true)
						}}
						className="w-full mb-4 py-2.5 rounded-xl border border-dashed border-[#555] text-sm text-white hover:bg-[#1C1F24] transition-colors"
					>
						+ Suggest another date
					</button>
				))}

				{/* Submit */}
				{!isAdmin && (
					<>
						<button
							onClick={handleSubmit}
							disabled={!localSelectedId || isVoting || localSelectedId === submittedId}
							className={`w-full py-3 rounded-full font-bold text-sm transition-all mb-2 ${!localSelectedId || localSelectedId === submittedId ? "bg-[#F79432]/40 text-black/50 cursor-not-allowed" : "bg-[#F79432] text-black hover:bg-[#e58220]"}`}
						>
							{isVoting ? "Submitting..." : submittedId && submittedId === localSelectedId ? "Voted ✓" : "Submit"}
						</button>
						<p className="text-center text-xs text-[#666] mb-4">You can change your vote anytime</p>
					</>
				)}

				{/* People voted row */}
				{allVoters.length > 0 && (
					<button
						onClick={() => setShowVotesModal(true)}
						className="w-full flex items-center gap-3 py-2 border-t border-[#232323] mt-1 hover:opacity-80 transition-opacity text-left"
					>
						<div className="flex -space-x-2">
							{allVoters.slice(0, 4).map((voter: any, i: number) => (
								<div key={i} className="w-7 h-7 rounded-full bg-[#444] border-2 border-[#141619] flex items-center justify-center overflow-hidden">
									{voter.image ? (
										<img src={voter.image} alt={voter.name} className="w-full h-full object-cover" />
									) : (
										<span className="text-[10px] font-bold text-white uppercase">{voter.name?.charAt(0) || "?"}</span>
									)}
								</div>
							))}
						</div>
						<span className="text-sm text-white font-medium flex-1">{totalVotes} people voted</span>
						<svg className="w-4 h-4 text-[#F79432]" fill="none" stroke="currentColor" viewBox="0 0 24 24">
							<path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 5l7 7-7 7" />
						</svg>
					</button>
				)}
			</div>

			{/* Bottom confirmation card */}
			<div className="mx-4 mb-4 bg-[#0f1013] rounded-xl p-4 border border-[#232323] flex items-start gap-3">
				<div className="w-8 h-8 rounded-full bg-[#F79432]/20 flex items-center justify-center flex-shrink-0 mt-0.5">
					<svg className="w-4 h-4 text-[#F79432]" fill="currentColor" viewBox="0 0 20 20">
						<path d="M9.049 2.927c.3-.921 1.603-.921 1.902 0l1.07 3.292a1 1 0 00.95.69h3.462c.969 0 1.371 1.24.588 1.81l-2.8 2.034a1 1 0 00-.364 1.118l1.07 3.292c.3.921-.755 1.688-1.54 1.118l-2.8-2.034a1 1 0 00-1.175 0l-2.8 2.034c-.784.57-1.838-.197-1.539-1.118l1.07-3.292a1 1 0 00-.364-1.118L2.98 8.72c-.783-.57-.38-1.81.588-1.81h3.461a1 1 0 00.951-.69l1.07-3.292z" />
					</svg>
				</div>
				<div>
					<p className="text-xs font-semibold text-white leading-snug">We&apos;ll confirm the final date once voting closes.</p>
					<p className="text-xs text-[#666] mt-0.5">Stay tuned for lineup reveal</p>
				</div>
			</div>

			{/* Votes Modal */}
			<Modal isOpen={showVotesModal} onClose={() => setShowVotesModal(false)} isCentered size="sm">
				<ModalOverlay bg="blackAlpha.700" />
				<ModalContent bg="#1E2024" color="white" border="1px solid #333" rounded="2xl" mx={4}>
					<ModalHeader borderBottom="1px solid #2a2a2a" pb={3}>
						<div className="flex items-center justify-between">
							<button onClick={() => setShowVotesModal(false)} className="text-[#888] hover:text-white transition-colors mr-3">
								<svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
									<path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 19l-7-7 7-7" />
								</svg>
							</button>
							<span className="text-white font-bold text-base flex-1">Votes</span>
							<span className="bg-[#F79432] text-black text-xs font-bold px-2.5 py-1 rounded-full">{totalVotes} vote{totalVotes !== 1 ? "s" : ""}</span>
						</div>
					</ModalHeader>
					<ModalBody py={4} px={4}>
						<div className="flex flex-col gap-3">
							{(pollData?.options || []).flatMap((opt: any) =>
								(opt.voters || []).map((voter: any) => ({ voter, date: opt.date, label: opt.label }))
							).map(({ voter, date, label }: any, i: number) => (
								<div key={i} className="flex items-center gap-3">
									<div className="w-9 h-9 rounded-full bg-[#333] border border-[#444] flex items-center justify-center overflow-hidden flex-shrink-0">
										{voter.image ? (
											<img src={voter.image} alt={voter.name} className="w-full h-full object-cover" />
										) : (
											<span className="text-sm font-bold text-white uppercase">{voter.name?.charAt(0) || "?"}</span>
										)}
									</div>
									<span className="text-sm text-white font-medium flex-1">{voter.name || "Guest"}</span>
									<span className="bg-[#F79432] text-black text-xs font-semibold px-2.5 py-1 rounded-full whitespace-nowrap">
										{label || date}
									</span>
								</div>
							))}
							{totalVotes === 0 && (
								<p className="text-center text-sm text-[#666] py-4">No votes yet.</p>
							)}
						</div>
					</ModalBody>
				</ModalContent>
			</Modal>
		</div>
	)
}

function DatePollTeaser({ event, onOpenPoll }: { event: IEvent; onOpenPoll: () => void }) {
	const [pollData, setPollData] = React.useState<any>(event.datePoll)

	React.useEffect(() => {
		if (!(event as any)?._id) return
		fetch(`/api/events/${(event as any)?._id}/poll`)
			.then((res) => res.json())
			.then((data) => {
				if (data?.status && data?.data) setPollData(data.data)
			})
			.catch(console.error)
	}, [(event as any)?._id])

	if (!pollData?.isActive || !pollData.options?.length) return null

	const totalVotes = pollData?.totalVotes || (pollData?.options || []).reduce((sum: number, o: any) => sum + (o.voters?.length || o.voteCount || o.votes?.length || 0), 0)
	const allVoters = (pollData.options || []).flatMap((o: any) => o.voters || [])

	// Who has voted, and how many. Rendered in ONE of two places: beside the text from `md` up,
	// under it on a phone — where sharing the row left the text about 90px wide and it wrapped
	// one word per line.
	const voters = (
		<>
			{allVoters.length > 0 && (
				<div className="flex -space-x-1.5">
					{allVoters.slice(0, 3).map((voter: any, i: number) => (
						<div key={i} className="w-6 h-6 rounded-full bg-[#444] border-2 border-[#1E2024] flex items-center justify-center overflow-hidden">
							{voter.image ? (
								<img src={voter.image} alt={voter.name} className="w-full h-full object-cover" />
							) : (
								<span className="text-[9px] font-bold text-white uppercase">{voter.name?.charAt(0) || "?"}</span>
							)}
						</div>
					))}
				</div>
			)}
			<span className="text-xs text-[#888] whitespace-nowrap">{totalVotes} voted</span>
		</>
	)

	return (
		<button
			onClick={onOpenPoll}
			className="w-full text-left bg-[#1E2024] border border-[#2a2a2a] rounded-xl p-4 flex items-center gap-4 mb-5 hover:border-[#F79432]/40 transition-colors group lg:cursor-default lg:pointer-events-none"
		>
			<div className="w-10 h-10 rounded-xl bg-[#F79432]/15 flex items-center justify-center flex-shrink-0">
				<svg className="w-5 h-5 text-[#F79432]" fill="none" stroke="currentColor" viewBox="0 0 24 24">
					<path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M8 7V3m8 4V3m-9 8h10M5 21h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v12a2 2 0 002 2z" />
				</svg>
			</div>
			<div className="flex-1 min-w-0">
				<p className="text-sm font-semibold text-white">What date and time work best for you</p>
				<p className="text-xs text-[#888] mt-0.5">Vote now and help finalize the event schedule.</p>
				<div className="mt-2 flex items-center gap-2 md:hidden">{voters}</div>
			</div>
			<div className="flex items-center gap-2 flex-shrink-0">
				<div className="hidden md:flex items-center gap-2">{voters}</div>
				<svg className="w-4 h-4 text-[#555] group-hover:text-[#F79432] transition-colors lg:hidden" fill="none" stroke="currentColor" viewBox="0 0 24 24">
					<path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 5l7 7-7 7" />
				</svg>
			</div>
		</button>
	)
}


