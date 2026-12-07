import React from "react"
import { signIn } from "next-auth/react"
import { sendGAEvent } from "@next/third-parties/google"
import { GoogleAuthProvider, OAuthProvider, signInWithPopup } from "firebase/auth"
import { FcGoogle } from "react-icons/fc"
import { AiFillApple } from "react-icons/ai"
import { auth } from "@/configs/firebase"
import Spinner from "@Jetzy/components/misc/Spinner"
import { ROUTES } from "@Jetzy/configs/routes"
import AccountStatusPopup, { AccountStatus, accountStatusFromError } from "@/components/auth/AccountStatusPopup"
import {
	AUTH_EVENTS,
	AuthEventName,
	checkPhone,
	CountryCode,
	DEFAULT_PHONE_COUNTRY,
	guessPhoneCountry,
	isPhoneCountry,
	listPhoneCountries,
	PHONE_ERROR,
	RESEND_COOLDOWN_SECONDS,
	TERMS_ERROR,
	countryFromTypedPhone,
} from "@/lib/email-code-auth"

export type SignInMethod = "email_code" | "google" | "apple"

/** What `/jetzyqrsignup` sends with the code so a NEW account lands in the QR report. */
export type QrSignupPayload = {
	signupSessionId?: string
	location?: string
	latitude?: number
	longitude?: number
	placeId?: string
}

type Props = {
	initialEmail?: string
	/** Rendered under the phone field on the first screen (QR: the location picker). */
	extraFields?: React.ReactNode
	/** Runs before a code is sent; return false to stop (the caller shows its own error). */
	beforeSend?: () => boolean
	/** QR only: sent with the code. */
	qr?: QrSignupPayload
	/** Stamped on a NEW Google/Apple account (QR attribution). */
	ssoAttribution?: { signupSource?: string; signupSessionId?: string }
	/** Shown under the Google / Apple buttons while the first screen is up. */
	footnote?: React.ReactNode
	theme?: keyof typeof SKINS
	/**
	 * Show + require the "I agree to the Terms & Conditions" box (default true). `/jetzyqrsignup` turns it
	 * off (decided 2026-12-03); the server accepts a missing box only on a QR request.
	 */
	requireTerms?: boolean
	/** Called once a NextAuth session exists. The caller decides where to go. */
	onSignedIn: (info: { method: SignInMethod; isNewUser?: boolean }) => void
}

// Never the email, phone or code — names and coarse outcomes only.
const track = (name: AuthEventName, params: Record<string, string | number | boolean> = {}) => {
	try {
		sendGAEvent("event", name, params)
	} catch {}
}

/**
 * Two skins, one behaviour: `dark` for `/login` and the discussion pop-up, `light` for the QR landing
 * page (white card, pill inputs, orange button — its existing look).
 */
const SKINS = {
	dark: {
		label: "block text-sm font-medium leading-6",
		input:
			"mt-2 text-white bg-[#1E1E1E] dark-autofill [color-scheme:dark] block w-full rounded-md border-0 shadow-sm ring-1 ring-inset ring-app placeholder:text-gray-500 focus:ring-2 focus:ring-inset focus:ring-app text-base p-3",
		primary:
			"flex w-full items-center justify-center rounded-md bg-app px-3 py-2.5 text-base font-semibold text-white shadow-sm hover:bg-app/80 disabled:opacity-60 disabled:cursor-not-allowed",
		muted: "text-gray-400",
		strong: "text-white",
		body: "text-gray-300",
		link: "text-app",
		dividerLine: "border-[#434343]",
		dividerText: "bg-[#1E1E1E] px-6 text-gray-400",
		google: "bg-white text-gray-900 ring-gray-300 hover:bg-gray-50",
		apple: "bg-black text-white ring-gray-700 hover:bg-gray-900",
		ssoShape: "rounded-md px-3 py-2",
		phoneRow: "mt-2 flex gap-2",
		phoneCountry:
			"relative shrink-0 flex items-center gap-1 rounded-md bg-[#1E1E1E] text-white ring-1 ring-inset ring-app px-3 text-base focus-within:ring-2",
		phoneInput:
			"min-w-0 flex-1 text-white bg-[#1E1E1E] dark-autofill [color-scheme:dark] block rounded-md border-0 shadow-sm ring-1 ring-inset ring-app placeholder:text-gray-500 focus:ring-2 focus:ring-inset focus:ring-app text-base p-3",
	},
	light: {
		label: "sr-only",
		input:
			"w-full h-[64px] rounded-full border border-gray-200 bg-white px-6 text-base text-gray-900 focus:border-orange-300 focus:ring-4 focus:ring-orange-50/50 outline-none transition-all text-center placeholder:text-gray-400 shadow-sm",
		primary:
			"w-full h-[64px] rounded-full bg-[#f99839] text-base font-bold text-white shadow-lg shadow-orange-200 hover:bg-[#faac5a] transition-all active:scale-[0.98] disabled:opacity-70 disabled:cursor-not-allowed flex items-center justify-center",
		muted: "text-gray-500",
		strong: "text-gray-900",
		body: "text-gray-600",
		link: "text-[#f99839]",
		dividerLine: "border-gray-200",
		dividerText: "bg-white px-6 text-gray-400",
		google: "bg-white text-[#1A1A1A] ring-gray-200 hover:bg-gray-50",
		apple: "bg-white text-[#1A1A1A] ring-gray-200 hover:bg-gray-50",
		ssoShape: "rounded-full px-4 py-3.5",
		phoneRow: "flex gap-2",
		phoneCountry:
			"relative shrink-0 flex items-center gap-1 h-[64px] rounded-full border border-gray-200 bg-white px-4 text-base text-gray-900 shadow-sm focus-within:border-orange-300 focus-within:ring-4 focus-within:ring-orange-50/50",
		phoneInput:
			"min-w-0 flex-1 h-[64px] rounded-full border border-gray-200 bg-white px-6 text-base text-gray-900 focus:border-orange-300 focus:ring-4 focus:ring-orange-50/50 outline-none transition-all placeholder:text-gray-400 shadow-sm",
	},
} as const

/**
 * The portal's ONE sign-in form (CEO, 2026-12-02) — the same flow as the hotel site.
 *
 * Screen 1: email + optional phone → "Send code to email". Screen 2: the 6-digit code → "Verify & continue", with
 * "Resend code" (30s cooldown) and "Change email". New and existing people use the same form: the
 * backend creates the account when the email is new. Google / Apple sit underneath (no phone there).
 *
 * Used by `/login`, `/jetzyqrsignup` and the discussion `LoginModal`. Analytics event names match the
 * hotel site exactly (`AUTH_EVENTS`), so one report covers both.
 */
export default function EmailCodeSignIn({ initialEmail = "", extraFields, beforeSend, qr, ssoAttribution, footnote, theme = "dark", requireTerms = true, onSignedIn }: Props) {
	const k = SKINS[theme]
	const [step, setStep] = React.useState<"details" | "code">("details")
	const [email, setEmail] = React.useState(initialEmail)
	const [phone, setPhone] = React.useState("")
	const [code, setCode] = React.useState("")
	const [via, setVia] = React.useState<"jetzy" | "portal">("jetzy")
	const [busy, setBusy] = React.useState<null | "send" | "verify" | "google" | "apple">(null)
	const [error, setError] = React.useState("")
	const [phoneError, setPhoneError] = React.useState("")
	// The country picker. Starts on the US for the server render, then the browser's own region.
	const [phoneCountry, setPhoneCountry] = React.useState<CountryCode>(DEFAULT_PHONE_COUNTRY)
	// The number as E.164, fixed when the code is sent — the code screen can't change it.
	const [phoneE164, setPhoneE164] = React.useState("")
	const phoneCountries = React.useMemo(() => listPhoneCountries(), [])
	const pickedCountry = phoneCountries.find((c) => c.code === phoneCountry)
	// Required before a code is sent (the form is also signup). The server refuses the verify without
	// it and records it on the account as `acceptedTerms` / `acceptedTermsAt`, like ticket checkout.
	const [acceptedTerms, setAcceptedTerms] = React.useState(false)
	const [termsError, setTermsError] = React.useState(false)
	const [cooldown, setCooldown] = React.useState(0)
	const [accountStatus, setAccountStatus] = React.useState<AccountStatus | null>(null)
	const codeInputRef = React.useRef<HTMLInputElement>(null)

	React.useEffect(() => {
		track(AUTH_EVENTS.codeView)
		setPhoneCountry(guessPhoneCountry())
	}, [])

	React.useEffect(() => {
		if (initialEmail) setEmail((current) => current || initialEmail)
	}, [initialEmail])

	React.useEffect(() => {
		if (cooldown <= 0) return
		const t = setTimeout(() => setCooldown((s) => s - 1), 1000)
		return () => clearTimeout(t)
	}, [cooldown])

	React.useEffect(() => {
		if (step === "code") codeInputRef.current?.focus()
	}, [step])

	const sendCode = async (isResend = false) => {
		setError("")
		const cleanEmail = email.trim()
		if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
			setError("Please enter a valid email address.")
			return
		}
		// Phone is OPTIONAL (CEO, 2026-12-04): blank is fine, but a number that IS typed must be valid —
		// half-typed junk is refused rather than silently dropped.
		const typedPhone = phone.trim()
		const checked = typedPhone ? checkPhone(typedPhone, phoneCountry) : null
		if (checked && !checked.ok) {
			setPhoneError(PHONE_ERROR)
			return
		}
		if (!isResend && beforeSend && !beforeSend()) return
		if (requireTerms && !acceptedTerms) {
			setTermsError(true)
			return
		}

		if (!isResend) track(AUTH_EVENTS.emailSubmitted)
		setBusy("send")
		try {
			const res = await fetch("/api/auth/send-login-otp", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ email: cleanEmail }),
			})
			const json = await res.json().catch(() => ({} as any))
			if (!res.ok || !json?.status) {
				track(AUTH_EVENTS.codeSendFailed, { status: res.status })
				setError(json?.message || "We couldn't send that code. Please try again.")
				return
			}
			track(AUTH_EVENTS.codeSent, { resend: isResend })
			setVia(json?.data?.via === "portal" ? "portal" : "jetzy")
			setPhoneE164(checked?.ok ? checked.e164 : "")
			setCode("")
			setStep("code")
			setCooldown(RESEND_COOLDOWN_SECONDS)
		} catch {
			track(AUTH_EVENTS.codeSendFailed, { status: 0 })
			setError("We couldn't send that code. Check your connection and try again.")
		} finally {
			setBusy(null)
		}
	}

	const verifyCode = async () => {
		setError("")
		if (!/^\d{6}$/.test(code)) {
			setError("Enter the 6-digit code from your email.")
			return
		}
		track(AUTH_EVENTS.codeEntered)
		setBusy("verify")
		try {
			const res = await fetch("/api/auth/verify-login-otp", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ email: email.trim(), code, ...(phoneE164 ? { phone: phoneE164 } : {}), via, ...(requireTerms ? { acceptedTerms } : {}), ...(qr ? { qr } : {}) }),
			})
			const json = await res.json().catch(() => ({} as any))
			if (!res.ok || !json?.status || !json?.data?.magicToken) {
				track(AUTH_EVENTS.codeVerifyFailed, { status: res.status })
				setError(json?.message || "That code didn't work. Check it and try again.")
				return
			}
			const isNewUser = json.data.isNewUser === true
			track(AUTH_EVENTS.codeVerified, { isNewUser })

			const result = await signIn("credentials", { magicToken: json.data.magicToken, redirect: false })
			if (result?.error) {
				const status = accountStatusFromError(result.error)
				if (status) {
					setAccountStatus(status)
					return
				}
				track(AUTH_EVENTS.sessionFailed)
				setError("Your code was right, but we couldn't sign you in. Please try again.")
				return
			}
			track(AUTH_EVENTS.signedIn, { method: "email_code" })
			onSignedIn({ method: "email_code", isNewUser })
		} catch {
			track(AUTH_EVENTS.sessionFailed)
			setError("We couldn't sign you in. Check your connection and try again.")
		} finally {
			setBusy(null)
		}
	}

	const ssoSignIn = async (provider: "google" | "apple") => {
		setError("")
		if (provider === "google") track(AUTH_EVENTS.googleClicked)
		setBusy(provider)
		try {
			let result
			let name = ""
			if (provider === "google") {
				result = await signInWithPopup(auth, new GoogleAuthProvider())
				name = result.user.displayName || ""
			} else {
				const apple = new OAuthProvider("apple.com")
				apple.addScope("email")
				apple.addScope("name")
				result = await signInWithPopup(auth, apple)
				name = result.user.displayName || ""
				if (!name) {
					// Apple sends the name only in its own id token, and only on the first sign-in.
					try {
						const appleToken = OAuthProvider.credentialFromResult(result)?.idToken
						if (appleToken) {
							const payload = JSON.parse(atob(appleToken.split(".")[1]))
							name = [payload.given_name, payload.family_name].filter(Boolean).join(" ")
						}
					} catch {}
				}
			}
			const idToken = await result.user.getIdToken()
			// No `isSignup`: one form for new and existing people, so an existing account signs in
			// rather than being told it is "already a member".
			const res = await signIn("firebase-auth", {
				idToken,
				name,
				email: result.user.email || "",
				image: result.user.photoURL || "",
				...(ssoAttribution?.signupSource && { signupSource: ssoAttribution.signupSource }),
				...(ssoAttribution?.signupSessionId && { signupSessionId: ssoAttribution.signupSessionId }),
				redirect: false,
			})
			if (res?.error) {
				const status = accountStatusFromError(res.error)
				if (status) {
					if (result.user.email) setEmail(result.user.email)
					setAccountStatus(status)
					return
				}
				throw new Error(res.error)
			}
			track(AUTH_EVENTS.signedIn, { method: provider })
			onSignedIn({ method: provider })
		} catch (err: any) {
			const code = String(err?.code || "")
			const abandoned = code === "auth/popup-closed-by-user" || code === "auth/cancelled-popup-request"
			if (provider === "google") track(abandoned ? AUTH_EVENTS.googleAbandoned : AUTH_EVENTS.googleFailed)
			if (!abandoned) setError(err?.message || `We couldn't sign you in with ${provider === "google" ? "Google" : "Apple"}.`)
		} finally {
			setBusy(null)
		}
	}

	const resetToDetails = () => {
		setStep("details")
		setCode("")
		setError("")
	}

	return (
		<>
			{accountStatus && (
				<AccountStatusPopup
					status={accountStatus}
					email={email}
					onTryDifferent={() => {
						setAccountStatus(null)
						setEmail("")
						resetToDetails()
					}}
				/>
			)}

			{step === "details" ? (
				<form
					data-form="auth_details"
					className="space-y-5"
					noValidate
					onSubmit={(e) => {
						e.preventDefault()
						sendCode(false)
					}}
				>
					<div>
						<label htmlFor="auth-email" className={k.label}>
							Email address
						</label>
						<input
							id="auth-email"
							name="email"
							type="email"
							inputMode="email"
							autoComplete="email"
							autoCapitalize="none"
							autoCorrect="off"
							value={email}
							onChange={(e) => setEmail(e.target.value)}
							className={k.input}
							placeholder="you@example.com"
						/>
					</div>

					<div>
						<label htmlFor="auth-phone" className={k.label}>
							Phone number <span className={`font-normal ${k.muted}`}>(optional)</span>
						</label>
						<div className={k.phoneRow}>
							{/* A native select under a compact label: the full country list on a phone's own
							    picker, while the closed control stays narrow ("PK +92"). */}
							<div className={k.phoneCountry}>
								<span aria-hidden="true" className="font-medium">{phoneCountry}</span>
								<span aria-hidden="true">{pickedCountry?.dial}</span>
								<span aria-hidden="true" className="text-xs opacity-70">▾</span>
								<select
									aria-label="Country code"
									value={phoneCountry}
									onChange={(e) => {
										if (isPhoneCountry(e.target.value)) setPhoneCountry(e.target.value)
										if (phoneError) setPhoneError("")
									}}
									className="absolute inset-0 w-full cursor-pointer opacity-0"
								>
									{phoneCountries.map((c) => (
										<option key={c.code} value={c.code}>
											{c.name} ({c.dial})
										</option>
									))}
								</select>
							</div>
							<input
								id="auth-phone"
								name="phone"
								type="tel"
								inputMode="tel"
								autoComplete="tel"
								value={phone}
								onChange={(e) => {
									const value = e.target.value
									setPhone(value)
									if (phoneError) setPhoneError("")
									// A number typed or autofilled WITH its country code moves the picker to match, as
									// soon as the code is complete (`+91` → India), not once the whole number is in.
									const typedCountry = countryFromTypedPhone(value, phoneCountry)
									if (typedCountry && typedCountry !== phoneCountry) setPhoneCountry(typedCountry)
								}}
								onBlur={() => phone && !checkPhone(phone, phoneCountry).ok && setPhoneError(PHONE_ERROR)}
								className={k.phoneInput}
								placeholder="Phone number (optional)"
							/>
						</div>
						{phoneError && <span className="text-red-500 text-sm block mt-1">{phoneError}</span>}
					</div>

					{extraFields}

					{requireTerms && (
					<div>
						<label
							htmlFor="auth-terms"
							className={`flex items-start gap-2 text-sm cursor-pointer rounded-md ${k.body} ${termsError ? "bg-red-500/10 ring-1 ring-red-500/50 p-2" : ""}`}
						>
							<input
								id="auth-terms"
								name="acceptedTerms"
								type="checkbox"
								checked={acceptedTerms}
								onChange={(e) => {
									setAcceptedTerms(e.target.checked)
									if (e.target.checked) setTermsError(false)
								}}
								className="mt-0.5 h-4 w-4 shrink-0 accent-[#F79432]"
							/>
							<span>
								I agree to the{" "}
								<a href={ROUTES.terms} target="_blank" rel="noopener noreferrer" className={`${k.link} underline`}>
									Terms &amp; Conditions
								</a>
							</span>
						</label>
						{termsError && <span className="text-red-500 text-sm block mt-1">{TERMS_ERROR}</span>}
					</div>
					)}

					{error && <p className="text-red-500 text-sm">{error}</p>}

					<button type="submit" disabled={!!busy} className={k.primary}>
						{busy === "send" ? <Spinner /> : "Send code to email"}
					</button>

					<p className={`text-xs ${k.muted} text-center space-y-0.5`}>
						<span className="block">We&apos;ll email you a 6-digit code.</span>
						<span className="block">
							<span className={`font-semibold ${k.strong}`}>Already have a Jetzy account?</span> You&apos;ll be signed in.
						</span>
						<span className="block">
							<span className={`font-semibold ${k.strong}`}>New to Jetzy?</span> We&apos;ll create your account.
						</span>
					</p>
				</form>
			) : (
				<form
					data-form="auth_code"
					className="space-y-5"
					noValidate
					onSubmit={(e) => {
						e.preventDefault()
						verifyCode()
					}}
				>
					<p className={`text-sm ${k.body}`}>
						We sent a 6-digit code to <span className={`font-semibold ${k.strong} break-all`}>{email.trim()}</span>. Enter
						it to sign in, or to create your account if this email is new to Jetzy.
					</p>
					<div>
						<label htmlFor="auth-code" className={k.label}>
							Code
						</label>
						<input
							id="auth-code"
							ref={codeInputRef}
							name="code"
							type="text"
							inputMode="numeric"
							autoComplete="one-time-code"
							maxLength={6}
							value={code}
							onChange={(e) => setCode(e.target.value.replace(/\D/g, "").slice(0, 6))}
							className={`${k.input} tracking-[0.5em] text-center text-xl`}
							placeholder="••••••"
						/>
					</div>

					{error && <p className="text-red-500 text-sm">{error}</p>}

					<button type="submit" disabled={!!busy || code.length !== 6} className={k.primary}>
						{busy === "verify" ? <Spinner /> : "Verify & continue"}
					</button>

					<div className="flex items-center justify-between text-sm">
						<button
							type="button"
							onClick={() => sendCode(true)}
							disabled={cooldown > 0 || !!busy}
							className={`${k.link} hover:underline disabled:text-gray-500 disabled:no-underline disabled:cursor-not-allowed`}
						>
							{cooldown > 0 ? `Resend code in ${cooldown}s` : "Resend code"}
						</button>
						<button type="button" onClick={resetToDetails} disabled={!!busy} className={`${k.muted} hover:underline`}>
							Change email
						</button>
					</div>
				</form>
			)}

			{step === "details" && (
				<div className="mt-6">
					<div className="relative">
						<div className="absolute inset-0 flex items-center" aria-hidden="true">
							<div className={`w-full border-t ${k.dividerLine}`} />
						</div>
						<div className="relative flex justify-center text-sm font-medium leading-6">
							<span className={k.dividerText}>Or continue with</span>
						</div>
					</div>

					<div className="mt-6 grid grid-cols-2 gap-4">
						<button
							type="button"
							onClick={() => ssoSignIn("google")}
							disabled={!!busy}
							className={`flex w-full items-center justify-center gap-3 ${k.ssoShape} text-sm font-semibold shadow-sm ring-1 ring-inset disabled:opacity-50 ${k.google}`}
						>
							{busy === "google" ? <Spinner /> : <FcGoogle className="h-5 w-5" />}
							<span className="text-sm font-semibold leading-6">Google</span>
						</button>
						<button
							type="button"
							onClick={() => ssoSignIn("apple")}
							disabled={!!busy}
							className={`flex w-full items-center justify-center gap-3 ${k.ssoShape} text-sm font-semibold shadow-sm ring-1 ring-inset disabled:opacity-50 ${k.apple}`}
						>
							{busy === "apple" ? <Spinner /> : <AiFillApple className="h-5 w-5" />}
							<span className="text-sm font-semibold leading-6">Apple</span>
						</button>
					</div>
					{footnote}
				</div>
			)}
		</>
	)
}
