import React from "react"
import { type PublicAnnouncement } from "@/lib/event-announcements"
import { DateTimeSVG, LocationSVG } from "@/assets/icons"

/**
 * An admin announcement at the top of an event page — e.g. "Join our holiday party" on every past
 * event. Set up on /console/admin/announcements; the event page's getServerSideProps hands the live
 * ones over, already resolved (`liveAnnouncementsForEvent`), and `EventAnnouncementSlider` shows them.
 *
 * NOT closable (2026-12-11): the promotion stays visible to every visitor while it is live. The admin
 * turns it off on the admin page.
 *
 * Compact on a phone (shorter image, tighter type and padding) so the event's own media still shows
 * on the first screen under it.
 */
export default function EventAnnouncementBanner({
	announcement,
	preview = false,
	fill = false,
}: {
	announcement: PublicAnnouncement
	/** The admin page's preview — the button doesn't navigate. */
	preview?: boolean
	/** Stretch to the parent's height — every slide matches the tallest. */
	fill?: boolean
}) {
	const external = /^https?:\/\//i.test(announcement.linkUrl)

	return (
		<div
			className={`relative overflow-hidden rounded-2xl border border-[#F79432] bg-gradient-to-r from-[#2A1A0C] to-[#1E1E1E] text-white shadow-lg ${fill ? "h-full" : ""}`}
			data-track="event-announcement"
			data-announcement-id={announcement._id}
		>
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
								className="max-h-32 w-full object-contain sm:h-full sm:max-h-none"
							/>
						) : (
							// eslint-disable-next-line @next/next/no-img-element
							<img src={announcement.imageUrl} alt="" className="max-h-32 w-full object-contain sm:h-full sm:max-h-none" />
						)}
					</div>
				) : null}
				<div className="flex flex-1 flex-col justify-center gap-1.5 p-3 sm:gap-2 sm:p-5">
					{announcement.benefits && announcement.benefits.length > 0 ? (
						// The promoted event's benefit chips, styled as on its own page.
						<div className="flex flex-wrap gap-1.5">
							{announcement.benefits.map((benefit, index) => (
								<span
									key={index}
									className="max-w-full rounded-full bg-[#F79432] px-2 py-0.5 text-[11px] font-bold text-black [overflow-wrap:anywhere] sm:px-2.5 sm:py-1 sm:text-xs"
								>
									{benefit}
								</span>
							))}
						</div>
					) : null}
					{/* Two lines, like the event name on every event card (`noOfLines={2}`); the full title
					    is on hover, and the button opens the event itself. */}
					<p className="line-clamp-2 text-base font-bold leading-snug [overflow-wrap:anywhere] sm:text-xl" title={announcement.title}>
						{announcement.title}
					</p>
					{announcement.when || announcement.where ? (
						// The promoted event's date and place, read live from it (`announcementEventBits`).
						<div className="flex flex-col gap-1 text-xs text-gray-300 sm:text-sm">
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
						<p className="line-clamp-2 whitespace-pre-line text-xs text-gray-300 [overflow-wrap:anywhere] sm:line-clamp-3 sm:text-sm">
							{announcement.message}
						</p>
					) : null}
					{announcement.linkUrl ? (
						<div className="pt-0.5 sm:pt-1">
							<a
								href={announcement.linkUrl}
								{...(external ? { target: "_blank", rel: "noopener noreferrer" } : {})}
								onClick={preview ? (e) => e.preventDefault() : undefined}
								data-track="event-announcement-cta"
								className="inline-block rounded-lg bg-[#F79432] px-4 py-1.5 text-sm font-semibold text-black hover:bg-[#E68422] sm:px-5 sm:py-2"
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
