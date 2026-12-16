import React from "react"
import { isChunkLoadError, reportClientError } from "@/lib/client-error-report"

/**
 * Catches a crash while a page renders. Without it Next shows a blank "Application error:
 * a client-side exception has occurred" with no way out, and nothing reaches our logs.
 *
 * - Every crash is reported (`[client-crash]` in the Vercel logs).
 * - A code file that failed to download (weak signal, or a tab older than the deploy) gets ONE
 *   automatic reload — that's nearly always the whole fix. A second failure within a minute
 *   shows the screen instead of looping.
 * - Anything else shows "Something went wrong" with Reload / Go to events.
 *
 * The fallback uses plain inline styles on purpose: it must still render if the crash came
 * from a provider or the theme.
 */

const RELOAD_KEY = "jetzy:crash-reload-at"
const RELOAD_WINDOW_MS = 60_000

type Props = { children: React.ReactNode; resetKey?: string }
type State = { error: Error | null; reloading: boolean }

function reloadedRecently(): boolean {
	try {
		const at = Number(sessionStorage.getItem(RELOAD_KEY) || 0)
		return !!at && Date.now() - at < RELOAD_WINDOW_MS
	} catch {
		return true // no storage → never auto-reload, so we can't loop
	}
}

function markReload() {
	try {
		sessionStorage.setItem(RELOAD_KEY, String(Date.now()))
	} catch {}
}

export default class AppErrorBoundary extends React.Component<Props, State> {
	state: State = { error: null, reloading: false }

	static getDerivedStateFromError(error: Error): Partial<State> {
		return { error }
	}

	componentDidCatch(error: Error, info: React.ErrorInfo) {
		const chunk = isChunkLoadError(error)
		reportClientError(chunk ? "chunk-load" : "render", error, { componentStack: info?.componentStack })
		if (chunk && !reloadedRecently()) {
			markReload()
			this.setState({ reloading: true })
			window.location.reload()
		}
	}

	componentDidMount() {
		window.addEventListener("error", this.onWindowError)
		window.addEventListener("unhandledrejection", this.onRejection)
	}

	componentWillUnmount() {
		window.removeEventListener("error", this.onWindowError)
		window.removeEventListener("unhandledrejection", this.onRejection)
	}

	componentDidUpdate(prev: Props) {
		// Navigating to another page clears the crash screen.
		if (this.state.error && prev.resetKey !== this.props.resetKey) {
			this.setState({ error: null, reloading: false })
		}
	}

	// Errors outside rendering (event handlers, timers) don't blank the page, but are worth
	// knowing about. Promise rejections are mostly network noise — only a failed code file counts.
	onWindowError = (event: ErrorEvent) => {
		reportClientError("window-error", event.error || { message: event.message, stack: `${event.filename}:${event.lineno}:${event.colno}` })
	}

	onRejection = (event: PromiseRejectionEvent) => {
		if (isChunkLoadError(event.reason)) reportClientError("chunk-load", event.reason)
	}

	render() {
		if (!this.state.error) return this.props.children
		if (this.state.reloading) return <div style={{ minHeight: "100vh", background: "#0B0B0B" }} />

		const button: React.CSSProperties = {
			display: "inline-block",
			padding: "12px 28px",
			borderRadius: 999,
			fontSize: 15,
			fontWeight: 700,
			cursor: "pointer",
			textDecoration: "none",
			border: "none",
		}
		return (
			<div
				role="alert"
				style={{
					minHeight: "100vh",
					background: "#0B0B0B",
					color: "#FFFFFF",
					display: "flex",
					alignItems: "center",
					justifyContent: "center",
					padding: 24,
					fontFamily: "-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif",
					textAlign: "center",
				}}
			>
				<div style={{ maxWidth: 380 }}>
					<div style={{ fontSize: 40, marginBottom: 12 }} aria-hidden>
						⚠️
					</div>
					<h1 style={{ fontSize: 22, fontWeight: 700, margin: "0 0 8px" }}>Something went wrong</h1>
					<p style={{ fontSize: 15, color: "#A0A0A0", margin: "0 0 24px", lineHeight: 1.5 }}>
						This page didn&apos;t load properly. Reloading usually fixes it — if it keeps happening, check your connection
						and try again.
					</p>
					<div style={{ display: "flex", gap: 12, justifyContent: "center", flexWrap: "wrap" }}>
						<button type="button" onClick={() => window.location.reload()} style={{ ...button, background: "#F79432", color: "#000000" }}>
							Reload page
						</button>
						{/* A plain link on purpose: after a crash, a full page load is the safe way out. */}
						{/* eslint-disable-next-line @next/next/no-html-link-for-pages */}
						<a href="/" style={{ ...button, background: "transparent", color: "#FFFFFF", border: "1px solid #444" }}>
							Go to events
						</a>
					</div>
				</div>
			</div>
		)
	}
}
