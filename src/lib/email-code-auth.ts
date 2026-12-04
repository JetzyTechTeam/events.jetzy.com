/**
 * The portal's ONE sign-in form (CEO, 2026-12-02): email + optional phone → 6-digit code by email → signed in.
 * Same flow as the hotel site. New and existing people use the same form — the backend's
 * `/v1/accounts/login-code/verify` creates the account when the email is new.
 *
 * Pure and client-safe: the form (`EmailCodeSignIn`) and the route (`api/auth/verify-login-otp`)
 * both import it, so the browser and the server can never disagree about what a valid phone is.
 */

import { AsYouType, getCountries, getCountryCallingCode, Metadata, parsePhoneNumberFromString, type CountryCode } from "libphonenumber-js"

/**
 * PHONE (2026-12-03): a country picker + the number, validated by `libphonenumber-js` against that
 * country's real number lengths, and always sent/saved in E.164 (`+12125550100`). The old rule
 * ("10–15 digits") let a number with no country code through, glued an extension onto the number,
 * dropped letters silently and read `++212…` as Morocco.
 */
export type { CountryCode }

export const DEFAULT_PHONE_COUNTRY: CountryCode = "US"

export type PhoneCountryOption = { code: CountryCode; name: string; dial: string; flag: string }

const flagOf = (code: string) =>
	code.length === 2 ? String.fromCodePoint(...code.toUpperCase().split("").map((c) => 0x1f1e6 + c.charCodeAt(0) - 65)) : ""

let countryCache: PhoneCountryOption[] | null = null

/** Every country libphonenumber knows, named in English by the runtime, sorted by name. */
export const listPhoneCountries = (): PhoneCountryOption[] => {
	if (countryCache) return countryCache
	let names: { of: (code: string) => string | undefined } | null = null
	try {
		names = new Intl.DisplayNames(["en"], { type: "region" })
	} catch {
		names = null
	}
	countryCache = getCountries()
		.map((code) => ({ code, name: names?.of(code) || code, dial: `+${getCountryCallingCode(code)}`, flag: flagOf(code) }))
		.sort((a, b) => a.name.localeCompare(b.name))
	return countryCache
}

export const isPhoneCountry = (code: unknown): code is CountryCode =>
	typeof code === "string" && (getCountries() as string[]).includes(code)

/**
 * The visitor's country from the browser locale (`en-PK` → PK), else the US. Only a starting guess
 * for the picker — the person can change it, and typing a `+` number overrides it.
 */
export const guessPhoneCountry = (): CountryCode => {
	try {
		const langs = typeof navigator !== "undefined" ? [...(navigator.languages || []), navigator.language] : []
		for (const lang of langs) {
			const region = String(lang || "").split("-")[1]?.toUpperCase()
			if (isPhoneCountry(region)) return region
		}
	} catch {}
	return DEFAULT_PHONE_COUNTRY
}

/** The main country for a calling code (`1` → US, `44` → GB, `7` → RU), else the first that uses it. */
const mainCountryForCallingCode = (callingCode: string): CountryCode | null => {
	try {
		// Present at runtime, missing from the typings: the metadata's own list, main country first.
		const listed = (new Metadata() as any).getCountryCodesForCallingCode?.(callingCode) as CountryCode[] | undefined
		if (listed?.[0]) return listed[0]
	} catch {}
	return getCountries().find((c) => getCountryCallingCode(c) === callingCode) || null
}

/**
 * The country a number typed WITH `+` belongs to, as soon as its calling code is complete — `+91`
 * → IN, `+92` → PK, without waiting for the rest of the number (QA, 2026-12-03). Where a code is
 * shared (`+1` US/Canada, `+44` UK/Jersey…) the picked country is kept if it uses that code, until
 * enough digits arrive to tell; otherwise the code's main country. `null` = nothing to change.
 */
export const countryFromTypedPhone = (raw: string, current: CountryCode): CountryCode | null => {
	const typed = String(raw || "").trim()
	if (!typed.startsWith("+")) return null
	try {
		const typing = new AsYouType()
		typing.input(typed)
		const exact = typing.getCountry()
		if (exact) return exact
		const callingCode = typing.getCallingCode()
		if (!callingCode) return null
		if (getCountryCallingCode(current) === callingCode) return current
		return mainCountryForCallingCode(callingCode)
	} catch {
		return null
	}
}

export type PhoneCheck = { ok: true; e164: string; country?: CountryCode } | { ok: false }

/**
 * The number typed + the picked country → E.164, or not ok. A number typed WITH `+` is read as
 * international and its own country wins. Letters, extensions and extra `+` signs are refused rather
 * than silently cleaned up — each one used to save a different number than the person meant.
 */
export const checkPhone = (raw: string, country: CountryCode = DEFAULT_PHONE_COUNTRY): PhoneCheck => {
	const typed = String(raw || "").trim()
	if (!typed || /[a-z]/i.test(typed) || (typed.match(/\+/g) || []).length > 1 || (typed.includes("+") && !typed.startsWith("+")) || /[^\d\s()+.\-]/.test(typed)) return { ok: false }
	const parsed = parsePhoneNumberFromString(typed, typed.startsWith("+") ? undefined : country)
	if (!parsed || parsed.ext || !parsed.isValid()) return { ok: false }
	return { ok: true, e164: parsed.number, country: parsed.country }
}

/** Server-side: only an E.164 number (what the form sends) that libphonenumber says is valid. */
export const checkE164 = (raw: string): PhoneCheck => {
	const typed = String(raw || "").trim()
	if (!/^\+\d{6,15}$/.test(typed)) return { ok: false }
	return checkPhone(typed)
}

export const PHONE_ERROR = "Please enter a valid phone number for the country you picked."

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
