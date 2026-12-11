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
	HStack,
	Input,
	InputGroup,
	InputLeftElement,
	Progress,
	Radio,
	Spinner,
	Switch,
	Text,
	Textarea,
	VStack,
	useToast,
} from "@chakra-ui/react"
import { SearchIcon } from "@chakra-ui/icons"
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
}

const PHONE = "@media screen and (max-width: 47.99em)"
const inputSx = { [PHONE]: { fontSize: "16px" } }
const card = { bg: "#1E1E1E", border: "1px solid #434343", borderRadius: "2xl", p: { base: 4, md: 5 }, mb: 5 }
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
			<Box maxH="220px" overflowY="auto" border="1px solid #333" borderRadius="lg">
				{isFetching && events.length === 0 ? (
					<HStack justify="center" py={6}><Spinner size="sm" color="#F79432" /></HStack>
				) : events.length === 0 ? (
					<Text color="gray.500" fontSize="sm" textAlign="center" py={6}>No events match.</Text>
				) : (
					events.map((e) => {
						const checked = selected?._id === e._id
						return (
							<Flex key={e._id} as="button" type="button" w="100%" textAlign="left" align="center" gap={3} px={3} py={2} borderBottom="1px solid #2a2a2a" bg={checked ? "rgba(247,148,50,0.10)" : "transparent"} _hover={{ bg: "whiteAlpha.50" }} onClick={() => onPick(e)}>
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

export default function AnnouncementsPage() {
	const toast = useToast({ position: "top" })
	const queryClient = useQueryClient()
	const { data: session } = useSession()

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
	const startNew = () => {
		if (!confirmDiscard()) return
		setEditingId(null)
		setForm(EMPTY_FORM)
		setSaved(snapshot(EMPTY_FORM))
		setEmailStatus(undefined)
		setResults(null)
		setSchedule(null)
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
			window.scrollTo({ top: 0, behavior: "smooth" })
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
				setEditingId(null)
				setForm(EMPTY_FORM)
				setSaved(snapshot(EMPTY_FORM))
				setEmailStatus(undefined)
				setResults(null)
				setSchedule(null)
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

	return (
		<>
			<Head>
				<title>Event Announcements | Jetzy Events</title>
			</Head>
			<ConsoleLayout maxW="100%">
				<Box maxW="900px" mx="auto" px={{ base: 4, md: 0 }} py={6} color="white">
					<Flex justify="space-between" align="flex-start" gap={3} wrap="wrap" mb={6}>
						<Box>
							<Text fontSize={{ base: "xl", md: "2xl" }} fontWeight="bold">Event Announcements</Text>
							<Text color="gray.400" fontSize="sm">
								Put a banner at the top of past event pages — and email everyone who booked them, once.
							</Text>
						</Box>
						<Button size="sm" variant="outline" borderColor="#444" color="white" _hover={{ bg: "#2A2A2A" }} onClick={startNew}>
							New announcement
						</Button>
					</Flex>

					{editingId && (
						<Flex bg="rgba(247,148,50,0.10)" border="1px solid #F79432" borderRadius="lg" px={4} py={3} mb={5} gap={3} align="center" wrap="wrap">
							<Text fontSize="sm" flex="1" minW="200px">
								Editing <strong>{form.title || form.linkedEvent?.name || "an announcement"}</strong>
								{dirty ? <> — <Text as="span" color="#F79432">unsaved changes</Text></> : null}
							</Text>
						</Flex>
					)}

					{/* 1. Banner */}
					<Box {...card}>
						<Text fontWeight="bold" mb={1}>1. The banner</Text>
						<Text fontSize="xs" color="gray.400" mb={4}>Shown at the top of each chosen event page. Visitors can close it.</Text>

						<Text fontSize="sm" mb={1}>Event to promote</Text>
						<Text fontSize="xs" color="gray.500" mb={2}>The banner button and the email button go to this event.</Text>
						<LinkedEventPicker selected={form.linkedEvent} onPick={pickLinkedEvent} />
						{form.linkedEvent ? (
							<Flex mt={2} gap={2} align="center" wrap="wrap">
								<Badge colorScheme="orange" variant="subtle" textTransform="none" px={2} py={1} borderRadius="md">{form.linkedEvent.name}</Badge>
								<Button size="xs" variant="ghost" color="gray.400" onClick={() => set("linkedEvent", null)}>Remove</Button>
							</Flex>
						) : (
							<Box mt={3}>
								<Text fontSize="xs" color="gray.400" mb={1}>…or a link instead (optional)</Text>
								<Input value={form.linkUrl} onChange={(e) => set("linkUrl", e.target.value)} placeholder="https://…" {...fieldProps} />
							</Box>
						)}

						{form.linkedEvent ? (
							<Text fontSize="xs" color="gray.400" mt={3}>
								The banner uses this event&apos;s name, image, date, place and benefits automatically — and keeps up if the event is edited.
								{form.linkedEvent.benefits && form.linkedEvent.benefits.length > 0 ? ` Benefits shown: ${form.linkedEvent.benefits.join(", ")}.` : " This event has no benefits to show."}
							</Text>
						) : null}

						<Text fontSize="sm" mt={5} mb={1}>{form.linkedEvent ? "Title (optional — leave empty to use the event's name)" : "Title"}</Text>
						<Input
							value={form.title}
							maxLength={ANNOUNCEMENT_TITLE_MAX}
							onChange={(e) => set("title", e.target.value)}
							placeholder={form.linkedEvent?.name || "Join us at the Jetzy Holiday Party!"}
							{...fieldProps}
						/>
						<Text fontSize="xs" color="gray.500" textAlign="right">{form.title.length}/{ANNOUNCEMENT_TITLE_MAX}</Text>

						<Text fontSize="sm" mb={1}>Message (optional)</Text>
						<Textarea value={form.message} maxLength={ANNOUNCEMENT_MESSAGE_MAX} onChange={(e) => set("message", e.target.value)} rows={3} placeholder="Celebrate the season with the Jetzy community…" {...fieldProps} />
						<Text fontSize="xs" color="gray.500" textAlign="right">{form.message.length}/{ANNOUNCEMENT_MESSAGE_MAX}</Text>

						<Flex gap={4} direction={{ base: "column", md: "row" }}>
							<Box flex="1">
								<Text fontSize="sm" mb={1}>Button text</Text>
								<Input value={form.ctaLabel} maxLength={ANNOUNCEMENT_CTA_MAX} onChange={(e) => set("ctaLabel", e.target.value)} placeholder={ANNOUNCEMENT_DEFAULT_CTA} {...fieldProps} />
							</Box>
							<Box flex="1">
								<Text fontSize="sm" mb={1}>Show until (optional)</Text>
								<Input type="datetime-local" value={form.showUntil} onChange={(e) => set("showUntil", e.target.value)} {...fieldProps} sx={{ ...inputSx, colorScheme: "dark" }} />
							</Box>
						</Flex>

						<Text fontSize="sm" mt={4} mb={1}>Image</Text>
						<Text fontSize="xs" color="gray.500" mb={2}>
							{form.imageUrl
								? "Using the image you uploaded."
								: eventMediaLead
									? "Using the event's own image. Upload one only if you want a different picture."
									: form.linkedEvent
										? "This event has no image. You can upload one (optional)."
										: "Optional."}
						</Text>
						<HStack>
							<input ref={imageInput} type="file" accept="image/*" hidden onChange={(e) => onImagePicked(e.target.files?.[0])} />
							<Button size="sm" variant="outline" borderColor="#444" color="white" _hover={{ bg: "#2A2A2A" }} isLoading={imageUploading} onClick={() => imageInput.current?.click()}>
								{form.imageUrl ? "Replace image" : eventMediaLead ? "Use a different image" : "Upload image"}
							</Button>
							{form.imageUrl && (
								<Button size="sm" variant="ghost" color="gray.400" onClick={() => set("imageUrl", "")}>
									{eventMediaLead ? "Use the event's image" : "Remove"}
								</Button>
							)}
						</HStack>

						<Flex mt={5} align="center" gap={3}>
							<Switch colorScheme="orange" isChecked={form.isActive} onChange={(e) => set("isActive", e.target.checked)} />
							<Text fontSize="sm">{form.isActive ? "Banner is on" : "Banner is off"}</Text>
							{form.isActive && !liveNow && <Text fontSize="xs" color="orange.300">— the show-until date has passed, so it won&apos;t show.</Text>}
						</Flex>

						<Text fontSize="xs" color="gray.400" mt={5} mb={2}>Preview</Text>
						<Box bg="#090C10" p={3} borderRadius="lg">
							<EventAnnouncementBanner key={JSON.stringify(bannerPreview)} announcement={bannerPreview} preview />
						</Box>
					</Box>

					{/* 2. Events */}
					<Box {...card}>
						<Flex justify="space-between" align="center" mb={1} gap={2} wrap="wrap">
							<Text fontWeight="bold">2. Show it on these events</Text>
							<Badge colorScheme="orange" variant="subtle">{form.eventIds.length} chosen</Badge>
						</Flex>
						<Text fontSize="xs" color="gray.400" mb={3}>
							Past events created by Jetzy admins only — hosts&apos; events never show here. {chosenNotListed > 0 ? `${chosenNotListed} chosen earlier ${chosenNotListed === 1 ? "isn't" : "aren't"} in this list any more and stay${chosenNotListed === 1 ? "s" : ""} chosen.` : ""}
						</Text>
						<InputGroup mb={2}>
							<InputLeftElement pointerEvents="none"><SearchIcon color="gray.500" /></InputLeftElement>
							<Input value={pastSearch} onChange={(e) => setPastSearch(e.target.value)} placeholder="Search past events…" autoComplete="off" {...fieldProps} />
						</InputGroup>
						{/* Year the event took place. "Select all" acts on the year shown. */}
						<Flex gap={2} wrap="wrap" mb={3}>
							{[["all", listedPast.length] as const, ...pastYears].map(([y, n]) => {
								const active = pastYear === y
								return (
									<Button
										key={String(y)}
										size="xs"
										borderRadius="full"
										variant={active ? "solid" : "outline"}
										bg={active ? "#F79432" : "transparent"}
										color={active ? "black" : "white"}
										borderColor="#444"
										_hover={{ bg: active ? "#E68422" : "#2A2A2A" }}
										onClick={() => setPastYear(y)}
									>
										{y === "all" ? "All years" : y} · {n}
									</Button>
								)
							})}
						</Flex>
						{unknownCount > 0 && (
							<Checkbox isChecked={includeUnknown} onChange={(e) => setIncludeUnknown(e.target.checked)} colorScheme="orange" size="sm" mb={3} color="gray.300">
								Include {unknownCount} older {unknownCount === 1 ? "event" : "events"} with no creator recorded
							</Checkbox>
						)}
						<HStack mb={2} spacing={2}>
							<Button size="xs" bg="#F79432" color="black" _hover={{ bg: "#E68422" }} onClick={selectAllVisible} isDisabled={visiblePast.length === 0}>
								{pastSearch.trim()
									? `Select these ${visiblePast.length}`
									: pastYear !== "all"
										? `Select all ${visiblePast.length} from ${pastYear}`
										: `Select all ${visiblePast.length} past events`}
							</Button>
							<Button size="xs" variant="outline" borderColor="#444" color="white" _hover={{ bg: "#2A2A2A" }} onClick={selectNoneVisible}>
								{pastSearch.trim() ? "Unselect these" : pastYear !== "all" ? `Unselect ${pastYear}` : "Clear"}
							</Button>
						</HStack>
						<Box maxH="320px" overflowY="auto" border="1px solid #333" borderRadius="lg">
							{loadingPast ? (
								<HStack justify="center" py={6}><Spinner size="sm" color="#F79432" /></HStack>
							) : visiblePast.length === 0 ? (
								<Text color="gray.500" fontSize="sm" textAlign="center" py={6}>No past events match.</Text>
							) : (
								visiblePast.map((e) => (
									<Flex key={e._id} as="button" type="button" w="100%" textAlign="left" align="center" gap={3} px={3} py={2} borderBottom="1px solid #2a2a2a" bg={chosen.has(e._id) ? "rgba(247,148,50,0.10)" : "transparent"} _hover={{ bg: "whiteAlpha.50" }} onClick={() => toggleEvent(e._id)}>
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

					{/* 3. Email */}
					<Box {...card}>
						<Text fontWeight="bold" mb={1}>3. Email the guests</Text>
						<Text fontSize="xs" color="gray.400" mb={3}>
							Goes to everyone with a booking on the chosen events (checked-in included; cancelled and pending requests left out). Someone who booked several gets one email. Sent once.
						</Text>

						{emailLocked ? (
							<Box bg="#090C10" border="1px solid #333" borderRadius="lg" p={4}>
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
									<Progress value={totalCount ? ((sentCount + failedRows.length) / totalCount) * 100 : 0} colorScheme="orange" size="sm" borderRadius="md" mb={3} />
								)}
								{roundOverdue && (
									<Text fontSize="xs" color="orange.300" mb={3}>
										The next round is overdue — the automatic sender may not be running. Tell the dev team to check the announcements cron.
									</Text>
								)}
								<HStack spacing={2} wrap="wrap">
									{emailStatus === "sending" && editingId && (
										<Button size="sm" variant="outline" borderColor="#444" color="white" _hover={{ bg: "#2A2A2A" }} onClick={() => reloadResults(editingId)}>Refresh</Button>
									)}
									<Button size="sm" variant="outline" borderColor="#444" color="white" _hover={{ bg: "#2A2A2A" }} onClick={exportCsv} isDisabled={!results?.recipients.length}>Download list (CSV)</Button>
								</HStack>
								{failedRows.length > 0 && (
									<Box mt={3} maxH="160px" overflowY="auto">
										{failedRows.slice(0, 100).map((r) => (
											<Text key={r.email} fontSize="xs" color="red.300">{r.email} — {r.reason}</Text>
										))}
									</Box>
								)}
							</Box>
						) : (
							<>
								<Flex justify="space-between" align="center" mb={1} gap={2} wrap="wrap">
									<Text fontSize="sm">Subject</Text>
									<Button size="xs" variant="ghost" color="#F79432" onClick={prefillEmail} isDisabled={!form.title.trim() && !form.linkedEvent}>Fill from the banner</Button>
								</Flex>
								<Input value={form.emailSubject} onChange={(e) => set("emailSubject", e.target.value)} placeholder="You're invited: Jetzy Holiday Party" mb={3} {...fieldProps} />
								<Text fontSize="sm" mb={1}>Message</Text>
								<Box mb={2}>
									<RichTextEditor hideImageButton value={form.emailMessage} onChange={(v) => set("emailMessage", v)} placeholder="Write your message…" />
								</Box>
								<EmailBodyNotice html={form.emailMessage} />
								<Checkbox isChecked={form.greetByName} onChange={(e) => set("greetByName", e.target.checked)} mb={3} color="gray.300" size="sm" colorScheme="orange">
									Greet each person by name
								</Checkbox>
								<BlastAttachmentPicker attachments={form.attachments} onChange={(a) => set("attachments", a)} onUploadingChange={setAttachmentsUploading} />

								<Box mt={4} bg="#090C10" border="1px solid #333" borderRadius="lg" px={4} py={3}>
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
							<Flex mt={4} bg="rgba(247,148,50,0.10)" border="1px solid #F79432" borderRadius="lg" px={4} py={3} gap={3} align="center" wrap="wrap">
								<Text fontSize="sm" flex="1" minW="220px">
									Scheduled for <strong>{DateTime.fromISO(schedule.at).toLocaleString(DateTime.DATETIME_MED)}</strong>
									{schedule.by ? <> by {schedule.by}</> : null}. You can still edit the email until then. The guest list is taken when it starts.
								</Text>
								<HStack>
									<Button size="xs" variant="outline" borderColor="#F79432" color="#F79432" _hover={{ bg: "rgba(247,148,50,0.15)" }} onClick={openSchedule}>Change time</Button>
									<Button size="xs" variant="ghost" color="gray.300" onClick={cancelSchedule}>Cancel schedule</Button>
								</HStack>
							</Flex>
						)}
						{!emailLocked && recipientCount > ANNOUNCEMENT_ROUND_SIZE && (
							<Text mt={3} fontSize="xs" color="gray.400">
								To protect email delivery it goes out {ANNOUNCEMENT_ROUND_SIZE} an hour: {recipientCount} people ≈ {announcementRoundsLeft(recipientCount)} hours.
							</Text>
						)}
					</Box>

					{/* Actions */}
					<Flex gap={3} wrap="wrap" mb={8} justify="flex-end">
						{!emailLocked && (
							<Button variant="outline" borderColor="#444" color="white" _hover={{ bg: "#2A2A2A" }} onClick={() => setPreviewOpen(true)} isDisabled={!!emailProblem}>
								Preview email
							</Button>
						)}
						<Button variant="outline" borderColor="#F79432" color="#F79432" _hover={{ bg: "rgba(247,148,50,0.12)" }} isLoading={saving} isDisabled={!dirty && !!editingId} onClick={save}>
							{editingId ? "Save changes" : "Save & publish banner"}
						</Button>
						{!emailLocked && (
							<Button
								bg="#F79432"
								color="black"
								_hover={{ bg: "#E68422" }}
								isLoading={sending}
								isDisabled={!!problem || !!emailProblem || recipientCount === 0 || loadingRecipients || attachmentsUploading || imageUploading}
								onClick={() => setConfirmOpen(true)}
							>
								Send now{recipientCount ? ` to ${recipientCount}` : ""}
							</Button>
						)}
						{!emailLocked && !schedule && (
							<Button
								variant="outline"
								borderColor="#F79432"
								color="#F79432"
								_hover={{ bg: "rgba(247,148,50,0.12)" }}
								isDisabled={!!problem || !!emailProblem || recipientCount === 0 || loadingRecipients || attachmentsUploading || imageUploading}
								onClick={openSchedule}
							>
								Schedule…
							</Button>
						)}
					</Flex>

					{/* History */}
					<Box {...card}>
						<Text fontWeight="bold" mb={3}>Announcements</Text>
						{loadingList ? (
							<HStack justify="center" py={4}><Spinner size="sm" color="#F79432" /></HStack>
						) : list.length === 0 ? (
							<Text fontSize="sm" color="gray.500">None yet.</Text>
						) : (
							<VStack align="stretch" spacing={2}>
								{list.map((a) => {
									const live = announcementIsLive({ isActive: a.isActive, showUntil: a.showUntil || null })
									return (
										<Flex key={a._id} border="1px solid #333" borderRadius="lg" px={3} py={2} gap={3} align={{ base: "flex-start", md: "center" }} direction={{ base: "column", md: "row" }} bg={a._id === editingId ? "rgba(247,148,50,0.08)" : "transparent"}>
											<Box flex="1" minW={0}>
												<HStack spacing={2} mb={1} wrap="wrap">
													<Text fontSize="sm" fontWeight="semibold" noOfLines={1}>{a.title}</Text>
													<Badge colorScheme={live ? "green" : "gray"}>{live ? "Banner live" : "Banner off"}</Badge>
													<Badge colorScheme={a.emailStatus === "sent" ? "orange" : a.emailStatus === "sending" ? "yellow" : a.emailStatus === "scheduled" ? "purple" : "gray"} variant="subtle">
														{a.emailStatus === "sent"
															? "Email sent"
															: a.emailStatus === "sending"
																? "Email sending"
																: a.emailStatus === "scheduled" && a.scheduledAt
																	? `Email scheduled ${DateTime.fromISO(a.scheduledAt).toLocaleString(DateTime.DATETIME_SHORT)}`
																	: "Email not sent"}
													</Badge>
												</HStack>
												<Text fontSize="xs" color="gray.500">
													{a.eventCount} {a.eventCount === 1 ? "event" : "events"}
													{a.emailStatus === "sending" || a.emailStatus === "sent" ? ` · ${a.succeededCount ?? 0}/${a.recipientCount ?? 0} emailed` : ""}
													{a.createdAt ? ` · created ${DateTime.fromISO(a.createdAt).toLocaleString(DateTime.DATE_MED)}` : ""}
													{a.createdByEmail ? ` by ${a.createdByEmail}` : ""}
												</Text>
											</Box>
											<HStack flexShrink={0}>
												<Button size="sm" variant="outline" borderColor="#444" color="white" _hover={{ bg: "#2A2A2A" }} isLoading={loadingId === a._id} onClick={() => load(a._id)}>Open</Button>
												<Button size="sm" variant="ghost" color="red.300" onClick={() => setRemoveId(a._id)}>Remove</Button>
											</HStack>
										</Flex>
									)
								})}
							</VStack>
						)}
					</Box>
				</Box>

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
