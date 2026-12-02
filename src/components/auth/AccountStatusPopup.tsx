import { Portal } from "@headlessui/react"
import { useRouter } from "next/router"

export type AccountStatus = "blocked" | "bounced"

/**
 * Shown when NextAuth refuses a sign-in with `ACCOUNT_BLOCKED` or `EMAIL_BOUNCED`. Those checks run
 * inside `authorize`, so on the code form they surface only AFTER a correct code, at `signIn`.
 *
 * Lifted out of `/login` unchanged in copy; "Try a Different Email" now resets the form it sits on
 * (`onTryDifferent`) instead of sending everyone to `/jetzyqrsignup`.
 *
 * Rendered through Headless UI's `Portal`: the form also sits inside the discussion pop-up and the QR
 * card, whose `transform` would otherwise trap this `position: fixed` overlay inside them. Its
 * `Portal` (not react-dom's) because a Headless UI Dialog treats a NESTED Portal as part of itself —
 * a raw portal counts as an outside click, which would close the discussion pop-up underneath.
 */
export default function AccountStatusPopup({
	status,
	email,
	onTryDifferent,
}: {
	status: AccountStatus
	email: string
	onTryDifferent: () => void
}) {
	const router = useRouter()

	return (
		<Portal>
		<div className="fixed inset-0 z-[1500] flex items-center justify-center bg-black/70 backdrop-blur-sm p-4">
			<div role="alertdialog" aria-modal="true" className="bg-white rounded-2xl shadow-2xl max-w-sm w-full p-8 flex flex-col items-center text-center">
				<div className="w-16 h-16 rounded-full bg-red-100 flex items-center justify-center mb-5">
					<svg className="w-8 h-8 text-red-500" fill="none" stroke="currentColor" viewBox="0 0 24 24">
						<path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M18.364 18.364A9 9 0 005.636 5.636m12.728 12.728A9 9 0 015.636 5.636m12.728 12.728L5.636 5.636" />
					</svg>
				</div>

				{status === "blocked" ? (
					<>
						<h2 className="text-xl font-bold text-gray-900 mb-3">Email Not Verified</h2>
						<p className="text-gray-600 text-sm leading-relaxed mb-6">
							Your email didn&apos;t verify. Kindly input your correct email address.
						</p>
					</>
				) : (
					<>
						<h2 className="text-xl font-bold text-gray-900 mb-3">Email Bounced Back</h2>
						<p className="text-gray-600 text-sm leading-relaxed mb-6">
							Your email bounced back. Kindly input your correct email address.
						</p>
					</>
				)}

				<button
					type="button"
					onClick={onTryDifferent}
					className="w-full bg-[#F79432] text-white font-semibold py-3 px-6 rounded-full hover:bg-[#e8842a] transition-colors mb-3"
				>
					Try a Different Email
				</button>

				{/* Recovery for an account blocked by mistake (the welcome email's "block" link). */}
				<button
					type="button"
					onClick={() => router.push(`/auth/verify?email=${encodeURIComponent(email || "")}&mode=recover`)}
					className="w-full text-sm text-gray-500 hover:text-[#F79432] transition-colors underline"
				>
					I accidentally blocked my account — Recover it
				</button>
			</div>
		</div>
		</Portal>
	)
}

/** Maps a NextAuth `signIn` error to the popup, or null for any other error. */
export const accountStatusFromError = (error?: string | null): AccountStatus | null => {
	if (!error) return null
	if (error.includes("ACCOUNT_BLOCKED")) return "blocked"
	if (error.includes("EMAIL_BOUNCED")) return "bounced"
	return null
}
