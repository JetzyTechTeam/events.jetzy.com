import type { NextApiRequest, NextApiResponse } from "next"
import bcrypt from "bcrypt"
import { sendResponse } from "@Jetzy/lib/helpers"
import { ResCode } from "@Jetzy/lib/responseCodes"
import { EventUsers } from "@/models/eventUsersModal"
import { grantSignupTrial } from "@/lib/signup-trial"
import { isSignupTrialCode } from "@/lib/invite-trial"
import { ensureDbConnected } from "@/configs/database"
import { isPasswordStrong, PASSWORD_REQUIREMENTS } from "@/lib/password-rules"

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
	if (req.method !== "POST") {
		return sendResponse(res, null, "Method not allowed", false, ResCode.METHOD_NOT_ALLOWED)
	}

	try {
		await ensureDbConnected()

		const { token, password } = req.body || {}

		if (!token || typeof token !== "string") {
			return sendResponse(res, null, "Missing token.", false, ResCode.BAD_REQUEST)
		}
		if (!password || typeof password !== "string" || !isPasswordStrong(password)) {
			return sendResponse(res, null, PASSWORD_REQUIREMENTS, false, ResCode.BAD_REQUEST)
		}

		const user = await EventUsers.findOne({ verifyToken: token })

		if (!user) {
			return sendResponse(res, null, "Invalid link.", false, ResCode.NOT_FOUND)
		}

		const hashed = await bcrypt.hash(password, 10)

		user.password = hashed
		user.emailVerified = true
		user.verifyToken = undefined
		await user.save()

		// Credit the referrer.
		//
		// The invite code was captured on /signup, but this is the FIRST moment it can be
		// forwarded: the Jetzy backend's /v1/accounts/create needs a password and, in a
		// verification-link signup, there isn't one until now. /jetzyqrsignup makes the same
		// call at account creation because it generates the password itself.
		//
		// Best-effort in every direction — a backend outage, a timeout, or an account that
		// already exists there must never stop someone finishing their own signup. A no-code
		// signup keeps the existing deferred JIT sync on first login.
		// An invite code that grants free Jetzy Premium is NOT a backend referral code — it lives
		// in `TRIAL_CODES` and credits nobody. Granted here rather than at `start-signup` because
		// this is the moment the address is proven: they followed the link and set a password.
		//
		// Best-effort, and deliberately before the referral call below so a backend outage can't
		// swallow it.
		if (user.refCode && isSignupTrialCode(user.refCode)) {
			const grant = await grantSignupTrial({
				email: user.email,
				firstName: user.firstName,
				lastName: user.lastName,
				userId: String(user._id),
				code: user.refCode,
			})
			// Diagnostic only — never shown to the buyer, surfaced to admins on the growth report
			// so "verified but not redeemed" has a reason instead of being a mystery.
			if (!grant.granted && grant.reason) {
				await EventUsers.updateOne({ _id: user._id }, { $set: { signupTrialReason: grant.reason } }).catch(() => {})
			}
		} else if (user.refCode) {
			try {
				const externalApiUrl = process.env.NEXT_PUBLIC_EXTERNAL_API_BASE_URL || "https://test.jetzy.com"
				const controller = new AbortController()
				const timeoutId = setTimeout(() => controller.abort(), 8000)

				const backendRes = await fetch(`${externalApiUrl}/api/v1/accounts/create`, {
					method: "POST",
					headers: { "Content-Type": "application/json" },
					// The same shape mobile, webchat and /jetzyqrsignup send. The password is the
					// plaintext the user just chose — the backend hashes its own copy.
					body: JSON.stringify({
						email: user.email,
						password,
						role: user.role || "user",
						firstName: user.firstName ?? null,
						lastName: user.lastName ?? null,
						bio: null,
						image: null,
						refCode: user.refCode,
					}),
					signal: controller.signal,
				})
				clearTimeout(timeoutId)

				if (backendRes.ok || backendRes.status === 409) {
					console.log(
						`[complete-signup] Backend referral registration ${backendRes.status === 409 ? "skipped (already exists)" : "ok"} for ${user.email}, refCode=${user.refCode}`,
					)
				} else {
					const errText = await backendRes.text().catch(() => "")
					console.warn(
						`[complete-signup] Backend referral registration failed (${backendRes.status}) for ${user.email}: ${errText.substring(0, 120)}`,
					)
				}
			} catch (err: any) {
				console.warn(
					`[complete-signup] Backend referral registration error for ${user.email}:`,
					err?.name === "AbortError" ? "timeout" : err?.message || err,
				)
			}
		}

		return sendResponse(res, { email: user.email }, "Account ready.", true, ResCode.OK)
	} catch (error: any) {
		console.error("complete-signup error:", error?.message)
		return sendResponse(res, null, error?.message || "Failed to complete signup.", false, ResCode.INTERNAL_SERVER_ERROR)
	}
}
