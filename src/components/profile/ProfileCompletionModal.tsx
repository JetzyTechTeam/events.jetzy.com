import React from "react"
import { Modal, ModalOverlay, ModalContent } from "@chakra-ui/react"
import { signOut, useSession } from "next-auth/react"
import { useCityAutocomplete, type CityPrediction } from "@/hooks/useCityAutocomplete"
import { uploadFile } from "@/services/upload.service"
import { useAppDispatch } from "@Jetzy/redux/stores"
import { destroySession } from "@Jetzy/redux/reducers/appSlice"
import Spinner from "@Jetzy/components/misc/Spinner"
import { countryCodeForName, listCountries } from "@/lib/countries"
import ProfilePhotoCropper, { type CropView } from "./ProfilePhotoCropper"
import {
	GENDER_OPTIONS,
	dobParts,
	hasLocation,
	isDefaultAvatar,
	isPlaceholderName,
	placeToProfileLocation,
	toBackendDob,
	NAME_PLACEHOLDER_ERROR,
	type JetzyProfile,
	type ProfileLocation,
} from "@/lib/jetzy-profile"

/**
 * "Complete your profile" — the same two steps the mobile app asks (photo, full name, date of
 * birth; then gender), plus location, which the portal also requires. Saves through
 * `PUT /api/profile`, which writes the backend profile mobile reads.
 *
 * Deliberately NOT dismissible: no close button, overlay click or Esc. Logout is offered instead
 * so nobody is trapped.
 */

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"]

const daysIn = (year?: number, month?: number) => (month ? new Date(Date.UTC(year || 2000, month, 0)).getUTCDate() : 31)

const fieldClass =
	"w-full rounded-xl border border-[#343536] bg-[#090C10] px-4 py-3 text-sm text-white placeholder:text-gray-500 focus:outline-none focus:ring-2 focus:ring-app"

/**
 * The city field, searched within the chosen country — the same Country + City pair the mobile app
 * asks for. Google Places still does the searching because a picked city carries coordinates, which
 * `sync_location` needs exactly as mobile sends them.
 *
 * The suggestions are OURS, drawn inside the dialog under the field. Google's own dropdown
 * (`.pac-container`) is appended to `<body>` and positioned against the input, so in a centred modal
 * it landed half off-screen or over the dialog's edge and people didn't see it. A list in the
 * dialog's own flow scrolls with the form and cannot be clipped or mispositioned.
 *
 * Predictions come from `useCityAutocomplete` — our own hook, because the library's service hook
 * reads a bare `google` and threw `ReferenceError` (blanking this form) whenever the Maps script
 * hadn't loaded. When it can't load, the field falls back to a plain typed city.
 */

function ProfileCityInput({
	value,
	countryCode,
	onTextChange,
	onPick,
	onSearchableChange,
	onResolvingChange,
}: {
	value: string
	countryCode?: string
	onTextChange: (text: string) => void
	onPick: (location: ProfileLocation) => void
	/** False when Google Places can't load — the form then accepts a typed city. */
	onSearchableChange?: (searchable: boolean) => void
	/** True while a picked city's coordinates are being fetched — the form holds Complete meanwhile. */
	onResolvingChange?: (resolving: boolean) => void
}) {
	const [open, setOpen] = React.useState(false)
	const [highlighted, setHighlighted] = React.useState(0)
	const [resolving, setResolving] = React.useState(false)
	const blurTimer = React.useRef<ReturnType<typeof setTimeout> | null>(null)
	const listRef = React.useRef<HTMLDivElement>(null)
	const inputRef = React.useRef<HTMLInputElement>(null)
	const wrapperRef = React.useRef<HTMLDivElement>(null)
	/**
	 * A finger (or mouse) is down on the suggestion list. On a phone, tapping a suggestion also drops
	 * the keyboard: the input blurs, the viewport resizes, and the tap's `click` can arrive well after
	 * the old 150ms blur-close — the list was already gone and the pick was lost. While this is set
	 * the blur does not close the list.
	 */
	const pointerInListRef = React.useRef(false)
	/** Bumped on every pick and every keystroke, so a slow details lookup can't overwrite a newer choice. */
	const pickIdRef = React.useRef(0)
	/**
	 * Open upwards when the space under the field is too small to show the list.
	 *
	 * On a phone the on-screen keyboard covers the bottom of the screen, and this field sits near the
	 * bottom of the dialog — so a list rendered below it was drawn behind the keyboard. `visualViewport`
	 * is what shrinks when the keyboard opens; `innerHeight` does not, on iOS.
	 */
	const [placeAbove, setPlaceAbove] = React.useState(false)

	const { status, predictions, loading, search, pick, reset } = useCityAutocomplete(process.env.NEXT_PUBLIC_GOOGLE_API_KEY)
	const searchable = status !== "unavailable"

	React.useEffect(() => {
		onSearchableChange?.(searchable)
	}, [searchable, onSearchableChange])

	React.useEffect(() => {
		onResolvingChange?.(resolving)
	}, [resolving, onResolvingChange])

	// With the list open, a tap anywhere outside the field and its list closes it (the blur alone no
	// longer does while a finger is on the list).
	React.useEffect(() => {
		if (!open) return
		const onDocPointerDown = (e: PointerEvent) => {
			if (wrapperRef.current && !wrapperRef.current.contains(e.target as Node)) setOpen(false)
		}
		document.addEventListener("pointerdown", onDocPointerDown)
		return () => document.removeEventListener("pointerdown", onDocPointerDown)
	}, [open])

	React.useEffect(() => () => {
		if (blurTimer.current) clearTimeout(blurTimer.current)
	}, [])

	// A freshly opened list must be visible even when it opens below a field near the dialog's fold.
	// On OPEN only — re-scrolling on every new batch of predictions moved the list under a finger
	// that was about to tap it.
	React.useEffect(() => {
		if (!open) return
		const id = setTimeout(() => listRef.current?.scrollIntoView({ block: "nearest" }), 50)
		return () => clearTimeout(id)
	}, [open])

	// Keep the highlighted row in view when arrowing through a scrolled list.
	React.useEffect(() => {
		const el = listRef.current?.children[highlighted] as HTMLElement | undefined
		el?.scrollIntoView({ block: "nearest" })
	}, [highlighted])

	// Enough room below for a list, or does it have to open upwards? Re-measured while the list is
	// open, because the keyboard appears AFTER focus and changes the answer.
	const measureSpace = React.useCallback(() => {
		const rect = inputRef.current?.getBoundingClientRect()
		if (!rect) return
		const viewportHeight = (typeof window !== "undefined" && window.visualViewport?.height) || window.innerHeight
		const below = viewportHeight - rect.bottom
		// Roughly two rows plus padding — less than this and the list is not usefully visible.
		setPlaceAbove(below < 170 && rect.top > below)
	}, [])

	React.useEffect(() => {
		if (!open) return
		measureSpace()
		const viewport = typeof window !== "undefined" ? window.visualViewport : undefined
		viewport?.addEventListener("resize", measureSpace)
		viewport?.addEventListener("scroll", measureSpace)
		window.addEventListener("resize", measureSpace)
		return () => {
			viewport?.removeEventListener("resize", measureSpace)
			viewport?.removeEventListener("scroll", measureSpace)
			window.removeEventListener("resize", measureSpace)
		}
	}, [open, measureSpace])

	const choose = async (prediction: CityPrediction) => {
		pointerInListRef.current = false
		setOpen(false)
		const id = ++pickIdRef.current
		// Selected at once, by name: the field shows it and the form has a city before Google answers.
		onPick({ city: prediction.main })
		setResolving(true)
		const picked = await pick(prediction.placeId)
		// The person typed or picked again meanwhile — this answer is about an old choice.
		if (id !== pickIdRef.current) return
		setResolving(false)
		// No answer: the name-only city stands (it saves without coordinates, which `sync_location`
		// skips — the same as a typed city). It used to be CLEARED here, so a real pick read as none.
		if (picked) onPick({ ...picked, city: picked.city || prediction.main })
	}

	const showList = searchable && open && !!countryCode && (predictions.length > 0 || loading || !!value.trim())

	const list = showList ? (
		<div
			id="profile-city-list"
			ref={listRef}
			role="listbox"
			className={`${placeAbove ? "mb-2" : "mt-2"} max-h-56 overflow-y-auto rounded-xl border border-[#434343] bg-[#141414]`}
			onPointerDown={() => {
				pointerInListRef.current = true
			}}
			onPointerUp={() => {
				// `click` follows pointerup; release the guard just after it has had its chance.
				setTimeout(() => {
					pointerInListRef.current = false
				}, 400)
			}}
			onPointerCancel={() => {
				pointerInListRef.current = false
			}}
			// Desktop: keep focus in the input while clicking a suggestion, so no blur happens at all.
			onMouseDown={(e) => e.preventDefault()}
		>
			{predictions.map((p, i) => (
				<button
					key={p.placeId}
					type="button"
					role="option"
					aria-selected={i === highlighted}
					onMouseEnter={() => setHighlighted(i)}
					onClick={() => choose(p)}
					className={`block w-full border-b border-[#2A2A2A] px-4 py-3 text-left last:border-b-0 ${
						i === highlighted ? "bg-[#2A2A2A]" : ""
					}`}
				>
					<span className="block text-base text-white">{p.main}</span>
					{p.secondary && <span className="block text-sm text-gray-400">{p.secondary}</span>}
				</button>
			))}
			{predictions.length === 0 && (
				<p className="px-4 py-3 text-sm text-gray-400">{loading ? "Searching…" : "No cities found"}</p>
			)}
		</div>
	) : null

	return (
		<div className="relative" ref={wrapperRef}>
			{/* Above the field when the keyboard leaves no room below it — see `placeAbove`. */}
			{placeAbove && list}
			<input
				ref={inputRef}
				id="profile-city"
				type="text"
				value={value}
				disabled={!countryCode}
				role="combobox"
				aria-expanded={showList}
				aria-controls="profile-city-list"
				aria-autocomplete="list"
				onChange={(e) => {
					// Typing replaces any pick, including one whose details are still loading.
					pickIdRef.current += 1
					setResolving(false)
					onTextChange(e.target.value)
					setHighlighted(0)
					setOpen(true)
					if (searchable) search(e.target.value, countryCode)
				}}
				onFocus={() => {
					if (searchable && value.trim()) setOpen(true)
					// The keyboard slides up after focus; give it a moment, then bring the field (and the
					// room around it) into the shrunken viewport and re-measure which way to open.
					setTimeout(() => {
						inputRef.current?.scrollIntoView({ block: "center", behavior: "smooth" })
						measureSpace()
					}, 300)
				}}
				onBlur={() => {
					// Delayed — a click on a suggestion fires after blur. Never while a finger is on the
					// list: that tap is a pick in progress (see `pointerInListRef`).
					blurTimer.current = setTimeout(() => {
						if (!pointerInListRef.current) setOpen(false)
					}, 150)
				}}
				onKeyDown={(e) => {
					if (e.key === "Escape") {
						setOpen(false)
						reset()
						return
					}
					if (!showList || predictions.length === 0) return
					if (e.key === "ArrowDown") {
						e.preventDefault()
						setHighlighted((i) => (i + 1) % predictions.length)
					} else if (e.key === "ArrowUp") {
						e.preventDefault()
						setHighlighted((i) => (i - 1 + predictions.length) % predictions.length)
					} else if (e.key === "Enter") {
						e.preventDefault()
						choose(predictions[highlighted])
					}
				}}
				placeholder={countryCode ? "Search your city" : "Select a country first"}
				autoComplete="off"
				className={`mt-2 ${fieldClass} text-base disabled:cursor-not-allowed disabled:opacity-50`}
			/>

			{!placeAbove && list}

			{resolving && <p className="mt-2 text-sm text-gray-400">Getting that city…</p>}
		</div>
	)
}

type Props = {
	isOpen: boolean
	initialProfile?: JetzyProfile
	onCompleted: (profile?: JetzyProfile) => void
	/** A line above the steps, e.g. after a purchase — "You're in", then why we're asking. */
	intro?: string
}

export default function ProfileCompletionModal({ isOpen, initialProfile, onCompleted, intro }: Props) {
	const { data: session, update } = useSession()
	const dispatch = useAppDispatch()

	const [step, setStep] = React.useState<1 | 2>(1)
	const [image, setImage] = React.useState("")
	const [uploading, setUploading] = React.useState(false)
	// The photo being positioned. While set, the cropper takes the place of the form.
	const [cropFile, setCropFile] = React.useState<File | null>(null)
	// The ORIGINAL of the photo now showing, and where it was left — so "Adjust position" reopens
	// the same picture rather than sending the person back to their gallery. Only for a photo
	// chosen in this sitting: a stored one is a url on another origin, which a canvas can't read.
	const [photoSource, setPhotoSource] = React.useState<{ file: File; view?: CropView } | null>(null)
	const [fullName, setFullName] = React.useState("")
	const [month, setMonth] = React.useState<number | undefined>()
	const [day, setDay] = React.useState<number | undefined>()
	const [year, setYear] = React.useState<number | undefined>()
	const [gender, setGender] = React.useState("")
	const [location, setLocation] = React.useState<ProfileLocation>({})
	const [cityText, setCityText] = React.useState("")
	const [countryCode, setCountryCode] = React.useState("")
	/** Google Places reachable? False falls the field back to a plain typed city. */
	const [citySearchable, setCitySearchable] = React.useState(true)
	// A picked city's coordinates are on their way — Complete waits so it can't save without them.
	const [cityResolving, setCityResolving] = React.useState(false)
	// "Pick your city" is shown under the City field itself, not only at the bottom of the form.
	const [cityFieldError, setCityFieldError] = React.useState(false)
	const countries = React.useMemo(() => listCountries(), [])
	const [error, setError] = React.useState<string | null>(null)
	const [saving, setSaving] = React.useState(false)
	const fileRef = React.useRef<HTMLInputElement>(null)
	const seededRef = React.useRef(false)

	// Prefill once from whatever the profile already holds — mobile may have filled half of it.
	React.useEffect(() => {
		if (!initialProfile || seededRef.current) return
		seededRef.current = true
		const p = initialProfile
		if (!isDefaultAvatar(p.image)) setImage(p.image || "")
		setFullName(p.fullName || "")
		const parts = dobParts(p.dob)
		setMonth(parts.month)
		setDay(parts.day)
		setYear(parts.year)
		if (p.gender && (GENDER_OPTIONS as readonly string[]).includes(p.gender)) setGender(p.gender)
		if (hasLocation(p.location)) {
			setLocation(p.location || {})
			setCityText(p.location?.city || "")
			// A stored name we don't recognise ("USA") leaves the picker unset; the saved location
			// still stands until they choose a country.
			setCountryCode(countryCodeForName(p.location?.country) || "")
		}
	}, [initialProfile])

	// Feb 30 must not survive a month change.
	React.useEffect(() => {
		if (day && day > daysIn(year, month)) setDay(undefined)
	}, [day, month, year])

	const years = React.useMemo(() => {
		const now = new Date().getFullYear()
		return Array.from({ length: 100 }, (_, i) => now - i)
	}, [])

	const handlePhoto = async (e: React.ChangeEvent<HTMLInputElement>) => {
		const file = e.target.files?.[0]
		e.target.value = ""
		if (!file) return
		if (!file.type.startsWith("image/")) {
			setError("Please choose an image file.")
			return
		}
		setError(null)
		// Positioned first, uploaded after: the circle crops to the centre, which is rarely where
		// the face is.
		setCropFile(file)
	}

	const uploadPhoto = async (file: File) => {
		setUploading(true)
		try {
			const { url } = await uploadFile(file, { folder: "photos" })
			setImage(url)
			return true
		} catch {
			setError("Photo upload failed. Please try again.")
			return false
		} finally {
			setUploading(false)
		}
	}

	const handleCropped = async (cropped: File, view: CropView) => {
		const original = cropFile
		setCropFile(null)
		const uploaded = await uploadPhoto(cropped)
		// Remembered only once it is the photo on screen — after a failed upload the circle still
		// shows the previous picture, and "Adjust position" must not open a different one.
		if (uploaded && original) setPhotoSource({ file: original, view })
	}

	// A file the browser can't draw (HEIC on desktop, say) can't be positioned. It is uploaded as
	// it is, which is what every photo did before the cropper existed.
	const handleUncroppable = async (file: File) => {
		setCropFile(null)
		setPhotoSource(null)
		await uploadPhoto(file)
	}

	const goNext = () => {
		if (!image) return setError("Please add a profile photo.")
		if (!fullName.trim()) return setError("Please enter your full name.")
		// The email's first part / "User" is the placeholder we stored at sign-up — saving it would
		// leave the profile reading as nameless and this form would come straight back.
		if (isPlaceholderName(fullName, "", session?.user?.email)) return setError(NAME_PLACEHOLDER_ERROR)
		if (!month || !day || !year) return setError("Please enter your date of birth.")
		if (new Date(Date.UTC(year, month - 1, day)) > new Date()) return setError("Date of birth can't be in the future.")
		setError(null)
		setStep(2)
	}

	const handleComplete = async () => {
		if (!gender) return setError("Please select how you identify.")
		// Mobile may have synced bare coordinates with no names — that still counts, untouched.
		const coordinatesOnly = !location.city && !location.country && hasLocation(location)
		if (!coordinatesOnly) {
			if (!location.country && !countryCode) return setError("Please select your country.")
			if (!location.city) {
				setCityFieldError(true)
				setError("Please pick your city from the suggestions.")
				document.getElementById("profile-city")?.focus()
				return
			}
		}
		if (cityResolving) return
		if (!month || !day || !year) return setStep(1)
		setError(null)
		setSaving(true)
		try {
			const res = await fetch("/api/profile", {
				method: "PUT",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					fullName: fullName.trim(),
					dob: toBackendDob(year, month, day),
					gender,
					image,
					location,
				}),
			})
			const json = await res.json().catch(() => null)
			if (!res.ok || !json?.status) {
				setError(json?.message || "We couldn't save your profile. Please try again.")
				setSaving(false)
				return
			}
			await update({ name: fullName.trim(), image }).catch(() => {})
			setSaving(false)
			onCompleted(json?.data?.profile)
		} catch {
			setError("Network error. Please try again.")
			setSaving(false)
		}
	}

	const logout = () => {
		try {
			sessionStorage.removeItem("api_token")
		} catch {}
		dispatch(destroySession({}))
		signOut({ callbackUrl: "/" })
	}

	const selectClass =
		"w-full appearance-none rounded-xl border border-[#343536] bg-[#090C10] px-3 py-3 text-sm text-white focus:outline-none focus:ring-2 focus:ring-app [&>option]:bg-[#1E1E1E]"

	return (
		<Modal
			isOpen={isOpen}
			onClose={() => {}}
			closeOnOverlayClick={false}
			closeOnEsc={false}
			// Google's suggestion list is appended to <body>, outside the modal. A focus trap pulls
			// focus back from it and the list closes before the click lands.
			trapFocus={false}
			isCentered
			size="md"
			scrollBehavior="inside"
		>
			{/* Fully opaque, not a translucent dim — this gate can't be dismissed or clicked past, so
			    there's no reason to let the page underneath (and its own background colour) show
			    through around the card, which on some pages showed as a mismatched sliver above and
			    below it. */}
			<ModalOverlay bg="#0A0B0F" />
			{/* Header / scrolling body / pinned footer: the buttons are always on screen, so nobody has
			    to scroll past gender, country and city to find Complete on a phone. */}
			<ModalContent
				mx={4}
				borderRadius="2xl"
				bg="#1E1E1E"
				color="white"
				border="1px solid #434343"
				display="flex"
				flexDirection="column"
				overflow="hidden"
				maxH="calc(100dvh - 32px)"
			>
				<div className="shrink-0 px-6 pt-6 pb-4">
					{intro && <p className="mb-3 rounded-lg bg-app/10 px-3 py-2 text-sm font-medium text-app">{intro}</p>}
					<h2 className="text-xl font-bold text-white">Complete your profile</h2>
					<p className="mt-2 text-xs text-gray-400">Step {step} of 2</p>
					<div className="mt-2 flex gap-2">
						<div className="h-1.5 flex-1 rounded-full bg-app" />
						<div className={`h-1.5 flex-1 rounded-full ${step === 2 ? "bg-app" : "bg-[#343536]"}`} />
					</div>
				</div>

				<div className="min-h-0 flex-1 overflow-y-auto px-6 pb-6">

					{cropFile && (
						<ProfilePhotoCropper
							file={cropFile}
							initialView={photoSource?.file === cropFile ? photoSource.view : undefined}
							onCancel={() => setCropFile(null)}
							onConfirm={handleCropped}
							onUnsupported={handleUncroppable}
						/>
					)}

					{/* Hidden, not unmounted, while a photo is being positioned — the file input and
					    everything already typed live in here. */}
					<div className={cropFile ? "hidden" : undefined}>
					{step === 1 && (
						<>
							<p className="text-sm text-gray-400">Add a photo, your name, and date of birth so others can recognize you.</p>

							<p className="mt-5 text-sm font-semibold text-white">Profile photo</p>
							<div className="mt-3 flex justify-center">
								<button
									type="button"
									onClick={() => fileRef.current?.click()}
									disabled={uploading}
									className="relative h-32 w-32 overflow-hidden rounded-full border-2 border-dashed border-[#434343] bg-[#090C10]"
								>
									{image ? (
										// eslint-disable-next-line @next/next/no-img-element
										<img src={image} alt="Profile" className="h-full w-full object-cover" />
									) : (
										<span className="text-sm font-medium text-app">Add photo</span>
									)}
									{uploading && (
										<span className="absolute inset-0 flex items-center justify-center bg-black/60">
											<Spinner />
										</span>
									)}
								</button>
								<input ref={fileRef} type="file" accept="image/*" className="hidden" onChange={handlePhoto} />
							</div>
							{image && !uploading && (
								<div className="mt-2 flex items-center justify-center gap-4">
									{photoSource && (
										<button type="button" onClick={() => setCropFile(photoSource.file)} className="text-xs font-medium text-app">
											Adjust position
										</button>
									)}
									<button type="button" onClick={() => fileRef.current?.click()} className="text-xs font-medium text-app">
										Change photo
									</button>
								</div>
							)}

							<label htmlFor="profile-full-name" className="mt-5 block text-sm font-semibold text-white">
								Full name
							</label>
							<input
								id="profile-full-name"
								type="text"
								value={fullName}
								maxLength={100}
								onChange={(e) => setFullName(e.target.value)}
								placeholder="Enter your full name"
								autoComplete="name"
								className={`mt-2 ${fieldClass}`}
							/>

							<p className="mt-5 text-sm font-semibold text-white">Date of birth</p>
							<div className="mt-2 grid grid-cols-3 gap-2">
								<select aria-label="Month" value={month ?? ""} onChange={(e) => setMonth(e.target.value ? +e.target.value : undefined)} className={selectClass}>
									<option value="">Month</option>
									{MONTHS.map((m, i) => (
										<option key={m} value={i + 1}>
											{m}
										</option>
									))}
								</select>
								<select aria-label="Day" value={day ?? ""} onChange={(e) => setDay(e.target.value ? +e.target.value : undefined)} className={selectClass}>
									<option value="">Day</option>
									{Array.from({ length: daysIn(year, month) }, (_, i) => i + 1).map((d) => (
										<option key={d} value={d}>
											{d}
										</option>
									))}
								</select>
								<select aria-label="Year" value={year ?? ""} onChange={(e) => setYear(e.target.value ? +e.target.value : undefined)} className={selectClass}>
									<option value="">Year</option>
									{years.map((y) => (
										<option key={y} value={y}>
											{y}
										</option>
									))}
								</select>
							</div>
						</>
					)}

					{step === 2 && (
						<>
							<h3 className="text-2xl font-bold text-white">How do you identify?</h3>
							<p className="mt-1 text-sm text-gray-400">Select your gender identity to help us personalize your experience.</p>
							<div className="mt-4 space-y-3" role="radiogroup">
								{GENDER_OPTIONS.map((option) => (
									<button
										key={option}
										type="button"
										role="radio"
										aria-checked={gender === option}
										onClick={() => {
											setGender(option)
											setError(null)
										}}
										className={`flex w-full items-center justify-between rounded-xl px-4 py-3 text-left text-base font-medium ${
											gender === option ? "border border-app bg-app/10 ring-1 ring-app" : "border border-[#343536] bg-[#090C10] hover:bg-white/5"
										}`}
									>
										{option}
										<span className={`h-5 w-5 rounded-full border-2 ${gender === option ? "border-app bg-app" : "border-gray-500"}`} />
									</button>
								))}
							</div>

							<label htmlFor="profile-country" className="mt-5 block text-sm font-semibold text-white">
								Country
							</label>
							<select
								id="profile-country"
								value={countryCode}
								onChange={(e) => {
									const code = e.target.value
									setCountryCode(code)
									// A city belongs to its country — a new country clears it.
									setCityText("")
									setLocation({ country: countries.find((c) => c.code === code)?.name })
									setError(null)
								}}
								className={`mt-2 ${selectClass} ${countryCode ? "" : "text-gray-500"}`}
							>
								<option value="" disabled>
									Select your country
								</option>
								{countries.map((c) => (
									<option key={c.code} value={c.code}>
										{c.name}
									</option>
								))}
							</select>

							<label htmlFor="profile-city" className="mt-4 block text-sm font-semibold text-white">
								City
							</label>
							<ProfileCityInput
								value={cityText}
								countryCode={countryCode || undefined}
								onSearchableChange={setCitySearchable}
								onResolvingChange={setCityResolving}
								onTextChange={(text) => {
									setCityText(text)
									setCityFieldError(false)
									// Normally only a picked suggestion counts as a place. With Places unavailable
									// there is nothing to pick, so the typed city is taken as written — it saves
									// without coordinates, which `sync_location` simply skips.
									setLocation((prev) => (citySearchable ? { country: prev.country } : { country: prev.country, city: text.trim() || undefined }))
								}}
								onPick={(loc) => {
									const countryName = countries.find((c) => c.code === countryCode)?.name
									setLocation({ ...loc, country: loc.country || countryName })
									setCityText(loc.city || "")
									setCityFieldError(false)
									setError(null)
								}}
							/>
							{cityFieldError && error && <p className="mt-2 text-sm text-red-400">{error}</p>}
							<p className="mt-2 flex items-start gap-2 text-sm text-gray-400">
								<span aria-hidden="true">📍</span>
								{!citySearchable
									? "City search is unavailable right now — type your city and continue."
									: !location.city && !location.country && hasLocation(location)
										? "Using the location from your Jetzy app. Pick a country and city to change it."
										: "Start typing your city, then pick it from the list that appears."}
							</p>
						</>
					)}

					{error && !cityFieldError && <p className="mt-4 text-sm text-red-400">{error}</p>}
					</div>
				</div>

				{/* Pinned footer. Hidden while a photo is being positioned — the cropper has its own buttons. */}
				{!cropFile && (
					<div className="shrink-0 border-t border-[#343536] px-6 pt-4 pb-[calc(16px+env(safe-area-inset-bottom,0px))]">
						{step === 1 ? (
							<button
								type="button"
								onClick={goNext}
								disabled={uploading}
								className="h-12 w-full rounded-xl bg-app text-base font-semibold text-black transition-colors hover:bg-app/80 disabled:opacity-60"
							>
								Next
							</button>
						) : (
							<div className="flex gap-3">
								<button
									type="button"
									onClick={() => {
										setError(null)
										setCityFieldError(false)
										setStep(1)
									}}
									disabled={saving}
									className="h-12 w-1/3 rounded-xl border border-[#434343] text-base font-medium text-white transition-colors hover:bg-white/5 disabled:opacity-60"
								>
									Back
								</button>
								<button
									type="button"
									onClick={handleComplete}
									disabled={saving || cityResolving}
									className="flex h-12 flex-1 items-center justify-center gap-2 rounded-xl bg-app text-base font-semibold text-black transition-colors hover:bg-app/80 disabled:opacity-60"
								>
									{saving ? (
										<>
											<Spinner /> Saving…
										</>
									) : cityResolving ? (
										"Getting your city…"
									) : (
										"Complete"
									)}
								</button>
							</div>
						)}

						{/* Which account this is — useful right after checkout signed someone in — and a
						    readable way out. Logout keeps the targeted-cleanup + data-analytics-ignore rule. */}
						<p className="mt-3 text-center text-[13px] text-gray-400">
							{session?.user?.email ? (
								<>
									Signed in as <span className="break-all text-gray-200">{session.user.email}</span> ·{" "}
								</>
							) : null}
							<button
								type="button"
								onClick={logout}
								data-analytics-ignore=""
								className="font-medium text-app underline-offset-2 hover:underline"
							>
								Log out
							</button>
						</p>
					</div>
				)}
			</ModalContent>
		</Modal>
	)
}
