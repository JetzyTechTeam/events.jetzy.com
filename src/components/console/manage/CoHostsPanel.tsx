import React, { useState } from "react"
import axios from "axios"
import { useRouter } from "next/router"
import { useQuery, useQueryClient } from "@tanstack/react-query"
import { Badge, Box, Button, Flex, Input, Spinner, Text } from "@chakra-ui/react"
import { FiLogOut, FiTrash2, FiUserPlus } from "react-icons/fi"
import { Error as ToastError, Success } from "@/lib/_toaster"

/**
 * Manage Event → Co-hosts (2026-12-14). API: `api/events/[eventId]/co-hosts.ts`.
 *
 * - Owner / admin: add ANY email, remove anyone. An email with no Jetzy account yet is an
 *   invite ("Invited" row) that becomes a co-host when they sign in with it.
 * - Co-host: read-only list, can "Leave" (removes themselves, then back to My Events).
 * - A co-host can do everything the owner can except delete the event or change co-hosts.
 */

type Person = { email: string; name: string; isYou: boolean; pending?: boolean }
type CoHostData = { owner: Person | null; coHosts: Person[]; canEdit: boolean; isCoHost: boolean; max: number }

const inputProps = {
	color: "white",
	bg: "#101010",
	border: "1px solid #434343",
	_placeholder: { color: "gray.500" },
	_hover: { borderColor: "#5a5a5a" },
	_focus: { borderColor: "#F79432", boxShadow: "0 0 0 1px #F79432" },
}

const apiError = (e: any, fallback: string) => e?.response?.data?.message || fallback

export default function CoHostsPanel({ eventId }: { eventId: string }) {
	const router = useRouter()
	const queryClient = useQueryClient()
	const queryKey = ["event-co-hosts", eventId]
	const [email, setEmail] = useState("")
	const [error, setError] = useState("")
	const [adding, setAdding] = useState(false)
	const [removing, setRemoving] = useState<string | null>(null)

	const { data, isLoading, isError } = useQuery({
		queryKey,
		queryFn: async () => (await axios.get(`/api/events/${eventId}/co-hosts`)).data.data as CoHostData,
		enabled: !!eventId,
	})

	const add = async (e: React.FormEvent) => {
		e.preventDefault()
		const value = email.trim()
		if (!value) return
		setAdding(true)
		setError("")
		try {
			const res = await axios.post(`/api/events/${eventId}/co-hosts`, { email: value })
			queryClient.setQueryData(queryKey, res.data.data)
			setEmail("")
			Success(res.data.message || "Co-host added.")
		} catch (err: any) {
			setError(apiError(err, "Couldn't add this co-host."))
		} finally {
			setAdding(false)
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

	const row = (person: Person, label: "Owner" | "Co-host") => (
		<Flex
			key={`${label}:${person.email}`}
			align="center"
			gap={3}
			px={4}
			py={3}
			borderBottom="1px solid #2a2a2a"
			_last={{ borderBottom: "none" }}
			wrap={{ base: "wrap", sm: "nowrap" }}
		>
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
				</Flex>
				<Text color="gray.400" fontSize="sm" noOfLines={1} sx={{ overflowWrap: "anywhere" }}>
					{person.pending ? "Waiting for them to sign up with this email" : person.email}
				</Text>
			</Box>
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
	)

	return (
		<Box className="flex flex-col gap-4">
			<Box>
				<Text color="white" fontSize="lg" fontWeight="bold">
					Co-hosts
				</Text>
				<Text color="gray.400" fontSize="sm">
					Co-hosts can do everything you can on this event: edit it, manage tickets and guests, approve bookings, check people in and send
					blasts. Only the owner or an admin can delete the event or change co-hosts.
				</Text>
			</Box>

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
