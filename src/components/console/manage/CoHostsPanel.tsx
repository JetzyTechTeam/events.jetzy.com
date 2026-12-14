import React, { useState } from "react"
import axios from "axios"
import { useRouter } from "next/router"
import { useQuery, useQueryClient } from "@tanstack/react-query"
import { Badge, Box, Button, Collapse, Flex, Icon, Input, SimpleGrid, Spinner, Switch, Text } from "@chakra-ui/react"
import type { IconType } from "react-icons"
import {
	FiBriefcase,
	FiCheck,
	FiCheckSquare,
	FiChevronDown,
	FiChevronUp,
	FiClock,
	FiDollarSign,
	FiEdit2,
	FiEdit3,
	FiHelpCircle,
	FiImage,
	FiInfo,
	FiLink,
	FiLock,
	FiLogIn,
	FiLogOut,
	FiMail,
	FiMaximize,
	FiShield,
	FiSliders,
	FiTag,
	FiTrash2,
	FiTrendingUp,
	FiUserPlus,
	FiUsers,
} from "react-icons/fi"
import { Error as ToastError, Success } from "@/lib/_toaster"
import {
	CO_HOST_PRESETS,
	CO_HOST_ROLE_LABELS,
	DEFAULT_CO_HOST_ROLE,
	HOST_PERMISSION_INFO,
	HOST_PERMISSIONS,
	roleForPermissions,
	type CoHostRoleKey,
	type HostPermission,
} from "@/lib/event-hosts"

/**
 * Manage Event → Co-hosts (2026-12-14; layout reworked 2026-12-15). API: `api/events/[eventId]/co-hosts.ts`.
 *
 * - Owner / admin: add ANY email with a ROLE, change a co-host's role, remove anyone. An email
 *   with no Jetzy account yet is an invite ("Invited" row) that becomes a co-host on sign-in.
 * - Co-host: read-only list, sees their own access, can "Leave".
 * - Roles = which modules a co-host may use (`HOST_PERMISSIONS` in src/lib/event-hosts.ts). Only
 *   the owner / an admin can delete the event or change co-hosts, whatever the role.
 *
 * The role picker is cards (one per preset) over the 10 areas grouped by job; ticking an area
 * away from a preset turns it into Custom (`roleForPermissions`) — the stored list is the truth.
 */

type Person = {
	email: string
	name: string
	isYou: boolean
	pending?: boolean
	role?: CoHostRoleKey | null
	permissions?: HostPermission[]
}
type CoHostData = {
	owner: Person | null
	coHosts: Person[]
	canEdit: boolean
	isCoHost: boolean
	max: number
	myPermissions: "all" | HostPermission[]
	/** Co-hosts left out of "Hosted By" on the event page. */
	hideCoHosts: boolean
}

const ORANGE = "#F79432"
const CARD = { bg: "#101010", border: "1px solid #2a2a2a", rounded: "xl" } as const

const inputProps = {
	color: "white",
	bg: "#0B0B0B",
	border: "1px solid #434343",
	_placeholder: { color: "gray.500" },
	_hover: { borderColor: "#5a5a5a" },
	_focus: { borderColor: ORANGE, boxShadow: `0 0 0 1px ${ORANGE}` },
}

const apiError = (e: any, fallback: string) => e?.response?.data?.message || fallback

const ROLE_OPTIONS: CoHostRoleKey[] = ["full", "manager", "door", "marketer", "custom"]

/** What each preset is FOR, in the host's words. */
const ROLE_HINTS: Record<CoHostRoleKey, string> = {
	full: "A partner who runs the event with you.",
	manager: "Runs the event day to day — but can't see sales or revenue.",
	door: "Staff at the entrance. Scans tickets and checks guests in, nothing else.",
	marketer: "Promotes the event: invites, blasts, referral codes and links, and sees sales.",
	custom: "Pick exactly which areas they can use.",
}

const ROLE_ICONS: Record<CoHostRoleKey, IconType> = {
	full: FiShield,
	manager: FiBriefcase,
	door: FiLogIn,
	marketer: FiTrendingUp,
	custom: FiSliders,
}

const PERMISSION_ICONS: Record<HostPermission, IconType> = {
	details: FiEdit3,
	tickets: FiTag,
	guests: FiUsers,
	approvals: FiCheckSquare,
	checkIn: FiMaximize,
	messaging: FiMail,
	promotion: FiLink,
	questions: FiHelpCircle,
	albums: FiImage,
	sales: FiDollarSign,
}

/** The 10 areas by job, so the list reads as four short groups instead of one long one. */
const PERMISSION_GROUPS: { title: string; perms: HostPermission[] }[] = [
	{ title: "Event setup", perms: ["details", "tickets", "questions"] },
	{ title: "Guests & door", perms: ["guests", "approvals", "checkIn"] },
	{ title: "Marketing", perms: ["messaging", "promotion", "albums"] },
	{ title: "Money", perms: ["sales"] },
]

/** Every co-host has these, whatever the role. */
const ALWAYS_INCLUDED = ["See the event in My Events", "Open Manage (read-only overview)", "Preview & share the event link", "Host badge in the discussion"]
/** Nobody but the owner or an admin. */
const OWNER_ONLY = ["Delete the event", "Add, remove or change co-hosts"]

const TOTAL = HOST_PERMISSIONS.length

const permissionsFor = (role: CoHostRoleKey, custom: HostPermission[]): HostPermission[] =>
	role === "custom" ? custom : [...CO_HOST_PRESETS[role]]

const roleLabel = (p: Person) => (p.role ? CO_HOST_ROLE_LABELS[p.role] : "View only")

/** "Check-in" for one area, "Everything" for all, else "6 of 10 areas". */
const accessSummary = (perms: HostPermission[]) => {
	if (!perms.length) return "View only — no tools"
	if (perms.length === TOTAL) return "Everything"
	if (perms.length <= 2) return perms.map((p) => HOST_PERMISSION_INFO[p].label).join(" · ")
	return `${perms.length} of ${TOTAL} areas`
}

const sameSet = (a: HostPermission[], b: HostPermission[]) => a.length === b.length && a.every((p) => b.includes(p))

/** A round letter avatar. */
function Initial({ text, owner }: { text: string; owner?: boolean }) {
	return (
		<Flex
			h="40px"
			w="40px"
			shrink={0}
			align="center"
			justify="center"
			rounded="full"
			bg={owner ? ORANGE : "#2a2a2a"}
			color={owner ? "black" : "white"}
			fontWeight="bold"
			fontSize="md"
		>
			{text.charAt(0).toUpperCase()}
		</Flex>
	)
}

/** On/off row for one area: icon, label, what it unlocks. */
function PermissionToggle({ perm, checked, onToggle }: { perm: HostPermission; checked: boolean; onToggle: () => void }) {
	return (
		<Flex
			role="group"
			onClick={onToggle}
			align="center"
			gap={3}
			px={3}
			py={2.5}
			rounded="lg"
			cursor="pointer"
			border="1px solid"
			borderColor={checked ? "rgba(247,148,50,0.45)" : "#2a2a2a"}
			bg={checked ? "rgba(247,148,50,0.06)" : "transparent"}
			_hover={{ borderColor: checked ? ORANGE : "#434343" }}
			transition="all 0.15s"
		>
			<Flex h="32px" w="32px" shrink={0} align="center" justify="center" rounded="md" bg={checked ? "rgba(247,148,50,0.15)" : "#1c1c1c"}>
				<Icon as={PERMISSION_ICONS[perm]} color={checked ? ORANGE : "gray.500"} />
			</Flex>
			<Box flex="1" minW={0}>
				<Text color="white" fontSize="sm" fontWeight="semibold" lineHeight="1.3">
					{HOST_PERMISSION_INFO[perm].label}
				</Text>
				<Text color="gray.500" fontSize="xs" lineHeight="1.35">
					{HOST_PERMISSION_INFO[perm].description}
				</Text>
			</Box>
			{/* The row is the click target; the switch only mirrors it (stop the bubble, or one click toggles twice). */}
			<Box onClick={(e) => e.stopPropagation()} flexShrink={0}>
				<Switch colorScheme="orange" size="sm" isChecked={checked} onChange={onToggle} aria-label={HOST_PERMISSION_INFO[perm].label} />
			</Box>
		</Flex>
	)
}

/**
 * Role cards + the areas they cover. Picking a card sets its areas; switching an area on/off
 * away from a preset turns the role into Custom. Areas start folded for a preset (the card says
 * enough) and open for Custom, where they ARE the choice.
 */
function RolePicker({
	role,
	permissions,
	onChange,
}: {
	role: CoHostRoleKey
	permissions: HostPermission[]
	onChange: (role: CoHostRoleKey, permissions: HostPermission[]) => void
}) {
	const [showAreas, setShowAreas] = useState(role === "custom")

	const toggle = (perm: HostPermission) => {
		const next = permissions.includes(perm) ? permissions.filter((p) => p !== perm) : [...permissions, perm]
		const ordered = HOST_PERMISSIONS.filter((p) => next.includes(p))
		onChange(roleForPermissions(ordered), ordered)
	}

	const pick = (r: CoHostRoleKey) => {
		onChange(r, r === "custom" ? permissions : permissionsFor(r, permissions))
		if (r === "custom") setShowAreas(true)
	}

	return (
		<Box>
			<SimpleGrid columns={{ base: 2, md: 3 }} spacing={2}>
				{ROLE_OPTIONS.map((r) => {
					const selected = role === r
					const count = r === "custom" ? null : CO_HOST_PRESETS[r].length
					return (
						<Box
							key={r}
							as="button"
							type="button"
							onClick={() => pick(r)}
							aria-pressed={selected}
							textAlign="left"
							p={3}
							rounded="lg"
							border="1px solid"
							borderColor={selected ? ORANGE : "#2a2a2a"}
							bg={selected ? "rgba(247,148,50,0.08)" : "#0B0B0B"}
							boxShadow={selected ? `0 0 0 1px ${ORANGE}` : "none"}
							_hover={{ borderColor: selected ? ORANGE : "#4a4a4a" }}
							transition="all 0.15s"
						>
							<Flex align="center" justify="space-between" mb={1.5} gap={1} wrap="wrap">
								<Flex align="center" gap={2}>
									<Icon as={ROLE_ICONS[r]} color={selected ? ORANGE : "gray.400"} />
									<Text color="white" fontWeight="semibold" fontSize="sm">
										{CO_HOST_ROLE_LABELS[r]}
									</Text>
								</Flex>
								{selected ? (
									<Flex h="18px" w="18px" rounded="full" bg={ORANGE} align="center" justify="center">
										<Icon as={FiCheck} color="black" boxSize="12px" />
									</Flex>
								) : (
									<Text color="gray.500" fontSize="11px">
										{count === null ? "You choose" : count === TOTAL ? "All areas" : `${count} of ${TOTAL}`}
									</Text>
								)}
							</Flex>
							<Text color="gray.400" fontSize="xs" lineHeight="1.4">
								{ROLE_HINTS[r]}
							</Text>
						</Box>
					)
				})}
			</SimpleGrid>

			<Flex
				as="button"
				type="button"
				onClick={() => setShowAreas((v) => !v)}
				mt={3}
				align="center"
				gap={1.5}
				color={ORANGE}
				fontSize="sm"
				fontWeight="semibold"
				aria-expanded={showAreas}
			>
				{showAreas ? "Hide" : role === "custom" ? "Choose" : "See or adjust"} what they can access ({permissions.length} of {TOTAL})
				<Icon as={showAreas ? FiChevronUp : FiChevronDown} />
			</Flex>

			<Collapse in={showAreas} animateOpacity>
				<Box mt={3} display="flex" flexDirection="column" gap={4}>
					{PERMISSION_GROUPS.map((g) => (
						<Box key={g.title}>
							<Text color="gray.500" fontSize="11px" fontWeight="bold" textTransform="uppercase" letterSpacing="0.06em" mb={2}>
								{g.title}
							</Text>
							<SimpleGrid columns={{ base: 1, md: 2 }} spacing={2}>
								{g.perms.map((perm) => (
									<PermissionToggle key={perm} perm={perm} checked={permissions.includes(perm)} onToggle={() => toggle(perm)} />
								))}
							</SimpleGrid>
						</Box>
					))}
					{role !== "custom" && (
						<Text color="gray.500" fontSize="xs">
							Switching an area on or off turns this into a Custom role.
						</Text>
					)}
				</Box>
			</Collapse>
		</Box>
	)
}

/** Roles × areas, for a host deciding between presets. */
function CompareRoles() {
	const roles = ROLE_OPTIONS.filter((r): r is Exclude<CoHostRoleKey, "custom"> => r !== "custom")
	return (
		<Box overflowX="auto" mt={3} border="1px solid #2a2a2a" rounded="lg">
			<Box as="table" w="100%" fontSize="xs" sx={{ borderCollapse: "collapse" }}>
				<Box as="thead">
					<Box as="tr" bg="#0B0B0B">
						<Box as="th" textAlign="left" px={3} py={2} color="gray.400" fontWeight="semibold" minW="180px">
							Area
						</Box>
						{roles.map((r) => (
							<Box as="th" key={r} px={2} py={2} color="white" fontWeight="semibold" textAlign="center" whiteSpace="nowrap">
								{CO_HOST_ROLE_LABELS[r]}
							</Box>
						))}
					</Box>
				</Box>
				<Box as="tbody">
					{HOST_PERMISSIONS.map((perm) => (
						<Box as="tr" key={perm} borderTop="1px solid #2a2a2a">
							<Box as="td" px={3} py={2} color="gray.300">
								<Flex align="center" gap={2}>
									<Icon as={PERMISSION_ICONS[perm]} color="gray.500" />
									{HOST_PERMISSION_INFO[perm].label}
								</Flex>
							</Box>
							{roles.map((r) => (
								<Box as="td" key={r} textAlign="center" py={2}>
									{CO_HOST_PRESETS[r].includes(perm) ? (
										<Icon as={FiCheck} color={ORANGE} aria-label="Included" />
									) : (
										<Text as="span" color="#4a4a4a" aria-label="Not included">
											—
										</Text>
									)}
								</Box>
							))}
						</Box>
					))}
				</Box>
			</Box>
		</Box>
	)
}

export default function CoHostsPanel({ eventId }: { eventId: string }) {
	const router = useRouter()
	const queryClient = useQueryClient()
	const queryKey = ["event-co-hosts", eventId]
	const [email, setEmail] = useState("")
	const [error, setError] = useState("")
	const [adding, setAdding] = useState(false)
	const [removing, setRemoving] = useState<string | null>(null)
	// Role for the person being added.
	const [newRole, setNewRole] = useState<CoHostRoleKey>(DEFAULT_CO_HOST_ROLE)
	const [newPerms, setNewPerms] = useState<HostPermission[]>([...CO_HOST_PRESETS[DEFAULT_CO_HOST_ROLE as Exclude<CoHostRoleKey, "custom">]])
	// The row whose role is being edited, and its draft.
	const [editing, setEditing] = useState<string | null>(null)
	const [editRole, setEditRole] = useState<CoHostRoleKey>(DEFAULT_CO_HOST_ROLE)
	const [editPerms, setEditPerms] = useState<HostPermission[]>([])
	const [savingRole, setSavingRole] = useState(false)
	const [savingShow, setSavingShow] = useState(false)
	const [showCompare, setShowCompare] = useState(false)
	const [showRules, setShowRules] = useState(false)

	const { data, isLoading, isError } = useQuery({
		queryKey,
		queryFn: async () => (await axios.get(`/api/events/${eventId}/co-hosts`)).data.data as CoHostData,
		enabled: !!eventId,
	})

	const add = async (e: React.FormEvent) => {
		e.preventDefault()
		const value = email.trim()
		if (!value) return
		if (!newPerms.length) {
			setError("Give this co-host access to at least one area.")
			return
		}
		setAdding(true)
		setError("")
		try {
			const res = await axios.post(`/api/events/${eventId}/co-hosts`, { email: value, role: newRole, permissions: newPerms })
			queryClient.setQueryData(queryKey, res.data.data)
			setEmail("")
			Success(res.data.message || "Co-host added.")
		} catch (err: any) {
			setError(apiError(err, "Couldn't add this co-host."))
		} finally {
			setAdding(false)
		}
	}

	const startEdit = (person: Person) => {
		setEditing(person.email)
		setEditRole(person.role || "custom")
		setEditPerms(person.permissions || [])
	}

	const saveRole = async (person: Person) => {
		if (!editPerms.length) {
			ToastError("Give this co-host access to at least one area.")
			return
		}
		setSavingRole(true)
		try {
			const res = await axios.patch(`/api/events/${eventId}/co-hosts`, { email: person.email, role: editRole, permissions: editPerms })
			queryClient.setQueryData(queryKey, res.data.data)
			setEditing(null)
			Success(res.data.message || "Access updated.")
		} catch (err: any) {
			ToastError(apiError(err, "Couldn't change this co-host's access."))
		} finally {
			setSavingRole(false)
		}
	}

	// "Hosted By" on the event page: list the co-hosts beside the owner, or the owner alone.
	const setShowOnPage = async (show: boolean) => {
		setSavingShow(true)
		try {
			const res = await axios.patch(`/api/events/${eventId}/co-hosts`, { hideCoHosts: !show })
			queryClient.setQueryData(queryKey, res.data.data)
			Success(res.data.message || "Saved.")
		} catch (err: any) {
			ToastError(apiError(err, "Couldn't save this setting."))
		} finally {
			setSavingShow(false)
		}
	}

	const remove = async (person: Person) => {
		const leaving = person.isYou
		const ok = window.confirm(
			leaving
				? "Leave this event? You won't be able to manage it any more."
				: person.pending
					? `Cancel the co-host invite for ${person.email}?`
					: `Remove ${person.name} (${person.email}) as a co-host?`,
		)
		if (!ok) return
		setRemoving(person.email)
		try {
			const res = await axios.delete(`/api/events/${eventId}/co-hosts`, { data: { email: person.email } })
			if (leaving && !data?.canEdit) {
				Success("You left this event.")
				router.push("/console/events")
				return
			}
			queryClient.setQueryData(queryKey, res.data.data)
			Success(person.pending ? "Invite cancelled." : res.data.message || "Co-host removed.")
		} catch (err: any) {
			ToastError(apiError(err, "Couldn't remove this co-host."))
		} finally {
			setRemoving(null)
		}
	}

	if (isLoading) {
		return (
			<Flex justify="center" py={10}>
				<Spinner color={ORANGE} />
			</Flex>
		)
	}
	if (isError || !data) {
		return <Text color="red.300">Couldn&apos;t load co-hosts. Refresh to try again.</Text>
	}

	const full = data.coHosts.length >= data.max
	const myAccess = Array.isArray(data.myPermissions) ? data.myPermissions : null

	const row = (person: Person, label: "Owner" | "Co-host") => {
		const isEditing = editing === person.email
		const perms = person.permissions || []
		const dirty = isEditing && (editRole !== (person.role || "custom") || !sameSet(editPerms, perms))
		const canChange = label === "Co-host" && data.canEdit && !isEditing
		const canRemove = label === "Co-host" && (data.canEdit || person.isYou) && !isEditing
		return (
			<Box key={`${label}:${person.email}`} borderBottom="1px solid #2a2a2a" _last={{ borderBottom: "none" }} bg={isEditing ? "#0d0d0d" : undefined}>
				<Flex align={{ base: "flex-start", sm: "center" }} gap={3} px={4} py={3.5} wrap={{ base: "wrap", sm: "nowrap" }}>
					<Initial text={person.name || person.email} owner={label === "Owner"} />
					<Box flex="1" minW={0} flexBasis={{ base: "calc(100% - 52px)", sm: 0 }}>
						<Flex align="center" gap={2} wrap="wrap">
							<Text color="white" fontWeight="semibold" noOfLines={1}>
								{person.name}
							</Text>
							{person.isYou && (
								<Text as="span" color="gray.400" fontSize="sm">
									(you)
								</Text>
							)}
							{label === "Owner" ? (
								<Badge fontSize="10px" rounded="full" px={2} bg="rgba(247,148,50,0.15)" color={ORANGE}>
									Owner
								</Badge>
							) : (
								<Badge fontSize="10px" rounded="full" px={2} bg="rgba(247,148,50,0.10)" color="#F7B26A" textTransform="none">
									{roleLabel(person)}
								</Badge>
							)}
							{person.pending && (
								<Badge fontSize="10px" rounded="full" px={2} bg="rgba(96,165,250,0.15)" color="blue.300" display="inline-flex" alignItems="center" gap={1}>
									<Icon as={FiClock} boxSize="10px" /> Invited
								</Badge>
							)}
						</Flex>
						<Text color="gray.400" fontSize="sm" noOfLines={1} sx={{ overflowWrap: "anywhere" }}>
							{person.pending ? `${person.email} · waiting for them to sign in` : person.email}
						</Text>
						<Text color="gray.500" fontSize="xs" mt={0.5}>
							{label === "Owner" ? "Full control of the event" : `Access: ${accessSummary(perms)}`}
						</Text>
					</Box>
					{(canChange || canRemove) && (
					<Flex gap={2} shrink={0} ml={{ base: "52px", sm: 0 }} w={{ base: "calc(100% - 52px)", sm: "auto" }}>
						{canChange && (
							<Button
								size="sm"
								h={{ base: "40px", sm: 8 }}
								flex={{ base: 1, sm: "none" }}
								variant="outline"
								color="white"
								borderColor="#434343"
								_hover={{ bg: "#2a2a2a" }}
								leftIcon={<FiEdit2 />}
								onClick={() => startEdit(person)}
								data-analytics-ignore=""
							>
								Edit access
							</Button>
						)}
						{canRemove && (
								<Button
									size="sm"
									h={{ base: "40px", sm: 8 }}
								flex={{ base: 1, sm: "none" }}
									variant="outline"
									color={person.isYou ? "white" : "red.300"}
									borderColor="#434343"
									_hover={{ bg: person.isYou ? "#2a2a2a" : "rgba(239,68,68,0.12)", borderColor: person.isYou ? "#5a5a5a" : "red.400" }}
									leftIcon={person.isYou ? <FiLogOut /> : <FiTrash2 />}
									isLoading={removing === person.email}
									onClick={() => remove(person)}
									data-analytics-ignore=""
								>
									{person.isYou ? "Leave" : person.pending ? "Cancel invite" : "Remove"}
								</Button>
						)}
					</Flex>
					)}
				</Flex>
				{isEditing && (
					<Box px={4} pb={4}>
						<Box border="1px solid #2a2a2a" rounded="lg" p={{ base: 3, md: 4 }} bg="#0B0B0B">
							<Text color="white" fontWeight="semibold" fontSize="sm" mb={3}>
								What can {person.pending ? person.email : person.name} do?
							</Text>
							<RolePicker
								role={editRole}
								permissions={editPerms}
								onChange={(r, p) => {
									setEditRole(r)
									setEditPerms(p)
								}}
							/>
							<Flex gap={2} mt={4} justify="flex-end" align="center" wrap="wrap">
								<Text color="gray.500" fontSize="xs" mr="auto">
									{dirty ? "They'll see the change next time they open the event." : "No changes yet."}
								</Text>
								<Button size="sm" variant="ghost" color="gray.300" _hover={{ bg: "#2a2a2a" }} onClick={() => setEditing(null)}>
									Cancel
								</Button>
								<Button
									size="sm"
									bg={ORANGE}
									color="black"
									_hover={{ bg: "#E68422" }}
									isLoading={savingRole}
									isDisabled={!dirty || !editPerms.length}
									onClick={() => saveRole(person)}
								>
									Save access
								</Button>
							</Flex>
						</Box>
					</Box>
				)}
			</Box>
		)
	}

	return (
		<Box className="flex flex-col gap-4">
			{/* Header */}
			<Flex align={{ base: "flex-start", sm: "center" }} justify="space-between" gap={3} wrap="wrap">
				<Box>
					<Flex align="center" gap={2}>
						<Text color="white" fontSize="lg" fontWeight="bold">
							Co-hosts
						</Text>
						<Badge rounded="full" px={2} bg="#2a2a2a" color="gray.300" fontSize="11px" textTransform="none">
							{data.coHosts.length} of {data.max}
						</Badge>
					</Flex>
					<Text color="gray.400" fontSize="sm" mt={0.5}>
						People who help you run this event. Give each one a role — it decides which parts of Manage they can use.
					</Text>
				</Box>
				<Button
					size="sm"
					variant="ghost"
					color="gray.300"
					_hover={{ bg: "#1c1c1c", color: "white" }}
					leftIcon={<FiInfo />}
					onClick={() => setShowRules((v) => !v)}
					aria-expanded={showRules}
				>
					How co-hosting works
				</Button>
			</Flex>

			<Collapse in={showRules} animateOpacity>
				<SimpleGrid columns={{ base: 1, md: 2 }} spacing={3}>
					<Box {...CARD} p={4}>
						<Flex align="center" gap={2} mb={2}>
							<Icon as={FiCheck} color="green.300" />
							<Text color="white" fontWeight="semibold" fontSize="sm">
								Every co-host, whatever the role
							</Text>
						</Flex>
						{ALWAYS_INCLUDED.map((t) => (
							<Text key={t} color="gray.400" fontSize="sm" lineHeight="1.7">
								• {t}
							</Text>
						))}
					</Box>
					<Box {...CARD} p={4}>
						<Flex align="center" gap={2} mb={2}>
							<Icon as={FiLock} color="gray.400" />
							<Text color="white" fontWeight="semibold" fontSize="sm">
								Only the owner or an admin
							</Text>
						</Flex>
						{OWNER_ONLY.map((t) => (
							<Text key={t} color="gray.400" fontSize="sm" lineHeight="1.7">
								• {t}
							</Text>
						))}
						<Text color="gray.500" fontSize="xs" mt={2}>
							Someone without a Jetzy account gets an invite, and becomes a co-host when they sign in with that email.
						</Text>
					</Box>
				</SimpleGrid>
			</Collapse>

			{/* A co-host's own access, so they know why some tabs aren't there. */}
			{data.isCoHost && !data.canEdit && myAccess && (
				<Box {...CARD} p={4}>
					<Flex align="center" justify="space-between" gap={2} mb={3} wrap="wrap">
						<Text color="white" fontWeight="semibold">
							Your access
						</Text>
						<Text color="gray.400" fontSize="xs">
							{myAccess.length ? `${myAccess.length} of ${TOTAL} areas` : "View only"}
						</Text>
					</Flex>
					<SimpleGrid columns={{ base: 1, sm: 2 }} spacing={2}>
						{HOST_PERMISSIONS.map((perm) => {
							const has = myAccess.includes(perm)
							return (
								<Flex key={perm} align="center" gap={2.5} opacity={has ? 1 : 0.5}>
									<Icon as={has ? FiCheck : FiLock} color={has ? ORANGE : "gray.500"} flexShrink={0} />
									<Text color={has ? "white" : "gray.500"} fontSize="sm">
										{HOST_PERMISSION_INFO[perm].label}
									</Text>
								</Flex>
							)
						})}
					</SimpleGrid>
					<Text color="gray.500" fontSize="xs" mt={3}>
						Need more? Ask the event owner to change your role.
					</Text>
				</Box>
			)}

			{/* Add */}
			{data.canEdit && (
				<Box as="form" onSubmit={add} {...CARD} p={{ base: 4, md: 5 }}>
					<Flex align="center" gap={2} mb={4}>
						<Icon as={FiUserPlus} color={ORANGE} />
						<Text color="white" fontWeight="semibold">
							Add a co-host
						</Text>
					</Flex>

					{full ? (
						<Text color="gray.400" fontSize="sm">
							This event has the maximum of {data.max} co-hosts. Remove someone to add another.
						</Text>
					) : (
						<>
							<Text color="gray.300" fontSize="xs" fontWeight="bold" textTransform="uppercase" letterSpacing="0.06em" mb={2}>
								1 · Their email
							</Text>
							<Input
								type="email"
								value={email}
								onChange={(e) => {
									setEmail(e.target.value)
									if (error) setError("")
								}}
								placeholder="name@example.com"
								{...inputProps}
							/>
							<Text color="gray.500" fontSize="xs" mt={1.5}>
								We&apos;ll email them. No Jetzy account yet? They become a co-host once they sign in with this email.
							</Text>

							<Flex align="center" justify="space-between" mt={5} mb={2} gap={2} wrap="wrap">
								<Text color="gray.300" fontSize="xs" fontWeight="bold" textTransform="uppercase" letterSpacing="0.06em">
									2 · Their role
								</Text>
								<Button size="xs" variant="link" color="gray.400" _hover={{ color: "white" }} onClick={() => setShowCompare((v) => !v)}>
									{showCompare ? "Hide role comparison" : "Compare roles"}
								</Button>
							</Flex>
							<Collapse in={showCompare} animateOpacity>
								<Box mb={3}>
									<CompareRoles />
								</Box>
							</Collapse>
							<RolePicker
								role={newRole}
								permissions={newPerms}
								onChange={(r, p) => {
									setNewRole(r)
									setNewPerms(p)
									if (error) setError("")
								}}
							/>

							{error && (
								<Text color="red.300" fontSize="sm" mt={3}>
									{error}
								</Text>
							)}

							<Flex
								mt={5}
								pt={4}
								borderTop="1px solid #2a2a2a"
								align={{ base: "stretch", sm: "center" }}
								justify="space-between"
								gap={3}
								direction={{ base: "column", sm: "row" }}
							>
								<Text color="gray.400" fontSize="sm">
									{newPerms.length ? (
										<>
											Adding as{" "}
											<Text as="span" color="white" fontWeight="semibold">
												{CO_HOST_ROLE_LABELS[newRole]}
											</Text>{" "}
											· {accessSummary(newPerms)}
										</>
									) : (
										"Switch on at least one area."
									)}
								</Text>
								<Button
									type="submit"
									leftIcon={<FiUserPlus />}
									bg={ORANGE}
									color="black"
									_hover={{ bg: "#E68422" }}
									_active={{ bg: "#D57618" }}
									isLoading={adding}
									isDisabled={!email.trim() || !newPerms.length}
									flexShrink={0}
								>
									Add co-host
								</Button>
							</Flex>
						</>
					)}
				</Box>
			)}

			{/* Team */}
			<Box>
				<Text color="gray.300" fontSize="xs" fontWeight="bold" textTransform="uppercase" letterSpacing="0.06em" mb={2}>
					Your team
				</Text>
				<Box {...CARD} overflow="hidden">
					{data.owner && row(data.owner, "Owner")}
					{data.coHosts.map((p) => row(p, "Co-host"))}
					{data.coHosts.length === 0 && (
						<Flex direction="column" align="center" textAlign="center" px={4} py={6} gap={1}>
							<Icon as={FiUsers} color="gray.600" boxSize={6} />
							<Text color="gray.300" fontSize="sm" fontWeight="semibold">
								No co-hosts yet
							</Text>
							<Text color="gray.500" fontSize="xs">
								{data.canEdit ? "Add someone above to help run this event." : "The owner hasn't added anyone else."}
							</Text>
						</Flex>
					)}
				</Box>
			</Box>

			{/* Event page */}
			{data.canEdit && (
				<Flex {...CARD} p={4} align="center" justify="space-between" gap={4}>
					<Box minW={0}>
						<Text color="white" fontWeight="semibold">
							Show co-hosts on the event page
						</Text>
						<Text color="gray.500" fontSize="xs" mt={0.5}>
							{data.hideCoHosts
								? "Off — \"Hosted By\" lists only the owner. Co-hosts keep their access."
								: "On — \"Hosted By\" lists the owner and every co-host who has signed in."}
						</Text>
					</Box>
					<Switch
						colorScheme="orange"
						isChecked={!data.hideCoHosts}
						isDisabled={savingShow}
						onChange={(e) => setShowOnPage(e.target.checked)}
						aria-label="Show co-hosts on the event page"
						flexShrink={0}
					/>
				</Flex>
			)}
		</Box>
	)
}
