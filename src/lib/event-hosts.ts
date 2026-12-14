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
 * Never compare `ownerId` inline any more.
 */

type HostedEvent = { ownerId?: unknown; coHostIds?: unknown } | null | undefined

/** Add to every `.select()` used for a host check. */
export const HOST_FIELDS = "ownerId coHostIds"
/** The same, as a projection object. */
export const HOST_PROJECTION = { ownerId: 1, coHostIds: 1 } as const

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

/** `coHostIds` as plain strings, for page props (never ship ObjectIds). */
export const coHostIdStrings = (event: HostedEvent): string[] =>
	Array.isArray(event?.coHostIds) ? event!.coHostIds.map((id) => idOf(id)).filter(Boolean) : []
