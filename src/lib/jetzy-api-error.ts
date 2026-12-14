/**
 * What to tell a host when a Jetzy (mobile) backend call made with THEIR token fails — used by the
 * invite modal's "Search Jetzy Users" + "Invite" proxies. These used to fail silently ("No users
 * found", or "Invitation sent!" when nothing was sent), so an expired token looked like an empty
 * search.
 *
 * Our NextAuth session outlives the Jetzy API token stored inside it, so a 401 from the backend
 * almost always means "sign in again", not "you're not allowed".
 */

export const JETZY_SESSION_EXPIRED_MESSAGE =
	"Your Jetzy session has expired. Please sign out, sign in again and try once more."

/**
 * The session carries NO Jetzy token at all. Sign-in is allowed to finish without one (NextAuth
 * `authorize`): a password login whose password the backend doesn't accept, an old token-less
 * magic link, or a Google/Apple SSO the backend refused. The email-code sign-in always brings a
 * real token, so that is the way out.
 */
export const JETZY_NO_TOKEN_MESSAGE =
	"Your sign-in isn't connected to the Jetzy app. Please sign out and sign in again using the email code (not your password), then try once more."

/** Pulls a human message out of the backend's `{ status, message }` / `{ error }` shapes. */
function upstreamMessage(body: unknown): string {
	const b = body as any
	const raw = b?.message ?? b?.error?.message ?? b?.error ?? b?.data?.message
	const text = typeof raw === "string" ? raw.trim() : ""
	// Never echo an HTML error page or a stack trace back to the host.
	return text && text.length <= 200 && !/[<>]/.test(text) ? text : ""
}

/** True when the backend answered with a failure, including a 200 carrying `status: false`. */
export const isJetzyApiFailure = (httpStatus: number, body: unknown): boolean =>
	httpStatus < 200 || httpStatus >= 300 || (body as any)?.status === false

export function jetzyApiErrorMessage(httpStatus: number, body: unknown, fallback: string): string {
	if (httpStatus === 401) return JETZY_SESSION_EXPIRED_MESSAGE
	const message = upstreamMessage(body)
	if (httpStatus === 403) return message || "Jetzy didn't allow this for your account on this event."
	return message || fallback
}

/** Reads a response body as JSON without throwing on an empty or non-JSON reply. */
export async function readJsonSafely(res: Response): Promise<unknown> {
	try {
		const text = await res.text()
		return text ? JSON.parse(text) : null
	} catch {
		return null
	}
}
