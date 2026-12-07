import type { NextApiRequest, NextApiResponse } from "next"
import { androidAssetLinks, appLinkEnvForHost } from "@/lib/app-links"

// Served at /.well-known/assetlinks.json (rewrite in next.config.mjs). Android requires
// application/json, a 200 and NO redirect.
export default function handler(req: NextApiRequest, res: NextApiResponse) {
	if (req.method !== "GET" && req.method !== "HEAD") {
		res.setHeader("Allow", "GET, HEAD")
		return res.status(405).end()
	}
	const env = appLinkEnvForHost(req.headers["x-forwarded-host"]?.toString() || req.headers.host)
	res.setHeader("Content-Type", "application/json")
	res.setHeader("Cache-Control", "public, max-age=3600")
	return res.status(200).send(JSON.stringify(androidAssetLinks(env)))
}
