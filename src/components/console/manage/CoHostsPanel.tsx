import React, { useState } from "react"
import axios from "axios"
import { useRouter } from "next/router"
import { useQuery, useQueryClient } from "@tanstack/react-query"
import { Badge, Box, Button, Checkbox, Flex, Input, Select, SimpleGrid, Spinner, Switch, Text } from "@chakra-ui/react"
import { FiEdit2, FiLogOut, FiTrash2, FiUserPlus } from "react-icons/fi"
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
 * Manage Event → Co-hosts (2026-12-14). API: `api/events/[eventId]/co-hosts.ts`.
 *
 * - Owner / admin: add ANY email with a ROLE, change a co-host's role, remove anyone. An email
 *   with no Jetzy account yet is an invite ("Invited" row) that becomes a co-host on sign-in.
 * - Co-host: read-only list, sees their own access, can "Leave".
 * - Roles = which modules a co-host may use (`HOST_PERMISSIONS` in src/lib/event-hosts.ts). Only
 *   the owner / an admin can delete the event or change co-hosts, whatever the role.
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

const inputProps = {
	color: "white",
	bg: "#101010",
	border: "1px solid #434343",
	_placeholder: { color: "gray.500" },
	_hover: { borderColor: "#5a5a5a" },
	_focus: { borderColor: "#F79432", boxShadow: "0 0 0 1px #F79432" },
}

const apiError = (e: any, fallback: string) => e?.response?.data?.message || fallback

const ROLE_OPTIONS: CoHostRoleKey[] = ["full", "manager", "door", "marketer", "custom"]

/** One line under each preset in the picker, so the host knows what they're choosing. */
const ROLE_HINTS: Record<CoHostRoleKey, string> = {
	full: "Everything the owner can do, except delete the event or change co-hosts.",
	manager: "Everything except sales & revenue.",
	door: "Check guests in at the door only.",
	marketer: "Invites & blasts, referral codes & marketing links, sales.",
	custom: "Pick exactly what they can access.",
}

const permissionsFor = (role: CoHostRoleKey, custom: HostPermission[]): HostPermission[] =>
	role === "custom" ? custom : [...CO_HOST_PRESETS[role]]

const roleLabel = (p: Person) => (p.role ? CO_HOST_ROLE_LABELS[p.role] : "View only")

/** Preset select + the module checkboxes. Ticking away from a preset turns it into Custom. */
function RolePicker({
	role,
	permissions,
	onChange,
}: {
	role: CoHostRoleKey
	permissions: HostPermission[]
	onChange: (role: CoHostRoleKey, permissions: HostPermission[]) => void
}) {
	const toggle = (perm: HostPermission) => {
		const next = permissions.includes(perm) ? permissions.filter((p) => p !== perm) : [...permissions, perm]
		const ordered = HOST_PERMISSIONS.filter((p) => next.includes(p))
		onChange(roleForPermissions(ordered), ordered)
	}
	return (
		<Box>
			<Select
				value={role}
				onChange={(e) => {
					const r = e.target.value as CoHostRoleKey
					onChange(r, r === "custom" ? permissions : permissionsFor(r, permissions))
				}}
				{...inputProps}
				sx={{ option: { background: "#101010", color: "white" } }}
			>
				{ROLE_OPTIONS.map((r) => (
					<option key={r} value={r}>
						{CO_HOST_ROLE_LABELS[r]}
					</option>
				))}
			</Select>
			<Text color="gray.500" fontSize="xs" mt={1}>
				{ROLE_HINTS[role]}
			</Text>
			<SimpleGrid columns={{ base: 1, sm: 2 }} spacing={2} mt={3}>
				{HOST_PERMISSIONS.map((perm) => (
					<Checkbox
						key={perm}
						isChecked={permissions.includes(perm)}
						onChange={() => toggle(perm)}
						colorScheme="orange"
						alignItems="flex-start"
					>
						<Text as="span" color="white" fontSize="sm" fontWeight="semibold" display="block" lineHeight="1.3">
							{HOST_PERMISSION_INFO[perm].label}
						</Text>
						<Text as="span" color="gray.500" fontSize="xs" display="block" lineHeight="1.3">
							{HOST_PERMISSION_INFO[perm].description}
						</Text>
					</Checkbox>
				))}
			</SimpleGrid>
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
				<Spinner color="#F79432" />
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
		return (
			<Box key={`${label}:${person.email}`} borderBottom="1px solid #2a2a2a" _last={{ borderBottom: "none" }}>
				<Flex align="center" gap={3} px={4} py={3} wrap={{ base: "wrap", sm: "nowrap" }}>
					<Flex
						h="36px"
						w="36px"
						shrink={0}
						align="center"
						justify="center"
						rounded="full"
						bg={label === "Owner" ? "#F79432" : "#2a2a2a"}
						color={label === "Owner" ? "black" : "white"}
						fontWeight="bold"
						fontSize="sm"
					>
						{(person.name || person.email).charAt(0).toUpperCase()}
					</Flex>
					<Box flex="1" minW={0}>
						<Flex align="center" gap={2} wrap="wrap">
							<Text color="white" fontWeight="semibold" noOfLines={1}>
								{person.name}
							</Text>
							{person.isYou && (
								<Text as="span" color="gray.400" fontSize="sm">
									(you)
								</Text>
							)}
							<Badge
								fontSize="10px"
								rounded="full"
								px={2}
								bg={label === "Owner" ? "rgba(247,148,50,0.15)" : person.pending ? "rgba(96,165,250,0.15)" : "#2a2a2a"}
								color={label === "Owner" ? "#F79432" : person.pending ? "blue.300" : "gray.300"}
							>
								{person.pending ? "Invited" : label}
							</Badge>
							{label === "Co-host" && (
								<Badge fontSize="10px" rounded="full" px={2} bg="rgba(247,148,50,0.10)" color="#F7B26A">
									{roleLabel(person)}
								</Badge>
							)}
						</Flex>
						<Text color="gray.400" fontSize="sm" noOfLines={1} sx={{ overflowWrap: "anywhere" }}>
							{person.pending ? "Waiting for them to sign up with this email" : person.email}
						</Text>
					</Box>
					{label === "Co-host" && data.canEdit && !isEditing && (
						<Button
							size="xs"
							variant="outline"
							color="white"
							borderColor="#434343"
							_hover={{ bg: "#2a2a2a" }}
							leftIcon={<FiEdit2 />}
							onClick={() => startEdit(person)}
							data-analytics-ignore=""
						>
							Change role
						</Button>
					)}
					{label === "Co-host" && (data.canEdit || person.isYou) && (
						<Button
							size="xs"
							variant="outline"
							color={person.isYou ? "white" : "red.300"}
							borderColor="#434343"
							_hover={{ bg: "#2a2a2a" }}
							leftIcon={person.isYou ? <FiLogOut /> : <FiTrash2 />}
							isLoading={removing === person.email}
							onClick={() => remove(person)}
							data-analytics-ignore=""
						>
							{person.isYou ? "Leave" : person.pending ? "Cancel invite" : "Remove"}
						</Button>
					)}
				</Flex>
				{isEditing && (
					<Box px={4} pb={4}>
						<Box bg="#0B0B0B" border="1px solid #2a2a2a" rounded="lg" p={3}>
							<RolePicker
								role={editRole}
								permissions={editPerms}
								onChange={(r, p) => {
									setEditRole(r)
									setEditPerms(p)
								}}
							/>
							<Flex gap={2} mt={3} justify="flex-end">
								<Button size="sm" variant="ghost" color="gray.300" _hover={{ bg: "#2a2a2a" }} onClick={() => setEditing(null)}>
									Cancel
								</Button>
								<Button size="sm" bg="#F79432" color="black" _hover={{ bg: "#E68422" }} isLoading={savingRole} onClick={() => saveRole(person)}>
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
			<Box>
				<Text color="white" fontSize="lg" fontWeight="bold">
					Co-hosts
				</Text>
				<Text color="gray.400" fontSize="sm">
					Give each co-host a role to choose what they can see and do on this event. Only the owner or an admin can delete the event or
					change co-hosts.
				</Text>
			</Box>

			{/* A co-host's own access, so they know why some tabs aren't there. */}
			{data.isCoHost && !data.canEdit && myAccess && (
				<Box bg="#101010" border="1px solid #2a2a2a" rounded="xl" p={4}>
					<Text color="white" fontWeight="semibold" mb={2}>
						What you can do
					</Text>
					{myAccess.length ? (
						<Flex gap={2} wrap="wrap">
							{myAccess.map((p) => (
								<Badge key={p} rounded="full" px={2.5} py={1} bg="#2a2a2a" color="gray.200" fontSize="11px" textTransform="none">
									{HOST_PERMISSION_INFO[p].label}
								</Badge>
							))}
						</Flex>
					) : (
						<Text color="gray.400" fontSize="sm">
							View only. Ask the event owner if you need access to more.
						</Text>
					)}
				</Box>
			)}

			{data.canEdit && (
				<Box as="form" onSubmit={add} bg="#101010" border="1px solid #2a2a2a" rounded="xl" p={4}>
					<Text color="white" fontWeight="semibold" mb={2}>
						Add a co-host
					</Text>
					<Flex gap={2} direction={{ base: "column", sm: "row" }}>
						<Input
							type="email"
							value={email}
							onChange={(e) => {
								setEmail(e.target.value)
								if (error) setError("")
							}}
							placeholder="Their email address"
							isDisabled={full}
							{...inputProps}
						/>
						<Button
							type="submit"
							leftIcon={<FiUserPlus />}
							bg="#F79432"
							color="black"
							_hover={{ bg: "#E68422" }}
							_active={{ bg: "#D57618" }}
							isLoading={adding}
							isDisabled={!email.trim() || full}
							flexShrink={0}
						>
							Add co-host
						</Button>
					</Flex>
					{!full && (
						<Box mt={3}>
							<Text color="gray.300" fontSize="sm" fontWeight="semibold" mb={1}>
								Role
							</Text>
							<RolePicker
								role={newRole}
								permissions={newPerms}
								onChange={(r, p) => {
									setNewRole(r)
									setNewPerms(p)
								}}
							/>
						</Box>
					)}
					{error ? (
						<Text color="red.300" fontSize="sm" mt={2}>
							{error}
						</Text>
					) : (
						<Text color="gray.500" fontSize="xs" mt={2}>
							{full
								? `This event has the maximum of ${data.max} co-hosts.`
								: "We'll email them. No Jetzy account yet? They get an invite and become a co-host once they sign up with this email."}
						</Text>
					)}
				</Box>
			)}

			{data.canEdit && (
				<Flex bg="#101010" border="1px solid #2a2a2a" rounded="xl" p={4} align="center" justify="space-between" gap={4}>
					<Box minW={0}>
						<Text color="white" fontWeight="semibold">
							Show co-hosts on the event page
						</Text>
						<Text color="gray.500" fontSize="xs" mt={0.5}>
							Lists them under &quot;Hosted By&quot; beside you. Off = only the owner is shown. Their access doesn&apos;t change.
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

			<Box bg="#101010" border="1px solid #2a2a2a" rounded="xl" overflow="hidden">
				{data.owner && row(data.owner, "Owner")}
				{data.coHosts.map((p) => row(p, "Co-host"))}
				{data.coHosts.length === 0 && (
					<Text color="gray.500" fontSize="sm" px={4} py={4}>
						No co-hosts yet.{data.canEdit ? " Add someone above to help run this event." : ""}
					</Text>
				)}
			</Box>
		</Box>
	)
}
