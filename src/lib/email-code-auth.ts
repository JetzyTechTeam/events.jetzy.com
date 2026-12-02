/**
 * The portal's ONE sign-in form (CEO, 2026-12-02): email + phone → 6-digit code by email → signed in.
 * Same flow as the hotel site. New and existing people use the same form — the backend's
 * `/v1/accounts/login-code/verify` creates the account when the email is new.
 *
 * Pure and client-safe: the form (`EmailCodeSignIn`) and the route (`api/auth/verify-login-otp`)
 * both import it, so the browser and the server can never disagree about what a valid phone is.
 */

/** Strip the formatting people type (spaces, dashes, dots, brackets); keep a leading `+`. */
export const normalizePhone = (raw: string): string => {
	const trimmed = String(raw || "").trim()
	const plus = trimmed.startsWith("+") ? "+" : ""
	return plus + trimmed.replace(/\D/g, "")
}

/** 10–15 digits, optional leading `+` — the same rule ticket checkout uses. */
export const isValidPhone = (raw: string): boolean => /^\+?\d{10,15}$/.test(normalizePhone(raw))

export const PHONE_ERROR = "Please enter a valid phone number, e.g. +1 212 555 0100."

/** The form is also signup, so the Terms box is required before a code is sent (2026-12-03). */
export const TERMS_ERROR = "Please agree to the Terms & Conditions to continue."

/** Seconds before "Resend code" is offered again. */
export const RESEND_COOLDOWN_SECONDS = 30

/**
 * Analytics event names — IDENTICAL to the hotel site's, so one report covers both. Never send the
 * email, phone or code as a parameter.
 */
export const AUTH_EVENTS = {
	codeView: "auth_code_view",
	emailSubmitted: "auth_code_email_submitted",
	codeSent: "auth_code_sent",
	codeSendFailed: "auth_code_send_failed",
	codeEntered: "auth_code_entered",
	codeVerified: "auth_code_verified",
	codeVerifyFailed: "auth_code_verify_failed",
	sessionFailed: "auth_session_failed",
	signedIn: "auth_signed_in",
	googleClicked: "auth_google_clicked",
	googleFailed: "auth_google_failed",
	googleAbandoned: "auth_google_abandoned",
} as const

export type AuthEventName = (typeof AUTH_EVENTS)[keyof typeof AUTH_EVENTS]
