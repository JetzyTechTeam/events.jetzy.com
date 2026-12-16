import type { NextApiRequest, NextApiResponse } from "next"
import { getServerSession } from "next-auth"
import { authOptions } from "./auth/[...nextauth]"

/**
 * POST — a crash in a visitor's browser, sent by `src/lib/client-error-report.ts`. Written to
 * the Vercel runtime log at error level; search the logs for `[client-crash]`.
 *
 * No database, no email: the log line carries the account id (never the email) so a crash
 * can be matched to a person without putting personal data in the logs.
 */
const str = (v: unknown, max: number) => (typeof v === "string" ? v.slice(0, max) : "")

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
	if (req.method !== "POST") return res.status(405).end()

	try {
		// sendBeacon posts a Blob, which Next may hand over as a string rather than parsed JSON.
		const body = typeof req.body === "string" ? JSON.parse(req.body || "{}") : req.body || {}
		const message = str(body.message, 500)
		if (!message) return res.status(204).end()

		const session = await getServerSession(req, res, authOptions).catch(() => null)
		const userId = (session?.user as any)?.id ? String((session?.user as any).id) : null

		console.error(
			`[client-crash] ${str(body.kind, 20)} ${str(body.name, 100)}: ${message} | url=${str(body.url, 500)}`,
			JSON.stringify({
				kind: str(body.kind, 20),
				url: str(body.url, 500),
				referrer: str(body.referrer, 300),
				userAgent: str(req.headers["user-agent"], 400),
				viewport: str(body.viewport, 20),
				signedIn: !!userId,
				userId,
				deployment: process.env.VERCEL_DEPLOYMENT_ID || process.env.VERCEL_GIT_COMMIT_SHA || null,
				stack: str(body.stack, 3000),
				componentStack: str(body.componentStack, 2000),
			}),
		)
	} catch {
		// A malformed report is dropped — this route must never become its own error source.
	}
	return res.status(204).end()
}
