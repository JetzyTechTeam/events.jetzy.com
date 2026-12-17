import React from "react"
import { Box, Button, Flex, Input, Select, Spinner, Text } from "@chakra-ui/react"
import InterestsSelector from "@/components/events/InterestsSelector"
import { useCityAutocomplete } from "@/hooks/useCityAutocomplete"
import { INVITE_DISTANCE_OPTIONS, type InviteFilterLocation, type InviteUserFilters } from "@/lib/invite-user-filters"

/**
 * Location + interest filters under "Search Jetzy Users" (Manage → Invite Guests).
 * Location: anywhere / near the event's own pin / near a city the host picks, within N miles.
 * Interests: the shared Jetzy taxonomy, pick-only (no creating interests from a filter).
 * The values go to the backend through `inviteFilterParams` (src/lib/invite-user-filters.ts).
 */

type LocationMode = "anywhere" | "event" | "city"

type Props = {
	value: InviteUserFilters
	onChange: (next: InviteUserFilters) => void
	/** The event's map pin, when it has one — offered as "Near this event". */
	eventLocation: InviteFilterLocation | null
}

export default function InviteUserFilters({ value, onChange, eventLocation }: Props) {
	const [mode, setMode] = React.useState<LocationMode>(() => (value.location ? "city" : "anywhere"))
	const [cityText, setCityText] = React.useState("")
	const [cityOpen, setCityOpen] = React.useState(false)
	const [resolving, setResolving] = React.useState(false)
	const [cityError, setCityError] = React.useState("")
	const { status, predictions, loading, search, pick, reset } = useCityAutocomplete(process.env.NEXT_PUBLIC_GOOGLE_API_KEY)

	const setLocation = (location: InviteFilterLocation | null) => onChange({ ...value, location })

	const changeMode = (next: LocationMode) => {
		setMode(next)
		setCityError("")
		if (next === "anywhere") setLocation(null)
		else if (next === "event") setLocation(eventLocation)
		else {
			// A city has to be picked before anything is filtered.
			setLocation(null)
			setCityText("")
			reset()
		}
	}

	const choosePrediction = async (placeId: string, label: string) => {
		setCityOpen(false)
		setCityText(label)
		setResolving(true)
		setCityError("")
		const place = await pick(placeId)
		setResolving(false)
		if (place && typeof place.latitude === "number" && typeof place.longitude === "number") {
			setLocation({ label, lat: place.latitude, lng: place.longitude })
		} else {
			setLocation(null)
			setCityError("Couldn't find that city on the map. Try another.")
		}
	}

	const fieldStyle = { bg: "#2a2a2a", borderColor: "#3a3a3a", color: "white", _placeholder: { color: "gray.500" } } as const

	return (
		<Box bg="#252525" borderRadius="xl" borderWidth="1px" borderColor="#333" p={3} display="flex" flexDirection="column" gap={3}>
			<Box>
				<Text fontSize="sm" fontWeight="semibold" color="gray.400" mb={2}>Location</Text>
				<Flex gap={2} wrap="wrap">
					<Select size="sm" maxW={{ base: "100%", sm: "220px" }} value={mode} onChange={(e) => changeMode(e.target.value as LocationMode)} {...fieldStyle}>
						<option value="anywhere" style={{ background: "#2a2a2a" }}>Anywhere</option>
						{eventLocation && <option value="event" style={{ background: "#2a2a2a" }}>Near this event</option>}
						<option value="city" style={{ background: "#2a2a2a" }}>Near a city…</option>
					</Select>
					{mode !== "anywhere" && (
						<Select
							size="sm"
							maxW={{ base: "100%", sm: "170px" }}
							value={String(value.distance)}
							onChange={(e) => onChange({ ...value, distance: Number(e.target.value) })}
							aria-label="Distance"
							{...fieldStyle}
						>
							{INVITE_DISTANCE_OPTIONS.map((miles) => (
								<option key={miles} value={miles} style={{ background: "#2a2a2a" }}>Within {miles} miles</option>
							))}
						</Select>
					)}
				</Flex>

				{mode === "event" && eventLocation && (
					<Text fontSize="xs" color="gray.500" mt={2} noOfLines={1}>Around {eventLocation.label}</Text>
				)}

				{mode === "city" && (
					<Box position="relative" mt={2}>
						{status === "unavailable" ? (
							<Text fontSize="xs" color="red.300">City search isn&apos;t available right now. Use &ldquo;Near this event&rdquo; or try again later.</Text>
						) : (
							<>
								<Flex align="center" gap={2}>
									<Input
										size="sm"
										placeholder={status === "loading" ? "Loading city search…" : "Type a city"}
										isDisabled={status === "loading"}
										value={cityText}
										onChange={(e) => {
											setCityText(e.target.value)
											setCityOpen(true)
											setCityError("")
											if (value.location) setLocation(null)
											search(e.target.value, undefined, { anyCountry: true })
										}}
										onKeyDown={(e) => {
											// Inside the search <form>: Enter here would run the search with no city picked.
											if (e.key === "Enter") e.preventDefault()
											if (e.key === "Escape") setCityOpen(false)
										}}
										onBlur={() => setTimeout(() => setCityOpen(false), 150)}
										{...fieldStyle}
									/>
									{(loading || resolving) && <Spinner size="sm" color="gray.400" />}
								</Flex>
								{cityOpen && predictions.length > 0 && (
									<Box position="absolute" zIndex={10} top="100%" left={0} right={0} mt={1} bg="#2a2a2a" borderWidth="1px" borderColor="#3a3a3a" borderRadius="md" maxH="200px" overflowY="auto">
										{predictions.map((p) => (
											<Box
												key={p.placeId}
												as="button"
												type="button"
												display="block"
												w="100%"
												textAlign="left"
												px={3}
												py={2}
												_hover={{ bg: "#333" }}
												onMouseDown={(e: React.MouseEvent) => e.preventDefault()}
												onClick={() => choosePrediction(p.placeId, p.secondary ? `${p.main}, ${p.secondary}` : p.main)}
											>
												<Text fontSize="sm">{p.main}</Text>
												{p.secondary && <Text fontSize="xs" color="gray.500">{p.secondary}</Text>}
											</Box>
										))}
									</Box>
								)}
								{cityError && <Text fontSize="xs" color="red.300" mt={1}>{cityError}</Text>}
							</>
						)}
					</Box>
				)}

				{value.location && (
					<Text fontSize="xs" color="gray.500" mt={2}>People who haven&apos;t shared a location in the app are left out.</Text>
				)}
			</Box>

			<InterestsSelector
				selected={value.interests}
				onChange={(interests) => onChange({ ...value, interests })}
				allowCreate={false}
				label="Interests (any of)"
				listMaxH="240px"
			/>

			{(value.location || value.interests.length > 0) && (
				<Flex justify="flex-end">
					<Button
						size="xs"
						variant="ghost"
						color="gray.400"
						_hover={{ color: "white", bg: "#333" }}
						onClick={() => {
							setMode("anywhere")
							setCityText("")
							setCityError("")
							reset()
							onChange({ ...value, location: null, interests: [] })
						}}
					>
						Clear filters
					</Button>
				</Flex>
			)}
		</Box>
	)
}
