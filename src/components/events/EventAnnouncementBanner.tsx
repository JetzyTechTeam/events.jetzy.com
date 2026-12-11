import React, { useEffect, useState } from "react"
import { announcementDismissKey, type PublicAnnouncement } from "@/lib/event-announcements"
import { DateTimeSVG, LocationSVG } from "@/assets/icons"

/**
 * An admin announcement at the top of an event page — e.g. "Join our holiday party" on every past
 * event. Set up on /console/admin/announcements; the event page's getServerSideProps hands over at
 * most one, already resolved (`liveAnnouncementForEvent`).
 *
 * A visitor can close it; that is remembered per announcement in localStorage, so a NEW
 * announcement still shows. `preview` (the admin page) never reads or writes that memory.
 */
export default function EventAnnouncementBanner({
	announcement,
	preview = false,
	onClose,
	fill = false,
}: {
	announcement: PublicAnnouncement
	preview?: boolean
	/** Set by the slider (`EventAnnouncementSlider`), which owns the closed-banner memory then. */
	onClose?: () => void
	/** Stretch to the parent's height — every slide matches the tallest. */
	fill?: boolean
}) {
	const controlled = !!onClose
	// Starts hidden on the real page until localStorage has been read, so a closed banner doesn't
	// flash on every load.
	const [dismissed, setDismissed] = useState(!preview && !controlled)

	useEffect(() => {
		if (preview || controlled) return
		try {
			setDismissed(localStorage.getItem(announcementDismissKey(announcement._id)) === "1")
		} catch {
			setDismissed(false)
		}
	}, [announcement._id, preview, controlled])

	if (dismissed && !controlled) return null

	const close = () => {
		if (onClose) return onClose()
		setDismissed(true)
		if (preview) return
		try {
			localStorage.setItem(announcementDismissKey(announcement._id), "1")
		} catch {
			// Private mode — it simply comes back next visit.
		}
	}

	const external = /^https?:\/\//i.test(announcement.linkUrl)

	return (
		<div
			className={`relative overflow-hidden rounded-2xl border border-[#F79432] bg-gradient-to-r from-[#2A1A0C] to-[#1E1E1E] text-white shadow-lg ${fill ? "h-full" : ""}`}
			{...(controlled ? {} : { role: "region", "aria-label": "Announcement" })}
			data-track="event-announcement"
			data-announcement-id={announcement._id}
		>
			<button
				type="button"
				onClick={close}
				aria-label="Close announcement"
				data-analytics-ignore=""
				className="absolute right-2 top-2 z-10 flex h-8 w-8 items-center justify-center rounded-full bg-black/40 text-lg leading-none text-white hover:bg-black/60"
			>
				×
			</button>
			<div className={`flex flex-col sm:flex-row ${fill ? "h-full" : ""}`}>
				{announcement.imageUrl ? (
					<div className="flex shrink-0 items-center justify-center bg-black sm:w-56">
						{announcement.imageIsVideo ? (
							// The event's lead media is a video: its first frame, like the event cards.
							// Never autoplays — this sits on someone else's event page.
							<video
								src={`${announcement.imageUrl}#t=0.1`}
								muted
								playsInline
								preload="metadata"
								className="max-h-56 w-full object-contain sm:h-full sm:max-h-none"
							/>
						) : (
							// eslint-disable-next-line @next/next/no-img-element
							<img src={announcement.imageUrl} alt="" className="max-h-56 w-full object-contain sm:h-full sm:max-h-none" />
						)}
					</div>
				) : null}
				<div className="flex flex-1 flex-col justify-center gap-2 p-4 pr-10 sm:p-5 sm:pr-12">
					{announcement.benefits && announcement.benefits.length > 0 ? (
						// The promoted event's benefit chips, styled as on its own page.
						<div className="flex flex-wrap gap-1.5">
							{announcement.benefits.map((benefit, index) => (
								<span key={index} className="max-w-full rounded-full bg-[#F79432] px-2.5 py-1 text-xs font-bold text-black [overflow-wrap:anywhere]">
									{benefit}
								</span>
							))}
						</div>
					) : null}
					{/* Two lines, like the event name on every event card (`noOfLines={2}`); the full title
					    is on hover, and the button opens the event itself. */}
					<p className="line-clamp-2 text-lg font-bold leading-snug [overflow-wrap:anywhere] sm:text-xl" title={announcement.title}>
						{announcement.title}
					</p>
					{announcement.when || announcement.where ? (
						// The promoted event's date and place, read live from it (`announcementEventBits`).
						<div className="flex flex-col gap-1 text-sm text-gray-300">
							{announcement.when ? (
								<div className="flex items-center gap-2">
									<span className="shrink-0">
										<DateTimeSVG />
									</span>
									<span>{announcement.when}</span>
								</div>
							) : null}
							{announcement.where ? (
								<div className="flex items-center gap-2">
									<span className="shrink-0">
										<LocationSVG />
									</span>
									<span className="line-clamp-2 [overflow-wrap:anywhere]">{announcement.where}</span>
								</div>
							) : null}
						</div>
					) : null}
					{/* Clamped too — a long message turned the banner into a wall of text above the event. */}
					{announcement.message ? (
						<p className="line-clamp-3 whitespace-pre-line text-sm text-gray-300 [overflow-wrap:anywhere]">{announcement.message}</p>
					) : null}
					{announcement.linkUrl ? (
						<div className="pt-1">
							<a
								href={announcement.linkUrl}
								{...(external ? { target: "_blank", rel: "noopener noreferrer" } : {})}
								onClick={preview ? (e) => e.preventDefault() : undefined}
								data-track="event-announcement-cta"
								className="inline-block rounded-lg bg-[#F79432] px-5 py-2 text-sm font-semibold text-black hover:bg-[#E68422]"
							>
								{announcement.ctaLabel}
							</a>
						</div>
					) : null}
				</div>
			</div>
		</div>
	)
}
