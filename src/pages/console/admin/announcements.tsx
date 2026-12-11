import ConsoleLayout from "@Jetzy/components/layout/ConsoleLayout"
import { adminOnly } from "@Jetzy/lib/authSession"
import { GetServerSideProps } from "next"
import Head from "next/head"
import React, { useEffect, useMemo, useRef, useState } from "react"
import axios from "axios"
import { DateTime } from "luxon"
import { useSession } from "next-auth/react"
import { useQuery, useQueryClient } from "@tanstack/react-query"
import {
	AlertDialog,
	AlertDialogBody,
	AlertDialogContent,
	AlertDialogFooter,
	AlertDialogHeader,
	AlertDialogOverlay,
	Badge,
	Box,
	Button,
	Checkbox,
	Flex,
	Grid,
	HStack,
	IconButton,
	Input,
	InputGroup,
	InputLeftElement,
	Menu,
	MenuButton,
	MenuItem,
	MenuList,
	Progress,
	Radio,
	SimpleGrid,
	Spinner,
	Switch,
	Table,
	Tbody,
	Td,
	Text,
	Textarea,
	Th,
	Thead,
	Tooltip,
	Tr,
	VStack,
	useToast,
} from "@chakra-ui/react"
import { AddIcon, ArrowBackIcon, CheckIcon, ChevronUpIcon, DeleteIcon, SearchIcon, WarningTwoIcon } from "@chakra-ui/icons"
import RichTextEditor from "@/components/misc/RichTextEditor"
import BlastAttachmentPicker from "@/components/console/BlastAttachmentPicker"
import BlastPreviewModal from "@/components/console/BlastPreviewModal"
import EmailBodyNotice from "@/components/console/EmailBodyNotice"
import EventAnnouncementBanner from "@/components/events/EventAnnouncementBanner"
import { uploadFile } from "@/services/upload.service"
import { eventUrl } from "@/lib/event-slug"
import { emailFooterContactLine } from "@/lib/email-footer"
import type { BlastAttachment } from "@/lib/blast-attachments"
import {
	ANNOUNCEMENT_CTA_MAX,
	ANNOUNCEMENT_DEFAULT_CTA,
	ANNOUNCEMENT_MAX_SLIDES,
	ANNOUNCEMENT_MESSAGE_MAX,
	ANNOUNCEMENT_TITLE_MAX,
	announcementIsLive,
	announcementEmailLocked,
	announcementRoundsLeft,
	ANNOUNCEMENT_ROUND_SIZE,
	ANNOUNCEMENT_SCHEDULE_MAX_DAYS,
	type AnnouncementEmailStatus,
	normalizeAnnouncementLink,
} from "@/lib/event-announcements"
import { getEffectiveEnd } from "@/utils/eventSort"
import { formatEventDate, formatEventTime, formatEventZoneLabel } from "@/utils/eventTime"
import { stripHtml } from "@/utils/text"

/**
 * Admin only — announce something (the holiday party) on past event pages.
 *
 *  1. The banner: title, message, image, a button to the promoted event (or a link), show-until.
 *  2. The events it shows on — every PAST event, with "Select all".
 *  3. The email to the BOOKED guests of those events, one per person, sent ONCE in resumable
 *     batches (`/api/admin/announcements/:id/send`).
 *
 * Stored in `admin-event-announcements`; the event page reads it in getServerSideProps.
 */

type EventOption = {
	_id: string
	name: string
	slug: string
	startsOn: string | null
	endsOn: string | null
	timezone: string
	location: string
	summary: string
	privacy: string
	status: string
	datePoll: boolean
	/** The banner borrows these from the event it promotes (`announcementEventBits`). */
	leadMedia?: { url: string; type: "image" | "video" } | null
	benefits?: string[]
	when?: string
	where?: string
}
/** A row of the past-events list — only events an admin created (see the route). */
type PastEvent = EventOption & {
	/** The year it took place, in the event's own zone. Null = no date. */
	year: number | null
	/** No creator recorded (created before ownership was tracked) — hidden unless asked for. */
	creatorUnknown?: boolean
}
type Recipient = { email: string; name?: string; status: string; reason?: string }
type ListRow = {
	_id: string
	title: string
	isActive: boolean
	showUntil?: string
	eventCount: number
	emailStatus?: AnnouncementEmailStatus
	scheduledAt?: string
	nextRoundAt?: string
	recipientCount?: number
	succeededCount?: number
	failedCount?: number
	sentAt?: string
	createdAt?: string
	createdByEmail?: string
	/** Sent only for a LIVE banner — to spot other banners on the same events. */
	eventIds?: string[]
}

const PHONE = "@media screen and (max-width: 47.99em)"
const inputSx = { [PHONE]: { fontSize: "16px" } }
const fieldProps = { bg: "#090C10", borderColor: "#444444", color: "white", _placeholder: { color: "gray.500" }, sx: inputSx }

const escapeHtml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;")

/** `<input type="datetime-local">` value in the admin's own clock, and back. */
const toLocalInput = (d: Date | string | null | undefined) => {
	if (!d) return ""
	const dt = DateTime.fromJSDate(new Date(d))
	return dt.isValid ? dt.toFormat("yyyy-LL-dd'T'HH:mm") : ""
}
const fromLocalInput = (v: string) => {
	if (!v) return ""
	const dt = DateTime.fromFormat(v, "yyyy-LL-dd'T'HH:mm")
	return dt.isValid ? dt.toUTC().toISO() || "" : ""
}

const eventShortDate = (e: EventOption) => (e.startsOn ? formatEventDate(e.startsOn, e.timezone || "UTC") : e.datePoll ? "Date poll" : "No date")
const eventDateLine = (e: EventOption) => {
	if (e.datePoll) return "Date to be decided — vote on the event page"
	if (!e.startsOn) return ""
	const tz = e.timezone || "UTC"
	return `${formatEventDate(e.startsOn, tz)} at ${formatEventTime(e.startsOn, tz)} ${formatEventZoneLabel(tz)}`
}

type Form = {
	title: string
	message: string
	imageUrl: string
	ctaLabel: string
	linkedEvent: EventOption | null
	linkUrl: string
	eventIds: string[]
	showUntil: string // datetime-local
	isActive: boolean
	emailSubject: string
	emailMessage: string
	greetByName: boolean
	attachments: BlastAttachment[]
}

const EMPTY_FORM: Form = {
	title: "",
	message: "",
	imageUrl: "",
	ctaLabel: "",
	linkedEvent: null,
	linkUrl: "",
	eventIds: [],
	showUntil: "",
	isActive: true,
	emailSubject: "",
	emailMessage: "",
	greetByName: true,
	attachments: [],
}

/** Comparable form state — "Unsaved changes" is `snapshot(form) !== saved`. Message as plain text. */
const snapshot = (f: Form) =>
	JSON.stringify({
		...f,
		linkedEvent: f.linkedEvent?._id || "",
		eventIds: [...f.eventIds].sort(),
		emailMessage: stripHtml(f.emailMessage).trim(),
		attachments: f.attachments.map((a) => `${a.url}|${a.mode || ""}`),
	})

const toPayload = (f: Form) => ({
	title: f.title,
	message: f.message,
	imageUrl: f.imageUrl,
	ctaLabel: f.ctaLabel,
	linkedEventId: f.linkedEvent?._id || "",
	linkUrl: f.linkedEvent ? "" : f.linkUrl,
	eventIds: f.eventIds,
	showUntil: fromLocalInput(f.showUntil),
	isActive: f.isActive,
	emailSubject: f.emailSubject,
	emailMessage: f.emailMessage,
	greetByName: f.greetByName,
	attachments: f.attachments,
})

/** Single-choice picker for the promoted event — any event, upcoming included. */
function LinkedEventPicker({ selected, onPick }: { selected: EventOption | null; onPick: (e: EventOption) => void }) {
	const [search, setSearch] = useState("")
	const [debounced, setDebounced] = useState("")
	useEffect(() => {
		const t = setTimeout(() => setDebounced(search.trim()), 250)
		return () => clearTimeout(t)
	}, [search])
	const { data: events = [], isFetching } = useQuery<EventOption[]>({
		queryKey: ["announcement-link-events", debounced],
		// Upcoming, live and date-TBD only — an ended event can't be promoted.
		queryFn: async () => (await axios.get("/api/admin/attendee-mail/events", { params: { search: debounced, upcoming: "1" } })).data?.data || [],
		staleTime: 30_000,
	})
	return (
		<Box>
			<InputGroup mb={2}>
				<InputLeftElement pointerEvents="none">
					<SearchIcon color="gray.500" />
				</InputLeftElement>
				<Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search for the event to promote…" autoComplete="off" {...fieldProps} />
			</InputGroup>
			<Box maxH={{ base: "45vh", md: "240px" }} overflowY="auto" border="1px solid #2E2E2E" borderRadius="lg">
				{isFetching && events.length === 0 ? (
					<HStack justify="center" py={6}><Spinner size="sm" color="#F79432" /></HStack>
				) : events.length === 0 ? (
					<Text color="gray.500" fontSize="sm" textAlign="center" py={6}>No events match.</Text>
				) : (
					events.map((e) => {
						const checked = selected?._id === e._id
						return (
							<Flex key={e._id} as="button" type="button" w="100%" textAlign="left" align="center" gap={3} px={3} py={2.5} minH="52px" borderBottom="1px solid #2a2a2a" bg={checked ? "rgba(247,148,50,0.10)" : "transparent"} _hover={{ bg: "whiteAlpha.50" }} onClick={() => onPick(e)}>
								<Radio isChecked={checked} pointerEvents="none" colorScheme="orange" aria-hidden />
								<Box minW={0} flex="1">
									<Text fontSize="sm" color="white" noOfLines={1}>{e.name}</Text>
									<Text fontSize="xs" color="gray.500">{eventShortDate(e)}{e.privacy === "private" ? " · Private" : ""}</Text>
								</Box>
							</Flex>
						)
					})
				)}
			</Box>
		</Box>
	)
}

// ---- Presentation only (no state, no data) ----

const ORANGE = "#F79432"
const ORANGE_HOVER = "#E68422"
const panel = { bg: "#1A1A1A", border: "1px solid #2E2E2E", borderRadius: "xl" }
const outlineBtn = { variant: "outline", borderColor: "#444", color: "white", _hover: { bg: "#2A2A2A" } } as const
const primaryBtn = { bg: ORANGE, color: "black", _hover: { bg: ORANGE_HOVER }, _active: { bg: ORANGE_HOVER } } as const
const orangeOutlineBtn = { variant: "outline", borderColor: ORANGE, color: ORANGE, _hover: { bg: "rgba(247,148,50,0.12)" } } as const

type ListFilter = "all" | "live" | "off" | "scheduled" | "sending" | "sent"
const LIST_FILTERS: { key: ListFilter; label: string }[] = [
	{ key: "all", label: "All" },
	{ key: "live", label: "Banner live" },
	{ key: "off", label: "Banner off" },
	{ key: "scheduled", label: "Email scheduled" },
	{ key: "sending", label: "Email sending" },
	{ key: "sent", label: "Email sent" },
]
const rowIsLive = (a: ListRow) => announcementIsLive({ isActive: a.isActive, showUntil: a.showUntil || null })
const rowMatches = (a: ListRow, f: ListFilter) =>
	f === "all" ? true : f === "live" ? rowIsLive(a) : f === "off" ? !rowIsLive(a) : a.emailStatus === f

/** The email badge — same wording the history list always used. */
const emailBadge = (status?: AnnouncementEmailStatus, scheduledAt?: string) =>
	status === "sent"
		? { label: "Email sent", scheme: "orange" }
		: status === "sending"
			? { label: "Email sending", scheme: "yellow" }
			: status === "scheduled" && scheduledAt
				? { label: `Email scheduled ${DateTime.fromISO(scheduledAt).toLocaleString(DateTime.DATETIME_SHORT)}`, scheme: "purple" }
				: { label: "Email not sent", scheme: "gray" }

function StepDot({ step, done, size = 7 }: { step: number; done: boolean; size?: number }) {
	return (
		<Flex
			w={size}
			h={size}
			borderRadius="full"
			flexShrink={0}
			align="center"
			justify="center"
			fontSize="xs"
			fontWeight="bold"
			bg={done ? ORANGE : "transparent"}
			color={done ? "black" : "gray.300"}
			border="1.5px solid"
			borderColor={done ? ORANGE : "#555"}
		>
			{done ? <CheckIcon boxSize={size >= 7 ? 3 : 2.5} /> : step}
		</Flex>
	)
}

function SectionCard({ id, step, done, title, description, right, children }: { id: string; step: number; done: boolean; title: string; description?: React.ReactNode; right?: React.ReactNode; children: React.ReactNode }) {
	return (
		<Box as="section" id={id} scrollMarginTop="72px" {...panel} mb={5} overflow="hidden">
			<Flex px={{ base: 4, md: 5 }} py={4} gap={3} align="flex-start" borderBottom="1px solid #2A2A2A" bg="#1E1E1E">
				<StepDot step={step} done={done} />
				<Box flex="1" minW={0}>
					<Text fontWeight="semibold" fontSize="md" lineHeight="1.75rem">{title}</Text>
					{description ? <Text fontSize="xs" color="gray.400" mt={0.5}>{description}</Text> : null}
				</Box>
				{right ? <Box flexShrink={0} pt={1}>{right}</Box> : null}
			</Flex>
			<Box px={{ base: 4, md: 5 }} py={{ base: 4, md: 5 }}>{children}</Box>
		</Box>
	)
}

/** A sub-heading inside a section card. */
function GroupLabel({ children }: { children: React.ReactNode }) {
	return (
		<Text fontSize="11px" fontWeight="bold" letterSpacing="0.08em" textTransform="uppercase" color="gray.500" mb={3}>
			{children}
		</Text>
	)
}

function FieldLabel({ children, hint, counter }: { children: React.ReactNode; hint?: React.ReactNode; counter?: string }) {
	return (
		<Box mb={1.5}>
			<Flex justify="space-between" align="baseline" gap={2}>
				<Text fontSize="sm" fontWeight="medium" color="gray.100">{children}</Text>
				{counter ? <Text fontSize="xs" color="gray.500" flexShrink={0}>{counter}</Text> : null}
			</Flex>
			{hint ? <Text fontSize="xs" color="gray.500" mt={0.5}>{hint}</Text> : null}
		</Box>
	)
}

function StatTile({ label, value, hint, dot }: { label: string; value: React.ReactNode; hint?: string; dot: string }) {
	return (
		<Box {...panel} px={4} py={3.5}>
			<HStack spacing={2} mb={1}>
				<Box w={2} h={2} borderRadius="full" bg={dot} flexShrink={0} />
				<Text fontSize="xs" color="gray.400" noOfLines={1}>{label}</Text>
			</HStack>
			<Text fontSize={{ base: "xl", md: "2xl" }} fontWeight="bold" lineHeight="short">{value}</Text>
			{hint ? <Text fontSize="11px" color="gray.500" noOfLines={1}>{hint}</Text> : null}
		</Box>
	)
}

function SummaryRow({ label, children }: { label: string; children: React.ReactNode }) {
	return (
		<Flex justify="space-between" align="flex-start" gap={3} fontSize="sm">
			<Text color="gray.400" flexShrink={0}>{label}</Text>
			<Box textAlign="right" minW={0} color="gray.100" sx={{ overflowWrap: "anywhere" }}>{children}</Box>
		</Flex>
	)
}

export default function AnnouncementsPage() {
	const toast = useToast({ position: "top" })
	const queryClient = useQueryClient()
	const { data: session } = useSession()

	// "list" = every announcement (the landing view); "editor" = one, new or opened.
	const [view, setView] = useState<"list" | "editor">("list")
	const [editingId, setEditingId] = useState<string | null>(null)
	const [form, setForm] = useState<Form>(EMPTY_FORM)
	const [saved, setSaved] = useState(snapshot(EMPTY_FORM))
	const [emailStatus, setEmailStatus] = useState<AnnouncementEmailStatus | undefined>(undefined)
	const [results, setResults] = useState<{ recipients: Recipient[]; sentAt?: string; nextRoundAt?: string } | null>(null)
	// Set when the email is scheduled: when, and which admin did it.
	const [schedule, setSchedule] = useState<{ at: string; by?: string } | null>(null)
	const [saving, setSaving] = useState(false)
	const [loadingId, setLoadingId] = useState<string | null>(null)
	const set = <K extends keyof Form>(key: K, value: Form[K]) => setForm((f) => ({ ...f, [key]: value }))
	const dirty = snapshot(form) !== saved
	const emailLocked = announcementEmailLocked(emailStatus)

	useEffect(() => {
		if (!dirty) return
		const onBeforeUnload = (e: BeforeUnloadEvent) => {
			e.preventDefault()
			e.returnValue = ""
		}
		window.addEventListener("beforeunload", onBeforeUnload)
		return () => window.removeEventListener("beforeunload", onBeforeUnload)
	}, [dirty])

	// ---- History ----
	const { data: list = [], isLoading: loadingList } = useQuery<ListRow[]>({
		queryKey: ["announcements-list"],
		queryFn: async () => (await axios.get("/api/admin/announcements")).data?.data || [],
	})
	const refreshList = () => queryClient.invalidateQueries({ queryKey: ["announcements-list"] })

	// ---- Past events ----
	const { data: pastEvents = [], isLoading: loadingPast } = useQuery<PastEvent[]>({
		queryKey: ["announcement-past-events"],
		queryFn: async () => (await axios.get("/api/admin/announcements/events")).data?.data || [],
		staleTime: 60_000,
	})
	const [pastSearch, setPastSearch] = useState("")
	// "all" or a year. Filters the list; "Select all" then acts on that year only.
	const [pastYear, setPastYear] = useState<"all" | number>("all")
	const [includeUnknown, setIncludeUnknown] = useState(false)
	const unknownCount = pastEvents.filter((e) => e.creatorUnknown).length
	const listedPast = useMemo(() => pastEvents.filter((e) => includeUnknown || !e.creatorUnknown), [pastEvents, includeUnknown])
	const pastYears = useMemo(() => {
		const counts = new Map<number, number>()
		for (const e of listedPast) if (e.year != null) counts.set(e.year, (counts.get(e.year) || 0) + 1)
		return Array.from(counts.entries()).sort((a, b) => b[0] - a[0])
	}, [listedPast])
	// A year the toggle just emptied falls back to all years rather than showing nothing.
	useEffect(() => {
		if (pastYear !== "all" && !pastYears.some(([y]) => y === pastYear)) setPastYear("all")
	}, [pastYears, pastYear])
	const visiblePast = useMemo(() => {
		const q = pastSearch.trim().toLowerCase()
		return listedPast.filter(
			(e) => (pastYear === "all" || e.year === pastYear) && (!q || e.name.toLowerCase().includes(q) || e.location.toLowerCase().includes(q)),
		)
	}, [listedPast, pastSearch, pastYear])
	const narrowed = pastSearch.trim().length > 0 || pastYear !== "all"
	const chosen = useMemo(() => new Set(form.eventIds), [form.eventIds])
	const toggleEvent = (id: string) => set("eventIds", chosen.has(id) ? form.eventIds.filter((x) => x !== id) : [...form.eventIds, id])
	const selectAllVisible = () => set("eventIds", Array.from(new Set([...form.eventIds, ...visiblePast.map((e) => e._id)])))
	const selectNoneVisible = () => {
		const hide = new Set(visiblePast.map((e) => e._id))
		set("eventIds", narrowed ? form.eventIds.filter((id) => !hide.has(id)) : [])
	}
	// Other LIVE banners on any of the chosen events — the event page shows them together as slides.
	const sharing = useMemo(
		() => list.filter((a) => a._id !== editingId && a.eventIds?.some((id) => chosen.has(id))),
		[list, editingId, chosen],
	)
	// Events chosen earlier that are no longer "past" (or were deleted) stay chosen; say so.
	const chosenNotListed = form.eventIds.filter((id) => !listedPast.some((e) => e._id === id)).length

	// ---- Recipients (booked guests across the chosen events) ----
	const idsKey = [...form.eventIds].sort().join(",")
	const { data: recipientData, isFetching: loadingRecipients } = useQuery<{ count: number; data: { email: string; name: string; events: string[] }[] }>({
		queryKey: ["announcement-recipients", idsKey],
		queryFn: async () => (await axios.post("/api/admin/announcements/recipients", { eventIds: form.eventIds })).data,
		enabled: form.eventIds.length > 0 && !emailLocked,
		staleTime: 30_000,
	})
	const recipientCount = form.eventIds.length > 0 ? recipientData?.count ?? 0 : 0
	const [showRecipients, setShowRecipients] = useState(false)

	// ---- Image ----
	const imageInput = useRef<HTMLInputElement>(null)
	const [imageUploading, setImageUploading] = useState(false)
	const [attachmentsUploading, setAttachmentsUploading] = useState(false)
	const onImagePicked = async (file?: File) => {
		if (!file) return
		if (!file.type.startsWith("image/")) return toast({ status: "error", title: "Pick an image file." })
		if (file.size > 10 * 1024 * 1024) return toast({ status: "error", title: "Keep the image under 10MB." })
		setImageUploading(true)
		try {
			const { url } = await uploadFile(file, { folder: "posts" })
			set("imageUrl", url)
		} catch {
			toast({ status: "error", title: "The image couldn't be uploaded. Try again." })
		} finally {
			setImageUploading(false)
			if (imageInput.current) imageInput.current.value = ""
		}
	}

	// ---- Linked event ----
	const pickLinkedEvent = (e: EventOption) => {
		setForm((f) => {
			const end = getEffectiveEnd(e)
			return {
				...f,
				linkedEvent: e,
				linkUrl: "",
				// The banner should stop once the party is over — prefilled, editable.
				showUntil: f.showUntil || (end ? toLocalInput(new Date(end)) : ""),
				ctaLabel: f.ctaLabel || "Get tickets",
			}
		})
	}
	const linkTarget = form.linkedEvent ? eventUrl(typeof window !== "undefined" ? window.location.origin : "", form.linkedEvent.slug || form.linkedEvent._id) : normalizeAnnouncementLink(form.linkUrl) || ""

	const prefillEmail = () => {
		const e = form.linkedEvent
		const parts: string[] = []
		if (form.message.trim()) parts.push(`<p>${escapeHtml(form.message.trim()).replace(/\n/g, "<br>")}</p>`)
		if (e) {
			const when = eventDateLine(e)
			const details = [when && `<strong>When:</strong> ${escapeHtml(when)}`, e.location && `<strong>Where:</strong> ${escapeHtml(e.location)}`].filter(Boolean)
			if (details.length) parts.push(`<p>${details.join("<br>")}</p>`)
		}
		if (stripHtml(form.emailMessage).trim() && !window.confirm("Replace the email you've written with text from the banner?")) return
		setForm((f) => ({ ...f, emailSubject: f.emailSubject || f.title || e?.name || "", emailMessage: parts.join("") || f.emailMessage }))
	}

	// ---- Load / new ----
	const confirmDiscard = () => !dirty || window.confirm("You have unsaved changes. Discard them?")
	const resetEditor = () => {
		setEditingId(null)
		setForm(EMPTY_FORM)
		setSaved(snapshot(EMPTY_FORM))
		setEmailStatus(undefined)
		setResults(null)
		setSchedule(null)
	}
	const startNew = () => {
		if (!confirmDiscard()) return
		resetEditor()
		setView("editor")
		window.scrollTo({ top: 0 })
	}
	// Back to the list. Same discard rule as "New"; the editor is cleared so nothing stays dirty.
	const backToList = () => {
		if (!confirmDiscard()) return
		resetEditor()
		setView("list")
		window.scrollTo({ top: 0 })
	}
	const load = async (id: string) => {
		if (!confirmDiscard()) return
		setLoadingId(id)
		try {
			const d = (await axios.get(`/api/admin/announcements/${id}`)).data?.data
			const next: Form = {
				title: d.title || "",
				message: d.message || "",
				imageUrl: d.imageUrl || "",
				ctaLabel: d.ctaLabel || "",
				linkedEvent: d.linkedEvent || null,
				linkUrl: d.linkUrl || "",
				eventIds: (d.eventIds || []).map(String),
				showUntil: toLocalInput(d.showUntil),
				isActive: d.isActive !== false,
				emailSubject: d.emailSubject || "",
				emailMessage: d.emailMessage || "",
				greetByName: d.greetByName !== false,
				attachments: d.attachments || [],
			}
			setEditingId(id)
			setForm(next)
			setSaved(snapshot(next))
			setEmailStatus(d.emailStatus)
			setResults(announcementEmailLocked(d.emailStatus) ? { recipients: d.recipients || [], sentAt: d.sentAt, nextRoundAt: d.nextRoundAt } : null)
			setSchedule(d.emailStatus === "scheduled" && d.scheduledAt ? { at: d.scheduledAt, by: d.scheduledByEmail } : null)
			setView("editor")
			window.scrollTo({ top: 0 })
		} catch (err: any) {
			toast({ status: "error", title: err?.response?.data?.error || "Couldn't open that announcement." })
		} finally {
			setLoadingId(null)
		}
	}

	// ---- Save ----
	const problem = !form.title.trim() && !form.linkedEvent
		? "Add a banner title, or pick the event to promote."
		: form.eventIds.length === 0
			? "Pick at least one event."
			: !form.linkedEvent && form.linkUrl.trim() && normalizeAnnouncementLink(form.linkUrl) === null
				? "That link isn't a valid web address."
				: ""
	const save = async (): Promise<string | null> => {
		if (problem) {
			toast({ status: "warning", title: problem })
			return null
		}
		setSaving(true)
		try {
			let id = editingId
			if (id) {
				const r = await axios.put(`/api/admin/announcements/${id}`, toPayload(form))
				toast({ status: "success", title: r.data?.message || "Saved." })
			} else {
				const r = await axios.post("/api/admin/announcements", toPayload(form))
				id = r.data?.data?._id as string
				setEditingId(id)
				toast({ status: "success", title: form.isActive ? "Saved — the banner is live on the chosen events." : "Saved. The banner is switched off." })
			}
			setSaved(snapshot(form))
			refreshList()
			return id
		} catch (err: any) {
			toast({ status: "error", title: err?.response?.data?.error || "Couldn't save." })
			return null
		} finally {
			setSaving(false)
		}
	}

	// ---- Remove ----
	const [removeId, setRemoveId] = useState<string | null>(null)
	const removeRef = useRef<HTMLButtonElement>(null)
	const remove = async () => {
		if (!removeId) return
		try {
			await axios.delete(`/api/admin/announcements/${removeId}`)
			toast({ status: "success", title: "Removed. The banner is gone from every event." })
			if (removeId === editingId) {
				resetEditor()
				setView("list")
			}
			refreshList()
		} catch (err: any) {
			toast({ status: "error", title: err?.response?.data?.error || "Couldn't remove it." })
		} finally {
			setRemoveId(null)
		}
	}

	// ---- Send ----
	const [previewOpen, setPreviewOpen] = useState(false)
	const [confirmOpen, setConfirmOpen] = useState(false)
	const cancelRef = useRef<HTMLButtonElement>(null)
	const [sending, setSending] = useState(false)
	const emailProblem = !form.emailSubject.trim() ? "Add an email subject." : !stripHtml(form.emailMessage).trim() ? "Write the email message." : ""

	const reloadResults = async (id: string) => {
		const d = (await axios.get(`/api/admin/announcements/${id}`)).data?.data
		setEmailStatus(d?.emailStatus)
		setResults({ recipients: d?.recipients || [], sentAt: d?.sentAt, nextRoundAt: d?.nextRoundAt })
	}

	// Send now = the first round (up to 200) goes immediately; the rest go 200 an hour on their own.
	const runSend = async () => {
		setConfirmOpen(false)
		let id = editingId
		if (!id || dirty) id = await save()
		if (!id) return
		setSending(true)
		try {
			const r = (await axios.post(`/api/admin/announcements/${id}/send`)).data
			setSchedule(null)
			if (r.status === "sent") {
				toast({ status: r.failed > 0 ? "warning" : "success", title: `Sent to ${r.succeeded} ${r.succeeded === 1 ? "person" : "people"}.${r.failed > 0 ? ` ${r.failed} couldn't be sent.` : ""}` })
			} else {
				const next = r.nextRoundAt ? DateTime.fromISO(r.nextRoundAt).toLocaleString(DateTime.TIME_SIMPLE) : "within the hour"
				toast({
					status: "success",
					duration: 9000,
					title: r.sentNow > 0 ? `Sent to ${r.sentNow} now.` : "Queued.",
					description: `${r.remaining} more will go out automatically, ${ANNOUNCEMENT_ROUND_SIZE} an hour — next at ${next}. You can close this page.`,
				})
			}
			await reloadResults(id)
		} catch (err: any) {
			toast({ status: "error", title: err?.response?.data?.error || "Couldn't send. Try again." })
		} finally {
			setSending(false)
			refreshList()
		}
	}

	// ---- Schedule ----
	const [scheduleOpen, setScheduleOpen] = useState(false)
	const [scheduleInput, setScheduleInput] = useState("")
	const [scheduling, setScheduling] = useState(false)
	const scheduleRef = useRef<HTMLButtonElement>(null)
	const openSchedule = () => {
		setScheduleInput(schedule ? toLocalInput(schedule.at) : toLocalInput(DateTime.now().plus({ hours: 1 }).startOf("hour").toJSDate()))
		setScheduleOpen(true)
	}
	const scheduleAtIso = fromLocalInput(scheduleInput)
	const scheduleProblem = !scheduleAtIso
		? "Pick a date and time."
		: new Date(scheduleAtIso).getTime() < Date.now() + 60_000
			? "Pick a time at least a minute from now."
			: new Date(scheduleAtIso).getTime() > Date.now() + ANNOUNCEMENT_SCHEDULE_MAX_DAYS * 86_400_000
				? `Schedule at most ${ANNOUNCEMENT_SCHEDULE_MAX_DAYS} days ahead.`
				: ""
	const submitSchedule = async () => {
		if (scheduleProblem) return
		setScheduling(true)
		try {
			let id = editingId
			if (!id || dirty) id = await save()
			if (!id) return
			const r = (await axios.post(`/api/admin/announcements/${id}/schedule`, { scheduledAt: scheduleAtIso })).data
			setEmailStatus("scheduled")
			setSchedule({ at: r.scheduledAt, by: r.scheduledByEmail })
			setScheduleOpen(false)
			toast({ status: "success", title: `Scheduled for ${DateTime.fromISO(r.scheduledAt).toLocaleString(DateTime.DATETIME_MED)}.` })
			refreshList()
		} catch (err: any) {
			toast({ status: "error", title: err?.response?.data?.error || "Couldn't schedule it." })
		} finally {
			setScheduling(false)
		}
	}
	const cancelSchedule = async () => {
		if (!editingId) return
		try {
			const r = (await axios.delete(`/api/admin/announcements/${editingId}/schedule`)).data
			setEmailStatus(undefined)
			setSchedule(null)
			toast({ status: "success", title: r.message || "Schedule cancelled." })
			refreshList()
		} catch (err: any) {
			toast({ status: "error", title: err?.response?.data?.error || "Couldn't cancel the schedule." })
		}
	}

	const failedRows = results?.recipients.filter((r) => r.status === "failed") || []
	const pendingLeft = results?.recipients.filter((r) => r.status === "pending").length || 0
	const sentCount = results?.recipients.filter((r) => r.status === "sent").length || 0
	const totalCount = results?.recipients.length || 0
	const nextRound = emailStatus === "sending" && results?.nextRoundAt ? DateTime.fromISO(results.nextRoundAt) : null
	// 20 minutes past due = the cron isn't calling (or isn't set up). Shown so nobody waits for nothing.
	const roundOverdue = !!nextRound && nextRound.toMillis() < Date.now() - 20 * 60_000
	const exportCsv = () => {
		const rows = [["Email", "Name", "Status", "Reason"], ...(results?.recipients || []).map((r) => [r.email, r.name || "", r.status, r.reason || ""])]
		const csv = rows.map((row) => row.map((c) => `"${String(c).replace(/"/g, '""')}"`).join(",")).join("\n")
		const a = document.createElement("a")
		a.href = URL.createObjectURL(new Blob([csv], { type: "text/csv" }))
		a.download = `announcement-recipients-${editingId}.csv`
		a.click()
		URL.revokeObjectURL(a.href)
	}

	// Title, image and benefits come from the linked event unless the admin set their own — the same
	// resolution the event page does (`liveAnnouncementForEvent`).
	const eventMediaLead = form.linkedEvent?.leadMedia || null
	const shownMedia = form.imageUrl ? { url: form.imageUrl, type: "image" as const } : eventMediaLead
	const bannerPreview = {
		_id: "preview",
		title: form.title || form.linkedEvent?.name || "Your banner title",
		message: form.message,
		imageUrl: shownMedia?.url || "",
		...(shownMedia?.type === "video" ? { imageIsVideo: true } : {}),
		benefits: form.linkedEvent?.benefits || [],
		when: form.linkedEvent?.when || "",
		where: form.linkedEvent?.where || "",
		ctaLabel: form.ctaLabel || ANNOUNCEMENT_DEFAULT_CTA,
		linkUrl: linkTarget,
	}
	const liveNow = announcementIsLive({ isActive: form.isActive, showUntil: fromLocalInput(form.showUntil) || null })

	// ---- Layout-only derivations (read the state above; change nothing) ----
	const [listSearch, setListSearch] = useState("")
	const [listFilter, setListFilter] = useState<ListFilter>("all")
	const stats = useMemo(
		() => ({
			total: list.length,
			live: list.filter(rowIsLive).length,
			inProgress: list.filter((a) => a.emailStatus === "sending" || a.emailStatus === "scheduled").length,
			sent: list.filter((a) => a.emailStatus === "sent").length,
		}),
		[list],
	)
	const shownList = useMemo(() => {
		const q = listSearch.trim().toLowerCase()
		return list.filter((a) => rowMatches(a, listFilter) && (!q || a.title.toLowerCase().includes(q) || (a.createdByEmail || "").toLowerCase().includes(q)))
	}, [list, listSearch, listFilter])

	const bannerDone = !!(form.title.trim() || form.linkedEvent)
	const eventsDone = form.eventIds.length > 0
	const emailDone = emailLocked || emailStatus === "scheduled"
	const steps = [
		{ id: "ann-banner", step: 1, label: "Banner", meta: form.isActive ? (liveNow ? "On" : "Expired") : "Off", done: bannerDone },
		{ id: "ann-events", step: 2, label: "Events", meta: `${form.eventIds.length}`, done: eventsDone },
		{ id: "ann-email", step: 3, label: "Email", meta: emailStatus === "sent" ? "Sent" : emailStatus === "sending" ? "Sending" : emailStatus === "scheduled" ? "Scheduled" : "Not sent", done: emailDone },
	]
	const goTo = (id: string) => document.getElementById(id)?.scrollIntoView({ behavior: "smooth", block: "start" })
	const bannerState = !form.isActive ? { label: "Banner off", scheme: "gray" } : liveNow ? { label: "Banner live", scheme: "green" } : { label: "Banner expired", scheme: "gray" }
	const editorEmailBadge = emailBadge(emailStatus, schedule?.at)
	const sendBlocked = !!problem || !!emailProblem || recipientCount === 0 || loadingRecipients || attachmentsUploading || imageUploading
	// The first thing stopping a save / a send, so the admin isn't left guessing at a greyed button.
	const blocker = problem ? { when: "To save", text: problem } : !emailLocked && emailProblem ? { when: "To send", text: emailProblem } : !emailLocked && form.eventIds.length > 0 && !loadingRecipients && recipientCount === 0 ? { when: "To send", text: "None of the chosen events has a booked guest." } : null
	const thumb = shownMedia && shownMedia.type === "image" ? shownMedia.url : ""

	return (
		<>
			<Head>
				<title>Event Announcements | Jetzy Events</title>
			</Head>
			<ConsoleLayout maxW="100%">
				{view === "list" ? (
					<Box maxW="1100px" mx="auto" pb={{ base: 4, md: 8 }} color="white">
						{/* Page header */}
						<Flex justify="space-between" align={{ base: "stretch", sm: "center" }} direction={{ base: "column", sm: "row" }} gap={4} mb={6}>
							<Box minW={0}>
								<Text fontSize={{ base: "xl", md: "2xl" }} fontWeight="bold">Event Announcements</Text>
								<Text color="gray.400" fontSize="sm">A banner on past event pages, and a one-time email to everyone who booked them.</Text>
							</Box>
							<Button leftIcon={<AddIcon boxSize={3} />} {...primaryBtn} onClick={startNew} flexShrink={0} h={{ base: 11, sm: 10 }}>
								New announcement
							</Button>
						</Flex>

						{/* KPIs */}
						<SimpleGrid columns={{ base: 2, md: 4 }} spacing={3} mb={6}>
							<StatTile label="Announcements" value={loadingList ? "—" : stats.total} dot="#9CA3AF" />
							<StatTile label="Banners live" value={loadingList ? "—" : stats.live} dot="#48BB78" />
							<StatTile label="Emails in progress" value={loadingList ? "—" : stats.inProgress} hint="Scheduled or sending" dot="#ECC94B" />
							<StatTile label="Emails sent" value={loadingList ? "—" : stats.sent} dot={ORANGE} />
						</SimpleGrid>

						<Box {...panel} overflow="hidden">
							{/* Toolbar */}
							<Flex direction={{ base: "column", md: "row" }} gap={3} p={{ base: 3, md: 4 }} borderBottom="1px solid #2A2A2A" align={{ base: "stretch", md: "center" }}>
								<InputGroup maxW={{ md: "300px" }} size="md">
									<InputLeftElement pointerEvents="none"><SearchIcon color="gray.500" /></InputLeftElement>
									<Input value={listSearch} onChange={(e) => setListSearch(e.target.value)} placeholder="Search by title or creator…" autoComplete="off" {...fieldProps} />
								</InputGroup>
								<Flex gap={2} overflowX="auto" flexWrap={{ base: "nowrap", md: "wrap" }} pb={{ base: 1, md: 0 }} sx={{ scrollbarWidth: "none", "&::-webkit-scrollbar": { display: "none" } }}>
									{LIST_FILTERS.map((f) => {
										const active = listFilter === f.key
										const n = f.key === "all" ? list.length : list.filter((a) => rowMatches(a, f.key)).length
										return (
											<Button
												key={f.key}
												size="sm"
												flexShrink={0}
												borderRadius="full"
												variant={active ? "solid" : "outline"}
												bg={active ? ORANGE : "transparent"}
												color={active ? "black" : "gray.200"}
												borderColor="#3A3A3A"
												_hover={{ bg: active ? ORANGE_HOVER : "#2A2A2A" }}
												onClick={() => setListFilter(f.key)}
											>
												{f.label}
												<Text as="span" ml={1.5} opacity={0.7}>{n}</Text>
											</Button>
										)
									})}
								</Flex>
							</Flex>

							{loadingList ? (
								<HStack justify="center" py={12}><Spinner color={ORANGE} /></HStack>
							) : list.length === 0 ? (
								<VStack py={14} px={6} spacing={3} textAlign="center">
									<Flex w={12} h={12} borderRadius="full" bg="rgba(247,148,50,0.12)" align="center" justify="center"><AddIcon color={ORANGE} /></Flex>
									<Text fontWeight="semibold">No announcements yet</Text>
									<Text fontSize="sm" color="gray.400" maxW="380px">Promote an upcoming event on your past event pages and email everyone who came.</Text>
									<Button {...primaryBtn} onClick={startNew} mt={1}>Create the first one</Button>
								</VStack>
							) : shownList.length === 0 ? (
								<VStack py={12} spacing={2}>
									<Text fontSize="sm" color="gray.400">Nothing matches.</Text>
									<Button size="sm" variant="ghost" color={ORANGE} onClick={() => { setListSearch(""); setListFilter("all") }}>Clear filters</Button>
								</VStack>
							) : (
								<>
									{/* Desktop: table */}
									<Box display={{ base: "none", md: "block" }} overflowX="auto">
										<Table size="sm" variant="unstyled">
											<Thead>
												<Tr borderBottom="1px solid #2A2A2A">
													{["Announcement", "Banner", "Events", "Email", ""].map((h, i) => (
														<Th key={i} color="gray.500" fontSize="11px" letterSpacing="0.06em" py={3} px={4} textAlign={i === 2 ? "right" : "left"}>{h}</Th>
													))}
												</Tr>
											</Thead>
											<Tbody>
												{shownList.map((a) => {
													const live = rowIsLive(a)
													const eb = emailBadge(a.emailStatus, a.scheduledAt)
													const progress = a.recipientCount ? ((a.succeededCount ?? 0) / a.recipientCount) * 100 : 0
													return (
														<Tr
															key={a._id}
															borderBottom="1px solid #242424"
															cursor="pointer"
															_hover={{ bg: "whiteAlpha.50" }}
															bg={a._id === editingId ? "rgba(247,148,50,0.08)" : undefined}
															onClick={() => load(a._id)}
														>
															<Td px={4} py={3} maxW="380px">
																<Text fontWeight="semibold" fontSize="sm" noOfLines={1} title={a.title}>{a.title}</Text>
																<Text fontSize="xs" color="gray.500" noOfLines={1}>
																	{a.createdAt ? `Created ${DateTime.fromISO(a.createdAt).toLocaleString(DateTime.DATE_MED)}` : ""}
																	{a.createdByEmail ? ` by ${a.createdByEmail}` : ""}
																</Text>
															</Td>
															<Td px={4} py={3}><Badge colorScheme={live ? "green" : "gray"}>{live ? "Live" : "Off"}</Badge></Td>
															<Td px={4} py={3} textAlign="right" fontSize="sm">{a.eventCount}</Td>
															<Td px={4} py={3} minW="200px">
																<Badge colorScheme={eb.scheme} variant="subtle" textTransform="none">{eb.label}</Badge>
																{a.emailStatus === "sending" || a.emailStatus === "sent" ? (
																	<HStack spacing={2} mt={1.5} maxW="200px">
																		<Progress value={progress} colorScheme="orange" size="xs" borderRadius="full" flex="1" bg="#2A2A2A" />
																		<Text fontSize="11px" color="gray.400" flexShrink={0}>{a.succeededCount ?? 0}/{a.recipientCount ?? 0}</Text>
																	</HStack>
																) : null}
															</Td>
															<Td px={4} py={3} textAlign="right" onClick={(e) => e.stopPropagation()}>
																<HStack justify="flex-end" spacing={1}>
																	<Button size="sm" {...outlineBtn} isLoading={loadingId === a._id} onClick={() => load(a._id)}>Open</Button>
																	<Tooltip label="Remove" hasArrow openDelay={300}>
																		<IconButton size="sm" variant="ghost" color="red.300" _hover={{ bg: "rgba(245,101,101,0.12)" }} aria-label="Remove announcement" icon={<DeleteIcon />} onClick={() => setRemoveId(a._id)} />
																	</Tooltip>
																</HStack>
															</Td>
														</Tr>
													)
												})}
											</Tbody>
										</Table>
									</Box>

									{/* Phone: cards */}
									<VStack display={{ base: "flex", md: "none" }} align="stretch" spacing={0}>
										{shownList.map((a) => {
											const live = rowIsLive(a)
											const eb = emailBadge(a.emailStatus, a.scheduledAt)
											const progress = a.recipientCount ? ((a.succeededCount ?? 0) / a.recipientCount) * 100 : 0
											return (
												<Box key={a._id} px={4} py={4} borderBottom="1px solid #242424" bg={a._id === editingId ? "rgba(247,148,50,0.08)" : undefined}>
													<Text fontWeight="semibold" noOfLines={2} mb={2}>{a.title}</Text>
													<Flex gap={1.5} wrap="wrap" mb={2}>
														<Badge colorScheme={live ? "green" : "gray"}>{live ? "Banner live" : "Banner off"}</Badge>
														<Badge colorScheme={eb.scheme} variant="subtle" textTransform="none">{eb.label}</Badge>
													</Flex>
													{a.emailStatus === "sending" || a.emailStatus === "sent" ? (
														<HStack spacing={2} mb={2}>
															<Progress value={progress} colorScheme="orange" size="xs" borderRadius="full" flex="1" bg="#2A2A2A" />
															<Text fontSize="xs" color="gray.400" flexShrink={0}>{a.succeededCount ?? 0}/{a.recipientCount ?? 0} emailed</Text>
														</HStack>
													) : null}
													<Text fontSize="xs" color="gray.500" mb={3}>
														{a.eventCount} {a.eventCount === 1 ? "event" : "events"}
														{a.createdAt ? ` · ${DateTime.fromISO(a.createdAt).toLocaleString(DateTime.DATE_MED)}` : ""}
														{a.createdByEmail ? ` · ${a.createdByEmail}` : ""}
													</Text>
													<HStack spacing={2}>
														<Button flex="1" h={10} {...outlineBtn} isLoading={loadingId === a._id} onClick={() => load(a._id)}>Open</Button>
														<IconButton h={10} w={10} variant="outline" borderColor="#3A3A3A" color="red.300" aria-label="Remove announcement" icon={<DeleteIcon />} onClick={() => setRemoveId(a._id)} />
													</HStack>
												</Box>
											)
										})}
									</VStack>
								</>
							)}
						</Box>
					</Box>
				) : (
					<Box maxW="1200px" mx="auto" pb={{ base: "120px", lg: 10 }} color="white">
						{/* Editor header */}
						<Button variant="ghost" size="sm" leftIcon={<ArrowBackIcon />} color="gray.300" _hover={{ bg: "#1E1E1E", color: "white" }} px={2} ml={-2} mb={2} onClick={backToList}>
							All announcements
						</Button>
						<Flex justify="space-between" align="flex-start" gap={3} mb={4}>
							<Box minW={0} flex="1">
								<Text fontSize={{ base: "xl", md: "2xl" }} fontWeight="bold" noOfLines={2} sx={{ overflowWrap: "anywhere" }}>
									{editingId ? form.title || form.linkedEvent?.name || "Announcement" : "New announcement"}
								</Text>
								<Flex gap={1.5} mt={2} wrap="wrap">
									<Badge colorScheme={bannerState.scheme}>{bannerState.label}</Badge>
									<Badge colorScheme={editorEmailBadge.scheme} variant="subtle" textTransform="none">{editorEmailBadge.label}</Badge>
									{dirty ? <Badge colorScheme="orange" variant="outline">Unsaved changes</Badge> : null}
								</Flex>
							</Box>
							{editingId ? (
								<Tooltip label="Remove announcement" hasArrow openDelay={300}>
									<IconButton variant="ghost" color="red.300" _hover={{ bg: "rgba(245,101,101,0.12)" }} aria-label="Remove announcement" icon={<DeleteIcon />} onClick={() => setRemoveId(editingId)} />
								</Tooltip>
							) : null}
						</Flex>

						{/* Step navigation — sticks while scrolling the form */}
						<Flex
							position="sticky"
							top={0}
							zIndex={20}
							bg="#090C10"
							py={2.5}
							mb={5}
							gap={2}
							overflowX="auto"
							mx={{ base: -4, sm: 0 }}
							px={{ base: 4, sm: 0 }}
							borderBottom="1px solid #232323"
							sx={{ scrollbarWidth: "none", "&::-webkit-scrollbar": { display: "none" } }}
						>
							{steps.map((s) => (
								<Button
									key={s.id}
									size="sm"
									h={9}
									flexShrink={0}
									borderRadius="full"
									variant="outline"
									borderColor={s.done ? "rgba(247,148,50,0.6)" : "#3A3A3A"}
									color="white"
									_hover={{ bg: "#1E1E1E" }}
									pl={1.5}
									leftIcon={<StepDot step={s.step} done={s.done} size={6} />}
									onClick={() => goTo(s.id)}
								>
									{s.label}
									<Text as="span" ml={1.5} color="gray.400" fontWeight="normal">{s.meta}</Text>
								</Button>
							))}
						</Flex>

						<Grid templateColumns={{ base: "minmax(0, 1fr)", lg: "minmax(0, 1fr) 320px" }} gap={6} alignItems="start">
							<Box minW={0}>
								{/* 1. Banner */}
								<SectionCard id="ann-banner" step={1} done={bannerDone} title="Banner" description="Shown at the top of each chosen event page. Visitors can close it.">
									<GroupLabel>Live preview</GroupLabel>
									<Box bg="#090C10" p={{ base: 2, md: 3 }} borderRadius="lg" border="1px solid #242424" mb={6}>
										<EventAnnouncementBanner key={JSON.stringify(bannerPreview)} announcement={bannerPreview} preview />
									</Box>

									<GroupLabel>What it promotes</GroupLabel>
									<FieldLabel hint="The banner button and the email button go to this event. Only events that haven't ended are listed.">Event to promote</FieldLabel>
									<LinkedEventPicker selected={form.linkedEvent} onPick={pickLinkedEvent} />
									{form.linkedEvent ? (
										<Box mt={3} bg="rgba(247,148,50,0.08)" border="1px solid rgba(247,148,50,0.35)" borderRadius="lg" p={3}>
											<Flex align="flex-start" gap={3}>
												<Box flex="1" minW={0}>
													<Text fontSize="sm" fontWeight="semibold" noOfLines={2}>{form.linkedEvent.name}</Text>
													<Text fontSize="xs" color="gray.400" mt={0.5}>
														{[form.linkedEvent.when, form.linkedEvent.where].filter(Boolean).join(" · ") || eventShortDate(form.linkedEvent)}
													</Text>
												</Box>
												<Button size="xs" variant="ghost" color="gray.300" onClick={() => set("linkedEvent", null)} flexShrink={0}>Remove</Button>
											</Flex>
											<Text fontSize="xs" color="gray.400" mt={2}>
												The banner uses this event&apos;s name, image, date, place and benefits automatically — and keeps up if the event is edited.
												{form.linkedEvent.benefits && form.linkedEvent.benefits.length > 0 ? ` Benefits shown: ${form.linkedEvent.benefits.join(", ")}.` : " This event has no benefits to show."}
											</Text>
										</Box>
									) : (
										<Box mt={4}>
											<FieldLabel hint="Optional — use this only if the button should go somewhere other than an event.">…or a link instead</FieldLabel>
											<Input value={form.linkUrl} onChange={(e) => set("linkUrl", e.target.value)} placeholder="https://…" inputMode="url" {...fieldProps} />
										</Box>
									)}

									<Box h="1px" bg="#2A2A2A" my={6} />
									<GroupLabel>Content</GroupLabel>
									<Box mb={4}>
										<FieldLabel counter={`${form.title.length}/${ANNOUNCEMENT_TITLE_MAX}`}>
											{form.linkedEvent ? "Title (optional — leave empty to use the event's name)" : "Title"}
										</FieldLabel>
										<Input value={form.title} maxLength={ANNOUNCEMENT_TITLE_MAX} onChange={(e) => set("title", e.target.value)} placeholder={form.linkedEvent?.name || "Join us at the Jetzy Holiday Party!"} {...fieldProps} />
									</Box>
									<Box mb={4}>
										<FieldLabel counter={`${form.message.length}/${ANNOUNCEMENT_MESSAGE_MAX}`} hint="The banner shows up to 3 lines.">Message (optional)</FieldLabel>
										<Textarea value={form.message} maxLength={ANNOUNCEMENT_MESSAGE_MAX} onChange={(e) => set("message", e.target.value)} rows={3} placeholder="Celebrate the season with the Jetzy community…" {...fieldProps} />
									</Box>
									<SimpleGrid columns={{ base: 1, md: 2 }} spacing={4}>
										<Box>
											<FieldLabel counter={`${form.ctaLabel.length}/${ANNOUNCEMENT_CTA_MAX}`}>Button text</FieldLabel>
											<Input value={form.ctaLabel} maxLength={ANNOUNCEMENT_CTA_MAX} onChange={(e) => set("ctaLabel", e.target.value)} placeholder={ANNOUNCEMENT_DEFAULT_CTA} {...fieldProps} />
										</Box>
										<Box>
											<FieldLabel>Show until (optional)</FieldLabel>
											<Input type="datetime-local" value={form.showUntil} onChange={(e) => set("showUntil", e.target.value)} {...fieldProps} sx={{ ...inputSx, colorScheme: "dark" }} />
										</Box>
									</SimpleGrid>

									<Box h="1px" bg="#2A2A2A" my={6} />
									<GroupLabel>Image</GroupLabel>
									<Flex gap={4} align={{ base: "flex-start", sm: "center" }} direction={{ base: "column", sm: "row" }}>
										<Flex w={{ base: "100%", sm: "120px" }} h={{ base: "140px", sm: "80px" }} flexShrink={0} borderRadius="lg" bg="#090C10" border="1px dashed #3A3A3A" align="center" justify="center" overflow="hidden">
											{thumb ? (
												// eslint-disable-next-line @next/next/no-img-element
												<img src={thumb} alt="" style={{ width: "100%", height: "100%", objectFit: "contain" }} />
											) : (
												<Text fontSize="xs" color="gray.500" px={2} textAlign="center">{shownMedia?.type === "video" ? "Event video" : "No image"}</Text>
											)}
										</Flex>
										<Box flex="1" minW={0}>
											<Text fontSize="xs" color="gray.400" mb={2}>
												{form.imageUrl
													? "Using the image you uploaded."
													: eventMediaLead
														? "Using the event's own image. Upload one only if you want a different picture."
														: form.linkedEvent
															? "This event has no image. You can upload one (optional)."
															: "Optional."}
											</Text>
											<HStack spacing={2} wrap="wrap">
												<input ref={imageInput} type="file" accept="image/*" hidden onChange={(e) => onImagePicked(e.target.files?.[0])} />
												<Button size="sm" {...outlineBtn} isLoading={imageUploading} onClick={() => imageInput.current?.click()}>
													{form.imageUrl ? "Replace image" : eventMediaLead ? "Use a different image" : "Upload image"}
												</Button>
												{form.imageUrl && (
													<Button size="sm" variant="ghost" color="gray.400" onClick={() => set("imageUrl", "")}>
														{eventMediaLead ? "Use the event's image" : "Remove"}
													</Button>
												)}
											</HStack>
										</Box>
									</Flex>

									<Box h="1px" bg="#2A2A2A" my={6} />
									<Flex align="center" gap={4} bg="#141414" border="1px solid #2A2A2A" borderRadius="lg" px={4} py={3}>
										<Box flex="1" minW={0}>
											<Text fontSize="sm" fontWeight="medium">Show the banner on event pages</Text>
											<Text fontSize="xs" color={form.isActive && !liveNow ? "orange.300" : "gray.500"}>
												{!form.isActive
													? "Banner is off — nobody sees it."
													: liveNow
														? "Banner is on."
														: "Banner is on, but the show-until date has passed, so it won't show."}
											</Text>
										</Box>
										<Switch size="lg" colorScheme="orange" isChecked={form.isActive} onChange={(e) => set("isActive", e.target.checked)} aria-label="Show the banner" />
									</Flex>
								</SectionCard>

								{/* 2. Events */}
								<SectionCard
									id="ann-events"
									step={2}
									done={eventsDone}
									title="Show it on these events"
									description={
										<>
											Past events created by Jetzy admins only — hosts&apos; events never show here.{" "}
											{chosenNotListed > 0 ? `${chosenNotListed} chosen earlier ${chosenNotListed === 1 ? "isn't" : "aren't"} in this list any more and stay${chosenNotListed === 1 ? "s" : ""} chosen.` : ""}
										</>
									}
									right={<Badge colorScheme="orange" variant="subtle" fontSize="xs" px={2} py={0.5}>{form.eventIds.length} chosen</Badge>}
								>
									{form.isActive && sharing.length > 0 && (
										<Flex mb={4} gap={2} align="flex-start" bg="rgba(66,153,225,0.08)" border="1px solid rgba(66,153,225,0.35)" borderRadius="md" px={3} py={2.5}>
											<Text fontSize="xs" color="blue.100">
												<strong>{sharing.length} other live {sharing.length === 1 ? "announcement also shows" : "announcements also show"}</strong> on some of these events
												{` (${sharing.slice(0, 3).map((a) => `“${a.title}”`).join(", ")}${sharing.length > 3 ? ` +${sharing.length - 3}` : ""}).`}{" "}
												Those pages show the banners as slides — soonest event first, at most {ANNOUNCEMENT_MAX_SLIDES}.
											</Text>
										</Flex>
									)}
									<InputGroup mb={3}>
										<InputLeftElement pointerEvents="none"><SearchIcon color="gray.500" /></InputLeftElement>
										<Input value={pastSearch} onChange={(e) => setPastSearch(e.target.value)} placeholder="Search past events…" autoComplete="off" {...fieldProps} />
									</InputGroup>
									{/* Year the event took place. "Select all" acts on the year shown. */}
									<Flex gap={2} overflowX="auto" flexWrap={{ base: "nowrap", md: "wrap" }} mb={3} pb={{ base: 1, md: 0 }} sx={{ scrollbarWidth: "none", "&::-webkit-scrollbar": { display: "none" } }}>
										{[["all", listedPast.length] as const, ...pastYears].map(([y, n]) => {
											const active = pastYear === y
											return (
												<Button
													key={String(y)}
													size="sm"
													flexShrink={0}
													borderRadius="full"
													variant={active ? "solid" : "outline"}
													bg={active ? ORANGE : "transparent"}
													color={active ? "black" : "gray.200"}
													borderColor="#3A3A3A"
													_hover={{ bg: active ? ORANGE_HOVER : "#2A2A2A" }}
													onClick={() => setPastYear(y)}
												>
													{y === "all" ? "All years" : y}
													<Text as="span" ml={1.5} opacity={0.7}>{n}</Text>
												</Button>
											)
										})}
									</Flex>
									{unknownCount > 0 && (
										<Checkbox isChecked={includeUnknown} onChange={(e) => setIncludeUnknown(e.target.checked)} colorScheme="orange" size="sm" mb={3} color="gray.300">
											Include {unknownCount} older {unknownCount === 1 ? "event" : "events"} with no creator recorded
										</Checkbox>
									)}
									<Box border="1px solid #2E2E2E" borderRadius="lg" overflow="hidden">
										<Flex align="center" justify="space-between" gap={2} px={3} py={2} bg="#141414" borderBottom="1px solid #2A2A2A" wrap="wrap">
											<Text fontSize="xs" color="gray.400">
												{visiblePast.length} {visiblePast.length === 1 ? "event" : "events"} listed · {visiblePast.filter((e) => chosen.has(e._id)).length} chosen here
											</Text>
											<HStack spacing={1}>
												<Button size="xs" {...primaryBtn} onClick={selectAllVisible} isDisabled={visiblePast.length === 0}>
													{pastSearch.trim()
														? `Select these ${visiblePast.length}`
														: pastYear !== "all"
															? `Select all ${visiblePast.length} from ${pastYear}`
															: `Select all ${visiblePast.length} past events`}
												</Button>
												<Button size="xs" variant="ghost" color="gray.300" _hover={{ bg: "#2A2A2A" }} onClick={selectNoneVisible}>
													{pastSearch.trim() ? "Unselect these" : pastYear !== "all" ? `Unselect ${pastYear}` : "Clear"}
												</Button>
											</HStack>
										</Flex>
										<Box maxH={{ base: "55vh", md: "360px" }} overflowY="auto">
											{loadingPast ? (
												<HStack justify="center" py={8}><Spinner size="sm" color={ORANGE} /></HStack>
											) : visiblePast.length === 0 ? (
												<Text color="gray.500" fontSize="sm" textAlign="center" py={8}>No past events match.</Text>
											) : (
												visiblePast.map((e) => (
													<Flex key={e._id} as="button" type="button" w="100%" textAlign="left" align="center" gap={3} px={3} py={2.5} minH="52px" borderBottom="1px solid #242424" bg={chosen.has(e._id) ? "rgba(247,148,50,0.10)" : "transparent"} _hover={{ bg: chosen.has(e._id) ? "rgba(247,148,50,0.14)" : "whiteAlpha.50" }} onClick={() => toggleEvent(e._id)}>
														<Checkbox isChecked={chosen.has(e._id)} pointerEvents="none" colorScheme="orange" aria-hidden />
														<Box minW={0} flex="1">
															<Text fontSize="sm" noOfLines={1}>{e.name}</Text>
															<Text fontSize="xs" color="gray.500">
																{eventShortDate(e)}
																{e.privacy === "private" ? " · Private" : ""}
																{e.creatorUnknown ? " · No creator recorded" : ""}
															</Text>
														</Box>
													</Flex>
												))
											)}
										</Box>
									</Box>
								</SectionCard>

								{/* 3. Email */}
								<SectionCard
									id="ann-email"
									step={3}
									done={emailDone}
									title="Email the guests"
									description="Goes to everyone with a booking on the chosen events (checked-in included; cancelled and pending requests left out). Someone who booked several gets one email. Sent once."
									right={<Badge colorScheme={editorEmailBadge.scheme} variant="subtle" textTransform="none" display={{ base: "none", sm: "inline-block" }}>{editorEmailBadge.label}</Badge>}
								>
									{emailLocked ? (
										<Box bg="#090C10" border="1px solid #2E2E2E" borderRadius="lg" p={4}>
											<Text fontSize="sm" mb={1}><strong>{form.emailSubject}</strong></Text>
											<Text fontSize="sm" color="gray.300" mb={3}>
												{emailStatus === "sent" ? (
													<>Sent{results?.sentAt ? ` ${DateTime.fromISO(results.sentAt).toLocaleString(DateTime.DATETIME_MED)}` : ""} — {sentCount} delivered to SendGrid{failedRows.length ? `, ${failedRows.length} not sent` : ""}.</>
												) : (
													<>
														Sending {ANNOUNCEMENT_ROUND_SIZE} an hour — {sentCount + failedRows.length} of {totalCount} done, {pendingLeft} to go
														{nextRound ? <> · next round {nextRound.toLocaleString(DateTime.DATETIME_MED)}</> : null}
														{` (about ${announcementRoundsLeft(pendingLeft)} more ${announcementRoundsLeft(pendingLeft) === 1 ? "round" : "rounds"}).`} This runs on its own; you can close the page.
													</>
												)}
											</Text>
											{emailStatus === "sending" && (
												<Progress value={totalCount ? ((sentCount + failedRows.length) / totalCount) * 100 : 0} colorScheme="orange" size="sm" borderRadius="md" mb={3} bg="#2A2A2A" />
											)}
											{roundOverdue && (
												<Text fontSize="xs" color="orange.300" mb={3}>
													The next round is overdue — the automatic sender may not be running. Tell the dev team to check the announcements cron.
												</Text>
											)}
											<HStack spacing={2} wrap="wrap">
												{emailStatus === "sending" && editingId && (
													<Button size="sm" {...outlineBtn} onClick={() => reloadResults(editingId)}>Refresh</Button>
												)}
												<Button size="sm" {...outlineBtn} onClick={exportCsv} isDisabled={!results?.recipients.length}>Download list (CSV)</Button>
											</HStack>
											{failedRows.length > 0 && (
												<Box mt={3} maxH="160px" overflowY="auto">
													{failedRows.slice(0, 100).map((r) => (
														<Text key={r.email} fontSize="xs" color="red.300" sx={{ overflowWrap: "anywhere" }}>{r.email} — {r.reason}</Text>
													))}
												</Box>
											)}
										</Box>
									) : (
										<>
											<Box mb={4}>
												<Flex justify="space-between" align="center" mb={1.5} gap={2}>
													<Text fontSize="sm" fontWeight="medium" color="gray.100">Subject</Text>
													<Button size="xs" variant="ghost" color={ORANGE} onClick={prefillEmail} isDisabled={!form.title.trim() && !form.linkedEvent}>Fill from the banner</Button>
												</Flex>
												<Input value={form.emailSubject} onChange={(e) => set("emailSubject", e.target.value)} placeholder="You're invited: Jetzy Holiday Party" {...fieldProps} />
											</Box>
											<FieldLabel>Message</FieldLabel>
											<Box mb={2}>
												<RichTextEditor hideImageButton value={form.emailMessage} onChange={(v) => set("emailMessage", v)} placeholder="Write your message…" />
											</Box>
											<EmailBodyNotice html={form.emailMessage} />
											<Checkbox isChecked={form.greetByName} onChange={(e) => set("greetByName", e.target.checked)} mb={4} color="gray.300" size="sm" colorScheme="orange">
												Greet each person by name
											</Checkbox>
											<BlastAttachmentPicker attachments={form.attachments} onChange={(a) => set("attachments", a)} onUploadingChange={setAttachmentsUploading} />

											<Box mt={4} bg="#090C10" border="1px solid #2E2E2E" borderRadius="lg" px={4} py={3}>
												<Flex justify="space-between" align="center" gap={2} wrap="wrap">
													<Text fontSize="sm">
														{form.eventIds.length === 0
															? "Pick events to see who gets it."
															: loadingRecipients
																? "Counting guests…"
																: <><strong>{recipientCount}</strong> {recipientCount === 1 ? "person" : "people"} will get this email</>}
													</Text>
													{recipientCount > 0 && (
														<Button size="xs" variant="ghost" color="gray.300" onClick={() => setShowRecipients((v) => !v)}>{showRecipients ? "Hide list" : "Show list"}</Button>
													)}
												</Flex>
												{showRecipients && recipientData?.data && (
													<Box mt={2} maxH="220px" overflowY="auto">
														{recipientData.data.slice(0, 500).map((p) => (
															<Text key={p.email} fontSize="xs" color="gray.400" noOfLines={1}>
																{p.name ? `${p.name} · ` : ""}{p.email} <Text as="span" color="gray.600">— {p.events.slice(0, 3).join(", ")}{p.events.length > 3 ? ` +${p.events.length - 3}` : ""}</Text>
															</Text>
														))}
														{recipientData.data.length > 500 && <Text fontSize="xs" color="gray.500">…and {recipientData.data.length - 500} more</Text>}
													</Box>
												)}
											</Box>
										</>
									)}

									{schedule && emailStatus === "scheduled" && (
										<Flex mt={4} bg="rgba(247,148,50,0.10)" border="1px solid rgba(247,148,50,0.6)" borderRadius="lg" px={4} py={3} gap={3} align={{ base: "stretch", sm: "center" }} direction={{ base: "column", sm: "row" }}>
											<Text fontSize="sm" flex="1" minW={0}>
												Scheduled for <strong>{DateTime.fromISO(schedule.at).toLocaleString(DateTime.DATETIME_MED)}</strong>
												{schedule.by ? <> by {schedule.by}</> : null}. You can still edit the email until then. The guest list is taken when it starts.
											</Text>
											<HStack flexShrink={0}>
												<Button size="sm" {...orangeOutlineBtn} onClick={openSchedule}>Change time</Button>
												<Button size="sm" variant="ghost" color="gray.300" onClick={cancelSchedule}>Cancel schedule</Button>
											</HStack>
										</Flex>
									)}
									{!emailLocked && recipientCount > ANNOUNCEMENT_ROUND_SIZE && (
										<Text mt={3} fontSize="xs" color="gray.400">
											To protect email delivery it goes out {ANNOUNCEMENT_ROUND_SIZE} an hour: {recipientCount} people ≈ {announcementRoundsLeft(recipientCount)} hours.
										</Text>
									)}
								</SectionCard>
							</Box>

							{/* Summary + actions — sticky beside the form on desktop, after it on a phone */}
							<Box position={{ lg: "sticky" }} top={{ lg: "72px" }} minW={0}>
								<Box {...panel} p={4} mb={5}>
									<Text fontWeight="semibold" mb={3}>Summary</Text>
									<VStack align="stretch" spacing={2.5}>
										<SummaryRow label="Promotes">
											<Text noOfLines={2}>{form.linkedEvent?.name || (form.linkUrl.trim() ? form.linkUrl.trim() : <Text as="span" color="gray.500">Nothing yet</Text>)}</Text>
										</SummaryRow>
										<SummaryRow label="Banner"><Badge colorScheme={bannerState.scheme}>{bannerState.label}</Badge></SummaryRow>
										<SummaryRow label="Shows on">{form.eventIds.length} {form.eventIds.length === 1 ? "event" : "events"}</SummaryRow>
										<SummaryRow label="Recipients">
											{emailLocked ? totalCount : form.eventIds.length === 0 ? "—" : loadingRecipients ? <Spinner size="xs" color={ORANGE} /> : recipientCount}
										</SummaryRow>
										<SummaryRow label="Email">
											{emailStatus === "sending" ? `Sending · ${sentCount + failedRows.length}/${totalCount}` : editorEmailBadge.label.replace(/^Email /, "").replace(/^./, (c) => c.toUpperCase())}
										</SummaryRow>
									</VStack>

									{blocker ? (
										<Flex mt={4} gap={2} align="flex-start" bg="rgba(236,201,75,0.08)" border="1px solid rgba(236,201,75,0.3)" borderRadius="md" px={3} py={2}>
											<WarningTwoIcon color="yellow.300" boxSize={3.5} mt={0.5} flexShrink={0} />
											<Text fontSize="xs" color="yellow.100"><strong>{blocker.when}:</strong> {blocker.text}</Text>
										</Flex>
									) : null}

									{/* Desktop actions. A phone gets the bar pinned to the bottom instead. */}
									<VStack display={{ base: "none", lg: "flex" }} align="stretch" spacing={2} mt={5}>
										<Button {...orangeOutlineBtn} isLoading={saving} isDisabled={!dirty && !!editingId} onClick={save}>
											{editingId ? "Save changes" : "Save & publish banner"}
										</Button>
										{!emailLocked && (
											<>
												<Box h="1px" bg="#2A2A2A" my={2} />
												<Button {...primaryBtn} isLoading={sending} isDisabled={sendBlocked} onClick={() => setConfirmOpen(true)}>
													Send now{recipientCount ? ` to ${recipientCount}` : ""}
												</Button>
												{!schedule && (
													<Button {...outlineBtn} isDisabled={sendBlocked} onClick={openSchedule}>Schedule…</Button>
												)}
												<Button variant="ghost" color="gray.300" _hover={{ bg: "#2A2A2A" }} onClick={() => setPreviewOpen(true)} isDisabled={!!emailProblem}>
													Preview &amp; test email
												</Button>
											</>
										)}
									</VStack>
								</Box>
							</Box>
						</Grid>
					</Box>
				)}

				{/* Phone action bar — pinned to the bottom of the editor */}
				{view === "editor" && (
					<Box
						display={{ base: "block", lg: "none" }}
						position="fixed"
						bottom={0}
						left={0}
						right={0}
						zIndex={30}
						bg="rgba(9,12,16,0.96)"
						backdropFilter="blur(8px)"
						borderTop="1px solid #2A2A2A"
						px={4}
						pt={3}
						pb="calc(12px + env(safe-area-inset-bottom))"
					>
						<HStack spacing={2}>
							<Button flex="1" h={11} {...orangeOutlineBtn} isLoading={saving} isDisabled={!dirty && !!editingId} onClick={save}>
								{editingId ? "Save" : "Save & publish"}
							</Button>
							{!emailLocked && (
								<>
									<Button flex="1" h={11} {...primaryBtn} isLoading={sending} isDisabled={sendBlocked} onClick={() => setConfirmOpen(true)}>
										Send{recipientCount ? ` to ${recipientCount}` : ""}
									</Button>
									<Menu placement="top-end">
										<MenuButton as={IconButton} h={11} w={11} minW={11} {...outlineBtn} aria-label="More email actions" icon={<ChevronUpIcon boxSize={5} />} />
										<MenuList bg="#1E1E1E" borderColor="#333" color="white" zIndex={40}>
											<MenuItem bg="transparent" _hover={{ bg: "#2A2A2A" }} isDisabled={!!emailProblem} onClick={() => setPreviewOpen(true)}>
												Preview &amp; test email
											</MenuItem>
											{!schedule && (
												<MenuItem bg="transparent" _hover={{ bg: "#2A2A2A" }} isDisabled={sendBlocked} onClick={openSchedule}>
													Schedule…
												</MenuItem>
											)}
											<MenuItem bg="transparent" _hover={{ bg: "#2A2A2A" }} onClick={() => goTo("ann-email")}>
												Go to the email
											</MenuItem>
										</MenuList>
									</Menu>
								</>
							)}
						</HStack>
					</Box>
				)}

				<BlastPreviewModal
					isOpen={previewOpen}
					onClose={() => setPreviewOpen(false)}
					subject={form.emailSubject || "(no subject)"}
					message={form.emailMessage}
					eventName={form.linkedEvent?.name || ""}
					eventLink={linkTarget}
					event={form.linkedEvent}
					emailType="custom"
					attachments={form.attachments}
					greetByName={form.greetByName}
					footerContact={emailFooterContactLine()}
					senderLabel="Jetzy"
					targetType="all"
					status="all"
					hostName={(session?.user as any)?.name}
					hostEmail={(session?.user as any)?.email}
					onSendTest={async (testTo) => (await axios.post("/api/admin/announcements/test-send", { ...toPayload(form), testTo })).data}
				/>

				<AlertDialog isOpen={confirmOpen} leastDestructiveRef={cancelRef} onClose={() => setConfirmOpen(false)} isCentered>
					<AlertDialogOverlay>
						<AlertDialogContent bg="#1E1E1E" color="white" mx={4}>
							<AlertDialogHeader>Email {recipientCount} {recipientCount === 1 ? "person" : "people"}?</AlertDialogHeader>
							<AlertDialogBody>
								<Text fontSize="sm" color="gray.300">
									&ldquo;{form.emailSubject}&rdquo;{form.linkedEvent ? <> about <strong>{form.linkedEvent.name}</strong></> : null} goes to everyone who booked any of the {form.eventIds.length} chosen {form.eventIds.length === 1 ? "event" : "events"}, from <strong>Jetzy</strong>. It can only be sent once and can&apos;t be undone.
								</Text>
								{recipientCount > ANNOUNCEMENT_ROUND_SIZE && (
									<Text fontSize="sm" color="gray.300" mt={2}>
										The first {ANNOUNCEMENT_ROUND_SIZE} go now; the rest go {ANNOUNCEMENT_ROUND_SIZE} an hour on their own (≈{announcementRoundsLeft(recipientCount)} hours in all).
									</Text>
								)}
								{dirty && <Text fontSize="xs" color="orange.300" mt={2}>Your changes are saved first.</Text>}
							</AlertDialogBody>
							<AlertDialogFooter gap={2}>
								<Button ref={cancelRef} variant="ghost" color="white" onClick={() => setConfirmOpen(false)}>Cancel</Button>
								<Button bg="#F79432" color="black" _hover={{ bg: "#E68422" }} onClick={runSend}>Send now</Button>
							</AlertDialogFooter>
						</AlertDialogContent>
					</AlertDialogOverlay>
				</AlertDialog>

				<AlertDialog isOpen={scheduleOpen} leastDestructiveRef={scheduleRef} onClose={() => !scheduling && setScheduleOpen(false)} isCentered>
					<AlertDialogOverlay>
						<AlertDialogContent bg="#1E1E1E" color="white" mx={4}>
							<AlertDialogHeader>{schedule ? "Change the send time" : "Schedule the email"}</AlertDialogHeader>
							<AlertDialogBody>
								<Text fontSize="sm" color="gray.300" mb={3}>
									Pick when it starts, in your time zone ({DateTime.local().toFormat("ZZZZ")}). The guest list is taken at that moment, then it goes out {ANNOUNCEMENT_ROUND_SIZE} an hour.
								</Text>
								<Input type="datetime-local" value={scheduleInput} onChange={(e) => setScheduleInput(e.target.value)} {...fieldProps} sx={{ ...inputSx, colorScheme: "dark" }} />
								{scheduleInput && scheduleProblem && <Text fontSize="xs" color="red.300" mt={2}>{scheduleProblem}</Text>}
								{dirty && <Text fontSize="xs" color="orange.300" mt={2}>Your changes are saved first.</Text>}
							</AlertDialogBody>
							<AlertDialogFooter gap={2}>
								<Button ref={scheduleRef} variant="ghost" color="white" onClick={() => setScheduleOpen(false)} isDisabled={scheduling}>Cancel</Button>
								<Button bg="#F79432" color="black" _hover={{ bg: "#E68422" }} onClick={submitSchedule} isLoading={scheduling} isDisabled={!!scheduleProblem}>
									{schedule ? "Save new time" : "Schedule"}
								</Button>
							</AlertDialogFooter>
						</AlertDialogContent>
					</AlertDialogOverlay>
				</AlertDialog>

				<AlertDialog isOpen={!!removeId} leastDestructiveRef={removeRef} onClose={() => setRemoveId(null)} isCentered>
					<AlertDialogOverlay>
						<AlertDialogContent bg="#1E1E1E" color="white" mx={4}>
							<AlertDialogHeader>Remove this announcement?</AlertDialogHeader>
							<AlertDialogBody>
								<Text fontSize="sm" color="gray.300">
									&ldquo;{list.find((a) => a._id === removeId)?.title}&rdquo; disappears from every event page. Emails already sent stay sent.
								</Text>
							</AlertDialogBody>
							<AlertDialogFooter gap={2}>
								<Button ref={removeRef} variant="ghost" color="white" onClick={() => setRemoveId(null)}>Cancel</Button>
								<Button colorScheme="red" onClick={remove}>Remove</Button>
							</AlertDialogFooter>
						</AlertDialogContent>
					</AlertDialogOverlay>
				</AlertDialog>
			</ConsoleLayout>
		</>
	)
}

export const getServerSideProps: GetServerSideProps = async (context) => {
	return await adminOnly(context)
}
