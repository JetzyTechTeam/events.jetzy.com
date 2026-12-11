import React, { useCallback, useEffect, useRef, useState } from "react"
import EventAnnouncementBanner from "@/components/events/EventAnnouncementBanner"
import { ANNOUNCEMENT_SLIDE_MS, type PublicAnnouncement } from "@/lib/event-announcements"

/**
 * Every live admin announcement for an event page, as slides (2026-12-11). One banner at a time so
 * several promotions never push the event itself down the page.
 *
 *  - Order comes from the server (`liveAnnouncementsForEvent`): soonest promoted event first, ≤ 5.
 *  - Native CSS scroll-snap — a swipe on a phone is the browser's own, no carousel library.
 *  - Desktop: ‹ › and dots INSIDE the banner, bottom-right. The event page already has ‹ › at the
 *    screen edges; side arrows here would read as the same control.
 *  - Phone: dots under the banner; swipe to move.
 *  - Auto-advance every `ANNOUNCEMENT_SLIDE_MS`. Paused while hovered or the tab is hidden; STOPS for
 *    good on the visitor's first touch, wheel, key or control click; never runs under
 *    prefers-reduced-motion.
 *  - No close button (2026-12-11): a live promotion stays visible; the admin turns it off.
 *  - Every slide is the height of the tallest (flex stretch), so the page doesn't jump.
 *  - One slide = no controls, no auto-advance — exactly the single banner.
 */
export default function EventAnnouncementSlider({ announcements }: { announcements: PublicAnnouncement[] }) {
	const [index, setIndex] = useState(0)
	const [hovered, setHovered] = useState(false)
	const [stopped, setStopped] = useState(false)
	const [reducedMotion, setReducedMotion] = useState(false)
	const trackRef = useRef<HTMLDivElement>(null)

	useEffect(() => {
		try {
			setReducedMotion(window.matchMedia("(prefers-reduced-motion: reduce)").matches)
		} catch {
			// Old browser — keep motion.
		}
	}, [])

	const visible = announcements
	const count = visible.length
	const multi = count > 1

	const goTo = useCallback(
		(i: number, smooth = true) => {
			const track = trackRef.current
			if (!track || count === 0) return
			const target = ((i % count) + count) % count
			track.scrollTo({ left: target * track.clientWidth, behavior: smooth && !reducedMotion ? "smooth" : "auto" })
			setIndex(target)
		},
		[count, reducedMotion],
	)

	// The visitor's own scrolling (swipe, trackpad) moves the index too.
	const onScroll = () => {
		const track = trackRef.current
		if (!track || !track.clientWidth) return
		const i = Math.round(track.scrollLeft / track.clientWidth)
		if (i !== index && i >= 0 && i < count) setIndex(i)
	}

	// Keep the current slide in view when the list or the width changes.
	useEffect(() => {
		if (index > count - 1) setIndex(Math.max(0, count - 1))
	}, [count, index])
	useEffect(() => {
		const onResize = () => goTo(index, false)
		window.addEventListener("resize", onResize)
		return () => window.removeEventListener("resize", onResize)
	}, [goTo, index])

	// Auto-advance.
	useEffect(() => {
		if (!multi || stopped || hovered || reducedMotion) return
		const t = window.setTimeout(() => {
			if (document.visibilityState === "visible") goTo(index + 1)
		}, ANNOUNCEMENT_SLIDE_MS)
		return () => window.clearTimeout(t)
	}, [multi, stopped, hovered, reducedMotion, index, goTo])

	const stop = () => setStopped(true)

	if (count === 0) return null
	if (!multi) return <EventAnnouncementBanner announcement={visible[0]} />

	const dots = (size: "sm" | "md") =>
		visible.map((a, i) => (
			<button
				key={a._id}
				type="button"
				aria-label={`Show announcement ${i + 1} of ${count}`}
				aria-current={i === index ? "true" : undefined}
				data-analytics-ignore=""
				onClick={() => {
					stop()
					goTo(i)
				}}
				className={`rounded-full transition-all ${size === "md" ? "h-2" : "h-1.5"} ${
					i === index ? `${size === "md" ? "w-5" : "w-4"} bg-[#F79432]` : `${size === "md" ? "w-2" : "w-1.5"} bg-white/40 hover:bg-white/70`
				}`}
			/>
		))

	const arrow = (dir: -1 | 1) => (
		<button
			type="button"
			aria-label={dir < 0 ? "Previous announcement" : "Next announcement"}
			data-analytics-ignore=""
			onClick={() => {
				stop()
				goTo(index + dir)
			}}
			className="flex h-8 w-8 items-center justify-center rounded-full bg-black/40 text-lg leading-none text-white hover:bg-black/60"
		>
			{dir < 0 ? "‹" : "›"}
		</button>
	)

	return (
		<div
			role="region"
			aria-roledescription="carousel"
			aria-label="Announcements"
			className="relative"
			onMouseEnter={() => setHovered(true)}
			onMouseLeave={() => setHovered(false)}
		>
			<div
				ref={trackRef}
				onScroll={onScroll}
				onPointerDown={stop}
				onTouchStart={stop}
				onWheel={(e) => {
					if (Math.abs(e.deltaX) > Math.abs(e.deltaY)) stop()
				}}
				onKeyDown={(e) => {
					if (e.key === "ArrowRight" || e.key === "ArrowLeft") {
						e.preventDefault()
						stop()
						goTo(index + (e.key === "ArrowRight" ? 1 : -1))
					}
				}}
				tabIndex={0}
				aria-live={stopped ? "polite" : "off"}
				className="flex snap-x snap-mandatory overflow-x-auto rounded-2xl outline-none [scrollbar-width:none] focus-visible:ring-2 focus-visible:ring-[#F79432] [&::-webkit-scrollbar]:hidden"
			>
				{visible.map((a, i) => (
					<div
						key={a._id}
						role="group"
						aria-roledescription="slide"
						aria-label={`${i + 1} of ${count}`}
						className="w-full shrink-0 snap-start snap-always"
					>
						<EventAnnouncementBanner announcement={a} fill />
					</div>
				))}
			</div>

			{/* Desktop: inside the banner, bottom-right. */}
			<div className="pointer-events-none absolute bottom-4 right-4 hidden items-center gap-2 sm:flex sm:bottom-5 sm:right-5">
				<div className="pointer-events-auto flex items-center gap-2 rounded-full bg-black/30 px-1.5 py-1 backdrop-blur-sm">
					{arrow(-1)}
					<div className="flex items-center gap-1.5 px-1">{dots("sm")}</div>
					{arrow(1)}
				</div>
			</div>

			{/* Phone: dots under the banner; swiping moves it. */}
			<div className="mt-2.5 flex items-center justify-center gap-2 sm:hidden">{dots("md")}</div>
		</div>
	)
}
