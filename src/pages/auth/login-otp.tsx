import { GetServerSideProps } from "next"
import { ROUTES } from "@Jetzy/configs/routes"

/**
 * The emailed-code login is no longer a separate page — it opens on `/login` with `?mode=code`
 * (CEO, 2026-12-02).
 * Kept as a redirect for bookmarks and old links; `email` and `_cb` ride along.
 */
export default function LoginOtpRedirect() {
	return null
}

export const getServerSideProps: GetServerSideProps = async (context) => {
	const params = new URLSearchParams({ mode: "code" })
	const { _cb, email } = context.query
	if (typeof _cb === "string" && _cb) params.set("_cb", _cb)
	if (typeof email === "string" && email) params.set("email", email)
	const qs = params.toString()
	return { redirect: { destination: `${ROUTES.login}${qs ? `?${qs}` : ""}`, permanent: false } }
}
