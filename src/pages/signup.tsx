import { GetServerSideProps } from "next"
import { ROUTES } from "@Jetzy/configs/routes"

/**
 * Signup is the email + phone → code form now (CEO, 2026-12-02), and it lives on `/login`
 * (`?mode=code` opens it there). The backend creates the account when the email is new.
 *
 * The route stays because `ROUTES.create` is linked from the navbar, the Premium pages and the
 * terms page, and from links already out in the world. `_cb` (and `email`) ride along.
 */
export default function SignupRedirect() {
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
