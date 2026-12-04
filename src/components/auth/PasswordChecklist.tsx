import React from "react"
import { PASSWORD_RULES } from "@/lib/password-rules"

/**
 * Live list of the password rules under a NEW-password field — each turns green as it is met, so the
 * person sees what is needed while typing instead of after pressing the button.
 */
export default function PasswordChecklist({ password, className = "" }: { password: string; className?: string }) {
	const typed = password.length > 0
	return (
		<ul className={`mt-2 space-y-1 text-xs ${className}`} aria-live="polite">
			{PASSWORD_RULES.map((rule) => {
				const met = rule.test(password)
				return (
					<li key={rule.key} className={`flex items-center gap-2 ${met ? "text-green-400" : typed ? "text-red-400" : "text-gray-400"}`}>
						<span aria-hidden className="inline-block w-3 text-center">
							{met ? "✓" : "•"}
						</span>
						<span>
							{rule.label}
							<span className="sr-only">{met ? " — done" : " — not yet"}</span>
						</span>
					</li>
				)
			})}
		</ul>
	)
}
