/**
 * Who may manage an event — the ONE definition (2026-12-14). PURE, client-safe (no mongoose).
 *
 * - Owner = `event.ownerId` (the creator). Co-hosts = `event.coHostIds`: every account id, in
 *   `Users` AND `EventUsers`, whose email the owner added (a person's session `_id` comes from
 *   either collection depending on how they sign in, so all of them are stored).
 * - A host (owner or co-host) may do everything on the event EXCEPT delete it and add/remove
 *   co-hosts — those stay owner-or-admin (`canEditCoHosts`). A co-host may remove themselves.
 * - Admins manage every event.
 *
 * Every query feeding these MUST select `coHostIds` (`HOST_FIELDS`): a projection without it
 * fails closed (the co-host is denied), never open.
 *
 * ROLES (2026-12-14): each co-host has a role = a list of MODULES (`HOST_PERMISSIONS`) stored in
 * `event.coHostRoles[{ email, role, permissions }]`, keyed by lowercased email (like
 * `coHostEmails`, so an invite carries its role before the account exists). Module actions use
 * `canHost(event, sessionUser, "<module>")`; `isEventHost` is only the BASE check (open Manage,
 * My Events, discussion badge, chat). A co-host with no role entry gets base access only (fail
 * closed) — existing co-hosts were given `full` by `scripts/backfill-cohost-roles.ts`.
 * Select `coHostRoles` too (`HOST_FIELDS`), or every module check fails closed.
 *
 * Never compare `ownerId` inline any more.
 */

type CoHostRoleEntry = { email?: unknown; role?: unknown; permissions?: unknown }
type HostedEvent = { ownerId?: unknown; coHostIds?: unknown; coHostRoles?: unknown } | null | undefined
/** The signed-in person, as `session.user` carries them. */
export type HostUser = { _id?: unknown; id?: unknown; email?: unknown; role?: unknown } | null | undefined

/** Add to every `.select()` used for a host check. */
export const HOST_FIELDS = "ownerId coHostIds coHostRoles"
/** The same, as a projection object. */
export const HOST_PROJECTION = { ownerId: 1, coHostIds: 1, coHostRoles: 1 } as const

/** The modules a co-host can be given. Order = the order the role editor lists them. */
export const HOST_PERMISSIONS = [
	"details",
	"tickets",
	"guests",
	"approvals",
	"checkIn",
	"messaging",
	"promotion",
	"questions",
	"albums",
	"sales",
] as const
export type HostPermission = (typeof HOST_PERMISSIONS)[number]

export const HOST_PERMISSION_INFO: Record<HostPermission, { label: string; description: string }> = {
	details: { label: "Edit event details", description: "Name, date, location, description, photos, settings — and clone the event." },
	tickets: { label: "Tickets & pricing", description: "Add, edit and remove tickets, prices and capacity." },
	guests: { label: "Guests & bookings", description: "See the guest list and bookings, cancel or edit bookings, waiting list." },
	approvals: { label: "Approvals", description: "Approve, reject and edit booking requests." },
	checkIn: { label: "Check-in", description: "Scan QR codes and check guests in at the door." },
	messaging: { label: "Invites & blasts", description: "Invite guests and send email blasts." },
	promotion: { label: "Referral codes & marketing links", description: "Create and manage referral codes and tracked links." },
	questions: { label: "Custom questions & responses", description: "Edit booking questions and read guests' answers." },
	albums: { label: "Albums & photo requests", description: "Create and edit photo albums, handle photo requests." },
	sales: { label: "Sales & revenue", description: "Tickets sold, revenue and event analytics." },
}

export type CoHostRoleKey = "full" | "manager" | "door" | "marketer" | "custom"

export const CO_HOST_PRESETS: Record<Exclude<CoHostRoleKey, "custom">, readonly HostPermission[]> = {
	full: HOST_PERMISSIONS,
	manager: HOST_PERMISSIONS.filter((p) => p !== "sales"),
	door: ["checkIn"],
	marketer: ["messaging", "promotion", "sales"],
}

export const CO_HOST_ROLE_LABELS: Record<CoHostRoleKey, string> = {
	full: "Full access",
	manager: "Event manager",
	door: "Door staff",
	marketer: "Marketer",
	custom: "Custom",
}

export const DEFAULT_CO_HOST_ROLE: CoHostRoleKey = "full"

const isPermission = (v: unknown): v is HostPermission => typeof v === "string" && (HOST_PERMISSIONS as readonly string[]).includes(v)

/** The preset a permission list matches exactly, else "custom". */
export function roleForPermissions(permissions: readonly HostPermission[]): CoHostRoleKey {
	const set = new Set(permissions)
	for (const [key, list] of Object.entries(CO_HOST_PRESETS) as [Exclude<CoHostRoleKey, "custom">, readonly HostPermission[]][]) {
		if (list.length === set.size && list.every((p) => set.has(p))) return key
	}
	return "custom"
}

/**
 * Validates a role coming from a client: a preset key expands to its modules; "custom" takes the
 * given list (unknown keys refused). The stored `role` always agrees with `permissions`.
 */
export function normalizeCoHostRole(input: { role?: unknown; permissions?: unknown } | null | undefined):
	| { role: CoHostRoleKey; permissions: HostPermission[] }
	| { error: string } {
	const role = input?.role == null || input.role === "" ? DEFAULT_CO_HOST_ROLE : String(input.role)
	if (role !== "custom") {
		if (!(role in CO_HOST_PRESETS)) return { error: "Unknown role." }
		return { role: role as CoHostRoleKey, permissions: [...CO_HOST_PRESETS[role as Exclude<CoHostRoleKey, "custom">]] }
	}
	const raw = input?.permissions
	if (!Array.isArray(raw)) return { error: "Choose what this co-host can access." }
	if (raw.some((p) => !isPermission(p))) return { error: "Unknown access option." }
	const permissions = HOST_PERMISSIONS.filter((p) => raw.includes(p))
	if (!permissions.length) return { error: "Give this co-host access to at least one area." }
	return { role: roleForPermissions(permissions), permissions }
}

const normEmail = (v: unknown): string => String(v ?? "").trim().toLowerCase()

/** This email's role entry on the event, if any. */
export function coHostRoleEntry(event: HostedEvent, email: unknown): { role: CoHostRoleKey; permissions: HostPermission[] } | null {
	const key = normEmail(email)
	const list = event?.coHostRoles
	if (!key || !Array.isArray(list)) return null
	const entry = (list as CoHostRoleEntry[]).find((r) => normEmail(r?.email) === key)
	if (!entry) return null
	const permissions = Array.isArray(entry.permissions) ? HOST_PERMISSIONS.filter((p) => (entry.permissions as unknown[]).includes(p)) : []
	const role = typeof entry.role === "string" && entry.role in CO_HOST_ROLE_LABELS ? (entry.role as CoHostRoleKey) : roleForPermissions(permissions)
	return { role, permissions }
}

export const MAX_CO_HOSTS = 10

const idOf = (v: unknown): string => (v == null ? "" : String((v as any)?._id ?? v))

export const isAdminRole = (role: unknown): boolean => role === "admin" || role === "super admin"

export function isEventOwner(event: HostedEvent, userId: unknown): boolean {
	const uid = idOf(userId)
	return !!uid && !!event?.ownerId && idOf(event.ownerId) === uid
}

export function isEventCoHost(event: HostedEvent, userId: unknown): boolean {
	const uid = idOf(userId)
	const ids = event?.coHostIds
	return !!uid && Array.isArray(ids) && ids.some((id) => idOf(id) === uid)
}

/** Owner or co-host. */
export function isEventHost(event: HostedEvent, userId: unknown): boolean {
	return isEventOwner(event, userId) || isEventCoHost(event, userId)
}

/** Admin, owner or co-host — the check almost every host tool uses. */
export function canManageEvent(event: HostedEvent, userId: unknown, role: unknown): boolean {
	return isAdminRole(role) || isEventHost(event, userId)
}

/** Admin or owner — deleting the event, adding/removing co-hosts. */
export function canEditCoHosts(event: HostedEvent, userId: unknown, role: unknown): boolean {
	return isAdminRole(role) || isEventOwner(event, userId)
}

/**
 * Events this user hosts (owns or co-hosts) — for "My Events"-style lists.
 *
 * Wrapped in `$and` on purpose: callers SPREAD it next to a search filter that is itself a
 * top-level `$or` — a bare `$or` here would be overwritten by the search and drop the owner
 * scoping (a host searching would see everyone's events). Don't spread two of these into one
 * object, and don't spread it beside another `$and`.
 */
export function hostedByFilter(userId: unknown) {
	const uid = idOf(userId)
	return { $and: [{ $or: [{ ownerId: uid }, { coHostIds: uid }] }] }
}

/**
 * Events this user owns, or co-hosts WITH this module (or any of these modules) — for
 * module-scoped lists (e.g. the referral / journey analytics, which need "sales"; the Bookings
 * list, which needs "guests" or "approvals"). Same `$and` wrapping as `hostedByFilter`.
 */
export function hostedWithPermissionFilter(user: HostUser, perm: HostPermission | readonly HostPermission[]) {
	const uid = idOf(user ? (user as any)._id ?? (user as any).id : "")
	const email = String(user?.email ?? "").trim().toLowerCase()
	return {
		$and: [
			{
				$or: [
					{ ownerId: uid },
					{ coHostIds: uid, coHostRoles: { $elemMatch: { email, permissions: Array.isArray(perm) ? { $in: [...perm] } : perm } } },
				],
			},
		],
	}
}

/** `coHostIds` as plain strings, for page props (never ship ObjectIds). */
export const coHostIdStrings = (event: HostedEvent): string[] =>
	Array.isArray(event?.coHostIds) ? event!.coHostIds.map((id) => idOf(id)).filter(Boolean) : []

const userIdOf = (user: HostUser) => (user ? (user as any)._id ?? (user as any).id : undefined)

/**
 * What this person may do on the event: "all" (admin / owner), a module list (co-host — empty when
 * they have no role entry: base access only), or null (not a host at all).
 */
export function hostPermissions(event: HostedEvent, user: HostUser): "all" | HostPermission[] | null {
	if (isAdminRole(user?.role)) return "all"
	const uid = userIdOf(user)
	if (isEventOwner(event, uid)) return "all"
	if (!isEventCoHost(event, uid)) return null
	return coHostRoleEntry(event, user?.email)?.permissions ?? []
}

/** May this person use (any of) these module(s) on the event? Admin and owner always may. */
export function canHost(event: HostedEvent, user: HostUser, perm: HostPermission | readonly HostPermission[]): boolean {
	const granted = hostPermissions(event, user)
	if (granted === "all") return true
	if (!granted) return false
	const wanted = Array.isArray(perm) ? perm : [perm]
	return wanted.some((p) => granted.includes(p as HostPermission))
}

/** Same as `canHost`, for a permission list already resolved (client components). */
export const hasHostPermission = (granted: "all" | readonly HostPermission[] | null | undefined, perm: HostPermission): boolean =>
	granted === "all" || (Array.isArray(granted) && granted.includes(perm))
