import { sendResponse } from "@Jetzy/lib/helpers"
import { ResCode } from "@Jetzy/lib/responseCodes"
import type { NextApiRequest, NextApiResponse } from "next"
import { ensureDbConnected } from "@/configs/database"
import { issueAlbumCode } from "@/lib/album-verification"
import { sendPremiumVerificationCode } from "@/lib/send-grid"
import { clientKey, isRateLimited } from "@/lib/rate-limit"
import { sendBackendLoginCode } from "@/lib/backend-login-code"
import zod from "zod"

const schema = zod.object({ email: zod.string().email() })

// `/login-code/send` has no CAPTCHA, so this is the only thing between the form and a free mail
// cannon. Same allowance as the ticket and Premium code doors.
const RATE_LIMIT_MAX = 10
const RATE_LIMIT_WINDOW_MS = 60_000

/**
 * Step one of the portal's one sign-in form (`EmailCodeSignIn`, CEO 2026-12-02): email a 6-digit
 * code. New and existing addresses are treated identically — the response never says which.
 *
 * Nothing is created here. The account (when the address is new) is created by `verify-login-otp`.
 * Our own code store is the OUTAGE fallback only, never used on a 429 — same shape as
 * `api/checkout/send-code.ts`.
 */
export default async function handler(req: NextApiRequest, res: NextApiResponse) {
	if (req.method !== "POST") {
		return sendResponse(res, null, "Method not allowed", false, ResCode.METHOD_NOT_ALLOWED)
	}

	try {
		const validation = schema.safeParse({ email: String(req.body?.email || "").trim() })
		if (!validation.success) {
			return sendResponse(res, null, "Please enter a valid email address.", false, ResCode.BAD_REQUEST)
		}

		if (isRateLimited(`auth-code:${clientKey(req)}`, RATE_LIMIT_MAX, RATE_LIMIT_WINDOW_MS)) {
			return sendResponse(res, null, "Too many requests. Please wait a moment and try again.", false, ResCode.TOO_MANY_REQUESTS)
		}

		const email = validation.data.email.toLowerCase()

		const sent = await sendBackendLoginCode(email, "login")
		if (sent.ok) {
			return sendResponse(res, { sent: true, via: "jetzy" }, "We've emailed you a code.", true, ResCode.OK)
		}
		if ("rateLimited" in sent) {
			return sendResponse(res, null, "A code was just sent. Please wait a moment before asking for another.", false, ResCode.TOO_MANY_REQUESTS)
		}
		if (!("unavailable" in sent)) {
			return sendResponse(res, null, sent.message || "We couldn't send that code. Please check the address and try again.", false, ResCode.BAD_REQUEST)
		}
		console.warn(`[auth/send-login-otp] backend login code unavailable (${sent.status ?? "network"}), using our own code`)

		await ensureDbConnected()
		const issued = await issueAlbumCode(null, email, "login")
		if (!issued) {
			return sendResponse(res, null, "A code was just sent. Please wait a moment before asking for another.", false, ResCode.TOO_MANY_REQUESTS)
		}

		// A plain "here is your code" email — it says nothing about Premium.
		await sendPremiumVerificationCode({ email, code: issued.code })

		return sendResponse(res, { sent: true, via: "portal" }, "We've emailed you a code.", true, ResCode.OK)
	} catch (error: any) {
		console.error("[auth/send-login-otp] Error:", error?.message || error)
		return sendResponse(res, null, "We couldn't send that code. Please try again.", false, ResCode.INTERNAL_SERVER_ERROR)
	}
}
