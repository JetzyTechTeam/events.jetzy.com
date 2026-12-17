/**
 * Location + interest filters for "Search Jetzy Users" (Manage → Invite Guests).
 *
 * The search is the Jetzy backend's GET /v2/events/{eventId}/users, proxied by
 * `api/events/[eventId]/search-users.ts`. Its filters (backend commit 31bc8053, 2026-12-15) take
 * the same parameters as GET /v1/people:
 *   location=lat,lng    distance=<miles> (default 50, capped at 500)    interests=<ids, comma-separated>
 * A location filter leaves out everyone with no saved location; `distance` in each returned user
 * is then METERS from that point. Interests match anyone who picked ANY of the ids, category or
 * sub-category.
 *
 * Pure — imported by the modal and by the API route.
 */

export const INVITE_DISTANCE_OPTIONS = [10, 25, 50, 100, 250, 500] as const
export const INVITE_DEFAULT_DISTANCE = 50
export const INVITE_MAX_DISTANCE = 500
/** "Select All" on a category ticks each sub-interest (~20–30), so allow several; keeps the URL bounded. */
export const INVITE_MAX_INTERESTS = 200

export type InviteFilterLocation = { label: string; lat: number; lng: number }

export type InviteUserFilters = {
	location: InviteFilterLocation | null
	/** Miles; only sent with a location. */
	distance: number
	/** Interest category and/or sub-category ids. */
	interests: string[]
}

export const EMPTY_INVITE_FILTERS: InviteUserFilters = { location: null, distance: INVITE_DEFAULT_DISTANCE, interests: [] }

export const hasInviteFilters = (f: InviteUserFilters): boolean => !!f.location || f.interests.length > 0

const OBJECT_ID = /^[a-f0-9]{24}$/i

const validLatLng = (lat: number, lng: number) => Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180

/** The query params the filters add to a search. Empty filters add nothing. */
export function inviteFilterParams(f: InviteUserFilters): Record<string, string> {
	const out: Record<string, string> = {}
	if (f.location && validLatLng(f.location.lat, f.location.lng)) {
		out.location = `${f.location.lat},${f.location.lng}`
		out.distance = String(Math.min(INVITE_MAX_DISTANCE, Math.max(1, Math.round(f.distance || INVITE_DEFAULT_DISTANCE))))
	}
	const ids = f.interests.filter((id) => OBJECT_ID.test(id)).slice(0, INVITE_MAX_INTERESTS)
	if (ids.length) out.interests = ids.join(",")
	return out
}

const first = (v: unknown): string => (Array.isArray(v) ? String(v[0] ?? "") : typeof v === "string" ? v : "").trim()

/**
 * Server side: the filter params from an incoming request, checked before they are forwarded.
 * A malformed value is an error for the host to see, never silently dropped — dropping it would
 * widen the search to everyone while the modal still shows the filter as applied.
 */
export function readInviteFilterQuery(query: Record<string, unknown>): { params: Record<string, string> } | { error: string } {
	const params: Record<string, string> = {}

	const location = first(query.location)
	if (location) {
		const parts = location.split(",").map((p) => Number(p.trim()))
		if (parts.length !== 2 || !validLatLng(parts[0], parts[1])) return { error: "That location couldn't be read. Pick it again." }
		params.location = `${parts[0]},${parts[1]}`
		const distance = first(query.distance)
		if (distance) {
			const miles = Number(distance)
			if (!Number.isFinite(miles) || miles <= 0) return { error: "Pick a distance." }
			params.distance = String(Math.min(INVITE_MAX_DISTANCE, Math.round(miles)))
		}
	}

	const interests = first(query.interests)
	if (interests) {
		const ids = interests.split(",").map((s) => s.trim()).filter(Boolean)
		if (ids.length > INVITE_MAX_INTERESTS) return { error: `Pick up to ${INVITE_MAX_INTERESTS} interests.` }
		if (ids.some((id) => !OBJECT_ID.test(id))) return { error: "One of the interests couldn't be read. Pick them again." }
		if (ids.length) params.interests = ids.join(",")
	}

	return { params }
}

/** "3.2 mi" / "48 mi" from the backend's meters; null when unknown. */
export function inviteDistanceLabel(meters: unknown): string | null {
	const m = typeof meters === "number" ? meters : meters != null ? Number(meters) : NaN
	if (!Number.isFinite(m) || m < 0) return null
	const miles = m / 1609.344
	// Many app users sit exactly on a city's centre point (the app saves the city, not a street),
	// which would read "0 mi".
	if (miles < 0.1) return "< 0.1 mi"
	return `${miles < 10 ? Math.round(miles * 10) / 10 : Math.round(miles)} mi`
}
