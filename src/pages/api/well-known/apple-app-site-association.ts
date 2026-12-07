import type { NextApiRequest, NextApiResponse } from "next"
import { appLinkEnvForHost, appleAppSiteAssociation } from "@/lib/app-links"

// Served at /.well-known/apple-app-site-association (rewrite in next.config.mjs).
// Apple requires application/json, a 200 and NO redirect.
export default function handler(req: NextApiRequest, res: NextApiResponse) {
	if (req.method !== "GET" && req.method !== "HEAD") {
		res.setHeader("Allow", "GET, HEAD")
		return res.status(405).end()
	}
	const env = appLinkEnvForHost(req.headers["x-forwarded-host"]?.toString() || req.headers.host)
	res.setHeader("Content-Type", "application/json")
	res.setHeader("Cache-Control", "public, max-age=3600")
	return res.status(200).send(JSON.stringify(appleAppSiteAssociation(env)))
}
