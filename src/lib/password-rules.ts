/**
 * The ONE password rule (2026-12-03). Pure and client-safe: every screen that SETS a password
 * (reset link, verify-signup, the old reset modal) and the routes that save one all read it, so a
 * page can never accept a password another page then refuses.
 *
 * The login form deliberately does NOT apply it — it only asks for a password. Passwords set before
 * this rule (an 8-character reset, or one chosen in the mobile app) must still sign in; the server's
 * bcrypt / backend check is what decides whether a password is right.
 */

export type PasswordRule = { key: string; label: string; test: (password: string) => boolean }

export const PASSWORD_MIN_LENGTH = 8

export const PASSWORD_RULES: PasswordRule[] = [
	{ key: "length", label: `At least ${PASSWORD_MIN_LENGTH} characters`, test: (p) => p.length >= PASSWORD_MIN_LENGTH },
	{ key: "lower", label: "One small letter (a–z)", test: (p) => /[a-z]/.test(p) },
	{ key: "upper", label: "One capital letter (A–Z)", test: (p) => /[A-Z]/.test(p) },
	{ key: "number", label: "One number (0–9)", test: (p) => /\d/.test(p) },
	// Any symbol counts (! @ # ? / ' [ ] ~ …). The old list missed `?`, `/`, `'` and others, so a
	// perfectly strong password was told it had no special character.
	{ key: "special", label: "One special character (e.g. ! @ # $ %)", test: (p) => /[^A-Za-z0-9\s]/.test(p) },
	{ key: "spaces", label: "No spaces", test: (p) => !/\s/.test(p) },
]

/** The rules this password breaks, in display order. Empty = acceptable. */
export const passwordProblems = (password: string): PasswordRule[] =>
	PASSWORD_RULES.filter((rule) => !rule.test(String(password ?? "")))

export const isPasswordStrong = (password: string) => passwordProblems(password).length === 0

/** One sentence naming everything required — for server refusals and a single error line. */
export const PASSWORD_REQUIREMENTS =
	"Password must be at least 8 characters, with a small letter, a capital letter, a number and a special character, and no spaces."
