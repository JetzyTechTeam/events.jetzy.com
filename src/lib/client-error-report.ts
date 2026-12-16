/**
 * Sends a browser-side crash to `/api/client-errors`, which writes it to the Vercel runtime
 * log as `[client-crash] …`. Vercel only sees the server, so without this a crash on a
 * guest's phone ("Application error: a client-side exception") leaves no trace at all.
 *
 * Browser-only and dependency-free. Never throws — a broken reporter must not add a second
 * crash on top of the first.
 */

export type ClientErrorKind = "render" | "window-error" | "chunk-load"

const MAX_REPORTS_PER_PAGE = 5
const sent = new Set<string>()

/** A code file the page needed didn't download — weak signal, or a tab older than the deploy. */
export function isChunkLoadError(error: unknown): boolean {
	const e = error as { name?: string; message?: string } | null
	if (!e) return false
	if (e.name === "ChunkLoadError") return true
	return /Loading (CSS )?chunk [\w-]+ failed|Failed to fetch dynamically imported module|Importing a module script failed|error loading dynamically imported module/i.test(
		String(e.message || ""),
	)
}

/** Browser noise that says nothing about our code. */
function isNoise(message: string): boolean {
	return /^Script error\.?$|ResizeObserver loop|^Load failed$|^Failed to fetch$|NetworkError when attempting to fetch/i.test(message)
}

let globalInstalled = false

/**
 * Window-level listeners, installed once when `_app` loads — BEFORE React renders — so a crash
 * anywhere is reported, even one that takes the whole React tree down with it.
 * Errors outside rendering (event handlers, timers) don't blank the page but are worth knowing;
 * promise rejections are mostly network noise, so only a failed code download counts.
 */
export function installGlobalErrorReporting() {
	if (globalInstalled || typeof window === "undefined") return
	globalInstalled = true
	window.addEventListener("error", (event: ErrorEvent) => {
		reportClientError("window-error", event.error || { message: event.message, stack: `${event.filename}:${event.lineno}:${event.colno}` })
	})
	window.addEventListener("unhandledrejection", (event: PromiseRejectionEvent) => {
		if (isChunkLoadError(event.reason)) reportClientError("chunk-load", event.reason)
	})
}

export function reportClientError(kind: ClientErrorKind, error: unknown, extra?: { componentStack?: string | null }) {
	try {
		if (typeof window === "undefined") return
		const e = (error ?? {}) as { name?: string; message?: string; stack?: string }
		const message = String(e.message || error || "Unknown error").slice(0, 500)
		if (kind === "window-error" && isNoise(message)) return

		const dedupeKey = `${kind}|${message}`
		if (sent.has(dedupeKey) || sent.size >= MAX_REPORTS_PER_PAGE) return
		sent.add(dedupeKey)

		const body = JSON.stringify({
			kind,
			name: String(e.name || "Error").slice(0, 100),
			message,
			stack: String(e.stack || "").slice(0, 3000),
			componentStack: String(extra?.componentStack || "").slice(0, 2000),
			url: window.location.pathname + window.location.search,
			referrer: document.referrer ? document.referrer.slice(0, 300) : "",
			viewport: `${window.innerWidth}x${window.innerHeight}`,
		})

		// sendBeacon survives the page reloading or closing straight after the crash.
		const beaconed = typeof navigator !== "undefined" && typeof navigator.sendBeacon === "function"
			&& navigator.sendBeacon("/api/client-errors", new Blob([body], { type: "application/json" }))
		if (!beaconed) {
			fetch("/api/client-errors", { method: "POST", headers: { "Content-Type": "application/json" }, body }).catch(() => {})
		}
	} catch {
		// Reporting is best effort.
	}
}
