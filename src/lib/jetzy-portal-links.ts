/**
 * Links to the other Jetzy web portals that sign the visitor in on arrival (2026-12-12).
 *
 * The magic link carries the visitor's Jetzy API access token (the session's `accessToken`, issued
 * by `NEXT_PUBLIC_EXTERNAL_API_BASE_URL`), so:
 *  - The portal matches the API that issued the token: prod-api → production portals, anything
 *    else (test.jetzy.com) → their staging deployments. A token only works on its own backend.
 *  - Build the link ONLY when the visitor taps it (never in an `href`, email, push or anything
 *    saved), so it never lands in history, analytics or logs.
 *  - No token (signed out, or the backend-outage sign-in that has none) → the plain portal URL;
 *    the visitor signs in there.
 *
 * Override with `NEXT_PUBLIC_JETZY_HOTEL_URL` / `NEXT_PUBLIC_JETZY_SOCIAL_URL` if a deployment ever
 * needs a different pairing. Pure (client-safe).
 */

const IS_PROD_API = /prod-api\.jetzy\.com/i.test(process.env.NEXT_PUBLIC_EXTERNAL_API_BASE_URL || "")

const trimSlash = (u: string) => u.replace(/\/+$/, "")

export const HOTEL_PORTAL_URL = trimSlash(
	process.env.NEXT_PUBLIC_JETZY_HOTEL_URL || (IS_PROD_API ? "https://hotel.jetzy.com" : "https://jetzy-webapp-staging.vercel.app"),
)
export const SOCIAL_PORTAL_URL = trimSlash(
	process.env.NEXT_PUBLIC_JETZY_SOCIAL_URL || (IS_PROD_API ? "https://social.jetzy.com" : "https://jetzy-social-staging.vercel.app"),
)

/**
 * Hotel portal: `/sso#token=…&next=…`. The token goes after `#` (never sent to a server). `next` is
 * a path starting with "/"; the hotel list by default.
 */
export function hotelPortalLink(token?: string | null, next = "/dashboard/hotels"): string {
	if (!token) return HOTEL_PORTAL_URL
	const path = next.startsWith("/") ? next : "/dashboard/hotels"
	return `${HOTEL_PORTAL_URL}/sso#token=${encodeURIComponent(token)}&next=${encodeURIComponent(path)}`
}

/** Jetzy Social: `/login?magicToken=…`; signed out → the site itself. */
export function socialPortalLink(token?: string | null): string {
	if (!token) return SOCIAL_PORTAL_URL
	return `${SOCIAL_PORTAL_URL}/login?magicToken=${encodeURIComponent(token)}`
}

/** Opens a portal in a new tab, with no opener and no referrer (the URL may carry a token). */
export function openPortal(url: string) {
	window.open(url, "_blank", "noopener,noreferrer")
}
