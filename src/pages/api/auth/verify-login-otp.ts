import { sendResponse } from "@Jetzy/lib/helpers"
import { ResCode } from "@Jetzy/lib/responseCodes"
import { Users } from "@Jetzy/models/userModal"
import type { NextApiRequest, NextApiResponse } from "next"
import zod from "zod"
import { ensureDbConnected } from "@/configs/database"
import { EventUsers } from "@/models/eventUsersModal"
import { consumeAlbumCode, consumeFailureMessage } from "@/lib/album-verification"
import { verifyBackendLoginCode, verifyFailureMessage } from "@/lib/backend-login-code"
import { checkE164, PHONE_ERROR, TERMS_ERROR } from "@/lib/email-code-auth"
import { generateMagicToken } from "@/lib/magicLink"
import { escapeRegex, QR_SIGNUP_SOURCE } from "@/lib/qrSignups"
import { clientKey, isRateLimited } from "@/lib/rate-limit"
import { sendWelcomeEmail } from "@/lib/send-grid"

const schema = zod.object({
	email: zod.string().email(),
	code: zod.string().regex(/^\d{4,10}$/),
	/** Optional since 2026-12-04 (CEO). When sent it must be a valid E.164 number. */
	phone: zod.string().max(40).optional(),
	/**
	 * The form's Terms box. Required, except on `/jetzyqrsignup`, which shows no box (2026-12-03) —
	 * checked below once we know whether `qr` was sent. Recorded on the account like ticket checkout.
	 */
	acceptedTerms: zod.literal(true).optional(),
	/** Which code `send-login-otp` sent: "jetzy" = the backend's; "portal" = ours (outage fallback). */
	via: zod.enum(["jetzy", "portal"]).optional(),
	/**
	 * Present only on `/jetzyqrsignup`. Every QR report counts LOCAL `EventUsers` rows tagged
	 * `signupSource: "jetzyqrsignup"`, and the backend writes none — so a new QR account gets one here.
	 */
	qr: zod
		.object({
			signupSessionId: zod.string().max(200).optional(),
			// Optional since the QR page dropped its location field (2026-12-03).
			location: zod.string().max(4000).optional(),
			latitude: zod.number().finite().optional(),
			longitude: zod.number().finite().optional(),
			placeId: zod.string().max(300).optional(),
		})
		.optional(),
})

const RATE_LIMIT_MAX = 20
const RATE_LIMIT_WINDOW_MS = 60_000

const emailFilter = (email: string) => ({ email: { $regex: `^${escapeRegex(email)}$`, $options: "i" } })

/**
 * The address exactly as an account stores it. NextAuth's `authorize` looks accounts up by EXACT
 * email, and neither collection lowercases it — so a `Anna@x.com` account signed in as `anna@x.com`
 * would miss and get a duplicate stub. The backend's own user (by id) wins, then either collection.
 */
const storedEmail = async (email: string, backendUserId?: string): Promise<string | null> => {
	if (backendUserId) {
		const byId = (await Users.findById(backendUserId).select("email").lean().catch(() => null)) as { email?: string } | null
		if (byId?.email) return byId.email
	}
	const found =
		((await Users.findOne(emailFilter(email)).select("email").lean()) as { email?: string } | null) ||
		((await EventUsers.findOne(emailFilter(email)).select("email").lean()) as { email?: string } | null)
	return found?.email || null
}

/**
 * The Terms box consent, written where ticket checkout writes it (`createOrUpdateUser`): the latest
 * acceptance on the account. The backend's own user by id when known, else any account with this
 * email. Best-effort — consent was given in the form either way; a failed write must not block sign-in.
 */
const recordTermsConsent = async (email: string, backendUserId?: string) => {
	const set = { acceptedTerms: true, acceptedTermsAt: new Date() }
	try {
		if (backendUserId) await Users.updateOne({ _id: backendUserId }, { $set: set })
		else await Users.updateOne(emailFilter(email), { $set: set })
		await EventUsers.updateOne(emailFilter(email), { $set: set })
	} catch (err: any) {
		console.error("[auth/verify-login-otp] terms consent write failed:", err?.message || err)
	}
}

/**
 * The QR report's record of a new account. Never written over an existing row: someone who already
 * had a portal account is not a QR signup, and the report has always meant "new accounts".
 * Best-effort — a reporting row must never stand between a person and their session.
 */
const recordQrSignup = async (email: string, qr: NonNullable<zod.infer<typeof schema>["qr"]>, acceptedTerms: boolean) => {
	try {
		if (await EventUsers.exists(emailFilter(email))) return
		await EventUsers.create({
			firstName: email.split("@")[0]?.trim() || "Traveler",
			lastName: "",
			email,
			role: "user",
			isVerified: true,
			...(acceptedTerms && { acceptedTerms: true, acceptedTermsAt: new Date() }),
			...(qr.location?.trim() && { location: qr.location.trim() }),
			...(qr.latitude !== undefined && { latitude: qr.latitude }),
			...(qr.longitude !== undefined && { longitude: qr.longitude }),
			...(qr.placeId && { placeId: qr.placeId }),
			signupSource: QR_SIGNUP_SOURCE,
			...(qr.signupSessionId && { signupSessionId: qr.signupSessionId }),
		})
	} catch (err: any) {
		console.error("[auth/verify-login-otp] QR signup record failed:", err?.message || err)
	}
}

/**
 * Step two of the portal's one sign-in form: spend the code, hand back a magic token the browser
 * signs in with (`signIn("credentials", { magicToken })`).
 *
 * The backend's verify logs an existing address in and CREATES the account for a new one, saving the
 * phone only when the account has none. The real `accessToken` rides inside the signed magic token,
 * so NextAuth puts it straight into the session and never touches the fixed-password path.
 */
export default async function handler(req: NextApiRequest, res: NextApiResponse) {
	if (req.method !== "POST") {
		return sendResponse(res, null, "Method not allowed", false, ResCode.METHOD_NOT_ALLOWED)
	}

	try {
		const validation = schema.safeParse({
			...req.body,
			email: String(req.body?.email || "").trim(),
			code: String(req.body?.code || "").trim(),
			phone: String(req.body?.phone || ""),
		})
		if (!validation.success) {
			const field = validation.error.issues[0]?.path?.[0]
			const message =
				field === "acceptedTerms" ? TERMS_ERROR
				: field === "code" ? "Enter the 6-digit code from your email."
				: field === "email" ? "Please enter a valid email address."
				: "Something is missing. Please check the form and try again."
			return sendResponse(res, null, message, false, ResCode.BAD_REQUEST)
		}
		if (!validation.data.acceptedTerms && !validation.data.qr) {
			return sendResponse(res, null, TERMS_ERROR, false, ResCode.BAD_REQUEST)
		}
		// Phone is optional (CEO, 2026-12-04). When given, the form sends E.164 (`+12125550100`) built
		// from its country picker; anything else is refused rather than dropped.
		const rawPhone = (validation.data.phone || "").trim()
		const phoneCheck = rawPhone ? checkE164(rawPhone) : null
		if (phoneCheck && !phoneCheck.ok) {
			return sendResponse(res, null, PHONE_ERROR, false, ResCode.BAD_REQUEST)
		}

		if (isRateLimited(`auth-verify:${clientKey(req)}`, RATE_LIMIT_MAX, RATE_LIMIT_WINDOW_MS)) {
			return sendResponse(res, null, "Too many attempts. Please slow down.", false, ResCode.TOO_MANY_REQUESTS)
		}

		await ensureDbConnected()

		const email = validation.data.email.toLowerCase()
		const phone = phoneCheck?.ok ? phoneCheck.e164 : undefined
		const { qr } = validation.data

		// Someone who already had a portal-only account (`eventusers`, e.g. an old /signup or a ticket
		// buyer) is not a new PERSON even when the backend creates its own account for them now: no
		// welcome email, no QR-report row, and the page greets them as returning.
		const hadPortalAccount = !!(await EventUsers.exists(emailFilter(email)))

		let magicToken: string
		let isNewUser: boolean
		let firstName: string | undefined
		let backendUserId: string | undefined

		if (validation.data.via === "portal") {
			// Outage fallback: our own code. No accessToken, so NextAuth creates/authorizes the backend
			// account itself on sign-in — and the phone is not saved this time (accepted).
			const result = await consumeAlbumCode(null, email, validation.data.code, "login")
			if (!result.ok) {
				return sendResponse(res, { verified: false, reason: result.reason }, consumeFailureMessage(result.reason), false, ResCode.BAD_REQUEST)
			}
			const existing = await storedEmail(email)
			isNewUser = !existing
			magicToken = generateMagicToken({ email: existing || email })
		} else {
			const verified = await verifyBackendLoginCode(email, validation.data.code, { ...(phone && { phone }), source: "event_portal" })
			if (!verified.ok) {
				const status = verified.status === 423 || verified.status === 429 ? ResCode.TOO_MANY_REQUESTS : ResCode.BAD_REQUEST
				return sendResponse(res, { verified: false }, verifyFailureMessage(verified.status, verified.message), false, status)
			}
			isNewUser = verified.isNewUser && !hadPortalAccount
			firstName = verified.firstName
			backendUserId = verified.userId
			magicToken = generateMagicToken({
				email: (await storedEmail(email, verified.userId)) || email,
				accessToken: verified.accessToken,
				firstName: verified.firstName,
				lastName: verified.lastName,
			})
		}

		const acceptedTerms = validation.data.acceptedTerms === true
		if (acceptedTerms) await recordTermsConsent(email, backendUserId)

		if (isNewUser) {
			if (qr) await recordQrSignup(email, qr, acceptedTerms)
			// The backend's createUser() sends no welcome email; /signup and the QR page always did.
			// Awaited: a serverless function can be frozen once the response is out. A failure is
			// logged, never returned — the person is already verified.
			try {
				await sendWelcomeEmail({ email, firstName: firstName || email.split("@")[0], lastName: "" })
			} catch (e: any) {
				console.error("[auth/verify-login-otp] welcome email failed:", e?.message || e)
			}
		}

		return sendResponse(res, { verified: true, magicToken, isNewUser }, "Email confirmed.", true, ResCode.OK)
	} catch (error: any) {
		console.error("[auth/verify-login-otp] Error:", error?.message || error)
		return sendResponse(res, null, "We couldn't confirm that code. Please try again.", false, ResCode.INTERNAL_SERVER_ERROR)
	}
}
