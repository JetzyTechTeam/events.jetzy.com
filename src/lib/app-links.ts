// App Links / Universal Links for the event portal: the files iOS and Android fetch from
// /.well-known/ to decide whether a tapped events link opens the Jetzy app.
//
// One codebase serves two hosts, so the files are picked by the request's HOST, not by an env var:
//   events.jetzy.com          → production app (3HRATPKGBE.Jetzy / com.icreon.travelconnect)
//   anything else             → staging app    (3HRATPKGBE.Jetzy-staging / com.icreon.travelconnect.staging)
// "Anything else" covers jetzy-events.vercel.app, Vercel previews and localhost — a preview must
// never claim links for the production app.
//
// Content is the mobile team's spec verbatim (App Links — Hotels & Events). Change it with them:
// the app has to handle every path the AASA claims.

export const PRODUCTION_APP_LINK_HOST = "events.jetzy.com"

export type AppLinkEnv = "production" | "staging"

export const appLinkEnvForHost = (host: string | undefined | null): AppLinkEnv => {
	const bare = String(host || "").toLowerCase().split(":")[0].trim()
	return bare === PRODUCTION_APP_LINK_HOST ? "production" : "staging"
}

const IOS_APP_ID: Record<AppLinkEnv, string> = {
	production: "3HRATPKGBE.Jetzy",
	staging: "3HRATPKGBE.Jetzy-staging",
}

const ANDROID_PACKAGE: Record<AppLinkEnv, string> = {
	production: "com.icreon.travelconnect",
	staging: "com.icreon.travelconnect.staging",
}

// Same signing fingerprints as the existing Jetzy Social hosts.
const ANDROID_FINGERPRINTS = [
	"0E:6E:38:D6:38:FF:88:34:EF:21:49:6D:8D:DC:01:43:DB:F4:87:E0:59:9F:4F:C3:90:B6:6B:9F:51:20:91:41",
	"AD:5C:35:AE:8D:2C:4F:01:0E:C3:F1:B2:91:FE:F9:F6:01:08:38:A6:92:61:BC:90:1D:78:68:90:32:21:69:02",
	"68:4C:39:A1:03:2C:AD:71:FD:A7:2C:3E:DE:30:F9:3B:46:52:93:4F:65:F8:76:7A:5F:80:B4:4F:CD:26:39:19",
	"5A:DD:B6:66:22:2F:7A:98:1D:45:84:6E:A1:4F:5F:8C:ED:C4:7E:AB:80:77:70:9D:5E:5E:12:62:5C:8F:E8:B8",
]

export const appleAppSiteAssociation = (env: AppLinkEnv) => ({
	applinks: {
		details: [
			{
				appIDs: [IOS_APP_ID[env]],
				components: [
					{
						"#": "no_universal_links",
						exclude: true,
						comment:
							"Matches any URL with a fragment that equals no_universal_links and instructs the system not to open it as a universal link.",
					},
					{ "/": "/subscribe", exclude: true, comment: "Keep premium subscribe on the web." },
					{ "/": "/subscribe/*", exclude: true },
					{ "/": "/login", exclude: true },
					{ "/": "/login/*", exclude: true },
					{ "/": "/api/*", exclude: true },
					{ "/": "/_next/*", exclude: true },
					{ "/": "/assets/*", exclude: true },
					{ "/": "/*", comment: "Event detail share links (/{slug})." },
				],
			},
		],
	},
	webcredentials: {
		apps: [IOS_APP_ID[env]],
	},
})

export const androidAssetLinks = (env: AppLinkEnv) => [
	{
		relation:
			env === "production"
				? ["delegate_permission/common.handle_all_urls", "delegate_permission/common.get_login_creds"]
				: ["delegate_permission/common.handle_all_urls"],
		target: {
			namespace: "android_app",
			package_name: ANDROID_PACKAGE[env],
			sha256_cert_fingerprints: ANDROID_FINGERPRINTS,
		},
	},
]
