# Project Knowledge — events-jetzy-com

> Comprehensive codebase snapshot. Read this instead of re-reading source files.
> **Keep updated** after any feature, API, model, or significant refactor.

> **Mobile contracts (repo root).** The mobile back-end builds its own APIs on the same database and
> Stripe account and implements from these: **`BOOKING_FLOW.md`** — the complete booking flow
> (checkout session shapes, fulfilment, approvals and partial capture, editing requests and
> bookings, cancellation, waiting list, check-in, emails, admin vs host permissions, helper code
> verified identical to `src/lib/booking-*.ts`); `TICKET_SCHEMA.md` — ticket fields and capacity
> (its §12–13 are superseded by `BOOKING_FLOW.md`); `ALBUM_API.md`; `MEDIA_CONTRACT.md`. Update
> `BOOKING_FLOW.md` in the same commit as any booking behaviour change.

---

## Stack

- Next.js 14 (pages router), TypeScript 5
- MongoDB 6 + Mongoose 8
- Redux Toolkit 2 + React Query (tanstack v5)
- NextAuth.js 4 (JWT strategy)
- Stripe 15
- Firebase + Firebase-Admin
- SendGrid (email)
- File storage: EdgeStore, Vercel Blob, Cloudinary, AWS S3
- UI: Chakra UI 2, Tailwind CSS, Ant Design
- Forms: Formik + Yup/Zod
- QR: qrcode, jsqr, Tesseract.js (OCR)
- Date: dayjs, moment-timezone, Luxon

---

## Directory Layout

```
src/
  actions/       server actions (create-user, get-public-user, send-email, send-update-email, event-participants, create-admin-actions/)
  assets/        static assets
  components/    React components — see Components section
  configs/       database.ts, firebase.ts, firebase-admin.ts, routes.ts, api/
  contexts/      AnalyticsContext.tsx
  hooks/         useAnalytics.ts, useShare.ts, useSignup.ts
  lib/           see Lib section
  middleware.ts  CORS only (matches /api/* routes; dev: allow-all, prod: no-op)
  models/        see Models section
  pages/         Next.js pages router — see Pages section
  redux/         stores.ts + reducers/
  scripts/       utility scripts
  services/      API service layer — see Services section
  styles/        globals.scss, mixins.scss
  types/         const.ts, form.ts, authOpts.ts, discussion.ts, http.ts, layout.ts, redux.ts, response.ts
  utils/
```

---

## Models

### `src/models/events/index.ts` — IEvent
Fields: slug (unique), name, privacy (public/private/group), status (draft/published), startsOn, endsOn, timezone, location, venueName, coordinates (long/lat/placeId), locationDisclosedAfterBooking, desc, images[], videos[], capacity, requireApproval, showParticipants, tickets[] (IEventTicket), questions[] (ICustomQuestion), datePoll (IDatePoll), host (name/email/phone), ownerId, feedbackFormUrl, thankYouEmailSentAt, benefits, isDeleted

- `tickets[].quantity` — **per-ticket capacity. No default**: `undefined` = unlimited, `0` = closed. Resolve with `ticketQuantityLimit()` from `src/lib/ticket-quantity.ts`, never raw. See "Feature: Per-ticket capacity".
- `capacity` — event-wide ceiling, **legacy**. No host-facing input any more, but a stored non-zero value is still enforced on top of the per-ticket limits. `0` = unlimited (the opposite of `tickets[].quantity`).

### `src/models/events/types.ts` — type definitions
IEvent, IEventTicket, ICustomQuestion, IDatePoll, IDatePollOption, IBookings, IEventTracker, IReferralCode

### `src/models/events/bookings.ts` — IBookings
Fields: bookingRef (unique), eventId, bookerUserId?, tickets[], status (pending/approved/confirmed/cancelled/rejected/failed/refunded), customerName, customerEmail, customerPhone, subTotal, tax, total, referralCode, discountAmount, customAnswers[], payment{}, **cancelledAt?**, **cancelledBy?** (`guest|host|admin`, no defaults), **ticketsEditedAt?**, **ticketsEditedBy?** (`host|admin`), **ticketsEditHistory?** (all no defaults)

- `status` also carries values this repo never writes — **`checked_in` is live in production** (written by the mobile app / admin portal against the shared collection). Never treat `BookingStatus` as an exhaustive allowlist; classify by exclusion (`!isPending && !isCancelled`) instead.
- `status: "refunded"` has **never been written** — see "No refunds" below.
- `customerEmail` has **no `lowercase: true`** — always match it case-insensitively via `src/lib/booking-identity.ts`.

### `src/models/events/referral-codes.ts` — IReferralCode
Fields: eventId, code (unique, uppercase), discountPercentage (0-100), commissionPercentage (0-100), isActive, usageCount, maxUses, createdBy, isDeleted

### `src/models/events/blast.ts` — IBlast
Blast email history (Luma-style Blasts tab). Fields: eventId, subject, message, targetType (all/bookings/invitations), status, emailType (custom/availability), recipientCount, succeededCount, failedCount, sentBy, sentFromName, sentReplyTo, recipients[], attachments[], extraRecipients[] (typed "To" addresses, no default), sentAt, isDeleted. Created automatically by `/api/send-blast` after a successful send.

### `src/models/events/albums.ts` — IEventAlbum
Fields: eventId, title, description, media[] (`{url, type:'image'|'video'}`), createdBy, isDeleted. Collection `event-albums`. Multiple named albums per event.

### `src/models/events/album-access.ts` — IAlbumAccess
Fields: eventId, albumId, userId (optional), viewerEmail, viewerName, action (`'login'|'signup'`), **verified** (optional), **identifiedAt** (optional — when they signed in / signed up / passed the code, which is NOT `createdAt`; that is when they opened the album). Collection `event-album-access`. **Unique index `{albumId,viewerEmail}`** — one row per (album,person); doubles as the notify-email dedupe guard AND the album-analytics source. Email is the key because a session `_id` can come from `event-users` while the guest gate maps to `users`. Old `{albumId,userId}` index must be dropped — see `scripts/migrate-album-access-index.ts`.

### `src/models/events/album-interest.ts` — IAlbumInterest
Fields: eventId, email, name, userId (optional), interests[], customInterests[], customInterest (legacy single), optOut, **verified** (optional). Collection `event-album-interests`. **Unique index `{eventId,email}`** — one row per person per event, upserted on re-entry. Written by `guest-access` and `my-interests`; read by `GET …/albums/interests` for the Albums analytics tab.

### `src/models/events/album-verification.ts` — IAlbumVerification
Fields: eventId, email, code (6 digits), expiresAt, attempts, lastSentAt. Collection `event-album-verifications`. Pending email-verification codes for the album gate; a used code is deleted, so it works exactly once. Index `{eventId,email}` is **non-unique on purpose** and is built by `scripts/create-album-verification-index.ts` (`autoIndex: false`) — both call sites read the newest row by `createdAt`, so a duplicate is harmless while a failed unique build would lock people out.

### `src/models/events/album-view.ts` — IAlbumView
Fields: eventId, albumId, anonId, sessionId, views, landedAt, gateShownAt, codeSentAt, identifiedAt, viewerEmail. Collection `event-album-views`. One row per person per album, recording the album-page landing **before** anyone is identified — `AlbumAccess` only exists once they are through the gate, so without this everyone who left at the name+email dialog was invisible. Stage timestamps use `$min` (earliest wins); `views` is incremented. Indexes `{albumId, anonId}` and `{eventId, createdAt:-1}` built by `scripts/create-album-view-index.ts`, **non-unique** — a duplicate from an upsert race costs a slightly high `views` sum, while a failed unique build would throw 11000 during a page visit.

### `src/models/events/album-photo-request.ts` — IAlbumPhotoRequest
Fields: eventId, albumId, mediaUrl, mediaType, userId?, requesterEmail, requesterName, verified, status (`pending`/`handled`), handledAt, handledBy. Collection `event-album-photo-requests`. One row per person per photo asking for the unwatermarked original. Index `{eventId, createdAt:-1}` built by `scripts/create-album-photo-request-index.ts` (`autoIndex: false`), **non-unique on purpose** — asking again after being ignored is legitimate, and a failed unique build would throw 11000 at a visitor.

### `src/models/events/album-tags.ts` — IAlbumTag
Fields: eventId, albumId, mediaUrl, personEmail, personName, taggedByEmail, taggedByName, notifiedAt. Collection `event-album-tags`. **Never return a row raw** — GET goes through `tagForViewer` (`src/lib/album-tag-visibility.ts`): non-hosts get `personEmail` masked, no `taggedByEmail`, and `isMe`/`addedByMe`/`canRemove` (the × renders only on `canRemove`). Index `{albumId,mediaUrl,personEmail}` is a **plain lookup index, not unique** — tagging is unrestricted, so the same person can be tagged repeatedly on one photo and is emailed each time. (Was unique in an earlier build; `scripts/migrate-album-tags-index.ts` drops it.)

### `src/models/events/discussion-posts.ts` — IDiscussionPost
Fields: eventId, userId, title, content, images[], attachments[], isPinned, isLocked, tags[], reactions (like/helpful arrays), viewCount, viewedBy[], commentCount, lastActivityAt, isReported

### `src/models/checkIn.ts` — ICheckIn
Fields: bookingId, eventId, bookingRef, customerEmail, customerName, totalTickets, checkedInCount, checkInHistory[], firstCheckInAt, lastCheckInAt, isFullyCheckedIn

### `src/models/eventGuest.ts` — IEventGuest
Fields: eventId, bookingId, checkInId, bookingEmail, guestName, guestEmail, guestPhone, checkedInAt, checkedInBy

### `src/models/userModal.ts` — User
Fields: firstName, lastName, email (unique), password, role (user/admin), image, authProvider, firebaseUid, isBlocked, emailBounced, passwordResetToken, passwordResetTokenExpiresAt, acceptedTerms, acceptedTermsAt

### `src/models/waitingList.ts` — IWaitingList
Fields: eventId, firstName, lastName, email, phone, tickets[] (ticketId/quantity/name/price), status (waiting/notified/converted)

### `src/models/interestV2.ts` — InterestI
Fields: name, type (public/private), description, image, createdBy, status (active/pending/deleted), dataType (group/activity), location (description/lat/lng), startDate, endDate, price, capacity, interests[], eventId

### `src/models/analytics/` (9 models)
user-session.ts (IUserSession): sessionId, userId, anonId, startTime, endTime, duration, pageCount, isLoggedIn, deviceType, browserType, referrer, entryPage, exitPage, userAgent, ipAddress
page-view.ts, user-action.ts, event-interaction.ts, user-journey.ts (also has anonId), index.ts
web-click.ts (IWebClick) → collection `analytics_web_clicks` — generic click tracking with x/y, element semantics, rage/dead-click flags, optional eventId
web-scroll.ts (IWebScroll) → collection `analytics_web_scroll` — scroll depth per (sessionId, page) with milestones [25,50,75,100]
web-form.ts (IWebForm) → collection `analytics_web_forms` — form focus/submit, never stores field values
Full schema reference + cross-portal query recipes in `ANALYTICS_SCHEMA.md`.

### Other models
events/discussion-comments.ts, events/comments.ts, events/event-invitations.ts, events/event-tracker.ts, events/event-traffic.ts, eventTicketsModel.ts, eventUsersModal.ts, messages.ts, transactionModel.ts

---

## Auth & Authorization

### Auth Flow (`src/pages/api/auth/[...nextauth].ts`)
- JWT strategy, CredentialsProvider
- Accepts: email+password, magicToken, Firebase ID token
- Tries EventUsers collection first, then Users collection
- Blocks: `emailBounced: true` → ERROR: "EMAIL_BOUNCED"; `isBlocked: true` → ERROR: "ACCOUNT_BLOCKED"
- JIT sync with external API at `NEXT_PUBLIC_EXTERNAL_API_BASE_URL/api/v1/accounts/authorize` (8s timeout)
- Session user shape:
  ```ts
  {
    _id: string, id: string, name: string, fullName: string,
    email: string, role: string, accessToken?: string,
    isBlocked: boolean, emailBounced: boolean,
    requiresVerification: boolean, image?: string
  }
  ```

### Auth Guards (`src/lib/authSession.ts`)
- `authorizedOnly(context)` → `{ props: { session } }` or `{ redirect }` — use `if ('redirect' in authResult) return authResult`
- `adminOnly(context)` → redirects non-admins to ROUTES.home
- `unauthorizedOnly(context)` → redirects authed users (admin→dashboard, user→home)
- `isAuthorized(context)` → boolean

### Host Check (owner OR co-host, by ROLE module) — `src/lib/event-hosts.ts` (2026-12-14)
Never compare `ownerId` inline. A host tool asks for its MODULE with `canHost` (admin + owner
always pass; a co-host only with that module in their role). Select `HOST_FIELDS`
(`ownerId coHostIds coHostRoles`) — `coHostRoles` and `coHostEmails` are `select: false`, so a
full-document load needs `.select("+coHostRoles")`, and a projection without it fails CLOSED.
```ts
import { canHost, HOST_FIELDS } from "@/lib/event-hosts"
const event = await Events.findById(eventId).select(`_id ${HOST_FIELDS}`).lean()
if (!canHost(event, (session as any)?.user, "checkIn")) {
  return sendResponse(res, null, "Forbidden.", false, ResCode.FORBIDDEN)
}
```
- Modules (`HOST_PERMISSIONS`): `details`, `tickets`, `guests`, `approvals`, `checkIn`,
  `messaging`, `promotion`, `questions`, `albums`, `sales`. `isEventHost` = BASE access only
  (open Manage, My Events, discussion badge, chat).
- `canManageEvent(event, userId, role)` = admin || owner || co-host. `canEditCoHosts` = admin ||
  owner (delete event, add/remove co-hosts). Lists: `{ isDeleted: false, ...hostedByFilter(userId),
  ...searchFilter }` — it's `$and`-wrapped so a search `$or` can't overwrite it.
- Owner-only on purpose: `api/events/[eventId]/delete.ts`, `api/events/[eventId]/co-hosts.ts` writes.

## Feature: Event co-hosts (2026-12-14)
- **Roles (2026-12-14).** `Events.coHostRoles?: [{ email, role, permissions[] }]` (`select: false`,
  no default), keyed by lowercased email like `coHostEmails`. Presets (`CO_HOST_PRESETS`): Full
  access (all 10), Event manager (all but `sales`), Door staff (`checkIn`), Marketer (`messaging`,
  `promotion`, `sales`), Custom. A co-host with NO entry = base access only ("View only") — fail
  closed; pre-roles co-hosts got `full` from `scripts/backfill-cohost-roles.ts` (run per DB).
  Module → routes: details = update/details/draft-revision/clone/feedback link (update.ts keeps
  stored tickets + isPaid without `tickets`); tickets = tickets routes + console tickets page;
  guests = bookings cancel/delete/update-tickets, waiting list, guests lists, console bookings;
  approvals = approve/reject/update-request; checkIn = check-in/*; messaging = invites, blasts,
  thank-you, Jetzy-user search/invite; promotion = referral codes + marketing links; questions =
  update-questions; albums = albums/** (album page decides `canManageAlbum` server-side); sales =
  analytics/* (lists via `hostedWithPermissionFilter`). `get-bookings` / `event-bookings` accept any
  of guests/approvals/questions/sales/details/tickets.
  UI: Manage gSSP returns `hostPermissions`; tabs filter through `SECTION_PERMISSION`
  (manageSections.ts); Overview is read-only without `details` (tickets-only saves via PATCH
  tickets, button "Save tickets"); quick actions / stats gated; `[slug].tsx` passes a co-host's
  modules to `HostedEvents` (`hostCan`). Co-hosts panel: role picker on add, "Change role" (PATCH
  `co-hosts`), a co-host sees "What you can do". My Events chip "CO-HOST · <role>". The co-host
  email names the role and its modules. Roles are never shipped in event JSON.
- **"Hosted By" on the event page (2026-12-15).** Above Description: owner first, then the co-hosts
  (name + profile photo, initial if none; pending invites skipped; one entry per email). Built
  server-side by `publicEventHosts(event)` (`src/lib/event-hosts-server.ts`) in `[slug].tsx` gSSP →
  `HostedEvents` `hostedBy` prop — no emails/ids reach the page. No owner → legacy `host.name`, else
  hidden. `Events.hideCoHosts?: boolean` (no default; absent = shown) = owner lists only themselves;
  set by `PATCH co-hosts { hideCoHosts }` (owner/admin), switch "Show co-hosts on the event page" in
  the Co-hosts panel. Pencil (owner/admin) → `manage?tab=co-hosts`. Access is unaffected.
- `Events.coHostIds?: ObjectId[]` (no default; absent = none; shared collection, mobile ignores
  it). Holds EVERY account id (`Users` + `EventUsers`) with the co-host's email — the session `_id`
  comes from either collection depending on the sign-in path. Index:
  `scripts/create-event-cohost-index.ts` (`{ coHostIds: 1 }`, `{ coHostEmails: 1 }`).
- `Events.coHostEmails?: string[]` (lowercased, no default) — every email the owner added, with or
  without an account. **Invites:** an email with no Jetzy account is stored here only; signing in
  with it adds that account's id to `coHostIds` (`claimCoHostInvites` in
  `src/lib/event-hosts-server.ts`, awaited in the NextAuth `jwt` callback on EVERY sign-in, so a
  later second account under the same email joins too). The co-hosts GET also claims an invite
  whose email has since got an account (signed up in the mobile app). Host checks read only
  `coHostIds`. Removing a co-host pulls BOTH fields, or the next sign-in re-adds them.
- A co-host may do everything the owner can (edit, tickets, referral codes, marketing links,
  blasts, approvals, check-in, waiting list, albums, analytics, discussion host badge, chat
  posting, clone) EXCEPT delete the event and add/remove co-hosts. Max 10 (`MAX_CO_HOSTS`).
- API `api/events/[eventId]/co-hosts.ts`: GET (any host/admin) → `{ owner, coHosts[{email,name,isYou,pending?}],
  canEdit, isCoHost, max }`; POST `{ email }` (owner/admin) — ANY email; refuses the owner's email;
  emails them (`sendCoHostAdded`, transactional; `hasAccount: false` → "invited to co-host" with a
  `/login?email=…&_cb=<manage>` link — the code step creates the account); max 10 counts invites
  too. DELETE `{ email }` — owner/admin, or the co-host themselves ("Leave"); on an invite it is
  "Cancel invite".
- UI: Manage Event → **Co-hosts** tab (LAST in `manageSections`, deep link `?tab=co-hosts`),
  `src/components/console/manage/CoHostsPanel.tsx`. Delete Event menu item hidden for a co-host
  (`canDeleteEvent` prop). My Events lists co-hosted events with a **CO-HOST** chip
  (`isCoHost` stamped in gSSP).
- Booking / approval notification emails still go to the OWNER only; blast sender identity stays
  the owner's.

### Roles (`src/types/const.ts`)
- `Roles.USER` = `"user"`, `Roles.ADMIN` = `"admin"`
- Super admin string = `"super admin"` (not in enum, hardcoded)

---

## API Route Map

### Events
| Method | Route | Access |
|--------|-------|--------|
| POST | `/api/events/create` | authenticated (sets ownerId) |
| GET | `/api/events` | public, no auth, no draft |
| GET | `/api/events/list` | list |
| GET | `/api/events/[eventId]` | get event details |
| PUT | `/api/events/[eventId]/update` | admin OR owner |
| DELETE | `/api/events/[eventId]/delete` | admin OR owner |
| POST | `/api/events/[eventId]/clone` | admin OR owner — duplicates event as draft, new slug + fresh stripe prices, resets poll votes, no bookings |
| GET | `/api/events/[eventId]/event-bookings` | event bookings |
| GET | `/api/events/[eventId]/participants` | participants |
| GET | `/api/events/[eventId]/totals` | totals |
| GET | `/api/events/[eventId]/availability` | **public** — spots left per ticket + event-wide. Counts only, no PII, `no-store`. |
| GET/POST | `/api/events/[eventId]/referral-codes` | admin OR owner |
| PUT/DELETE | `/api/events/[eventId]/referral-codes/[codeId]` | admin OR owner |
| GET | `/api/events/[eventId]/referral-codes/[codeId]/stats` | admin OR owner |
| POST | `/api/events/[eventId]/referral-codes/validate` | public |
| GET/POST | `/api/events/[eventId]/poll` | date poll |
| POST | `/api/events/[eventId]/poll/vote` | vote on poll |
| PUT | `/api/events/[eventId]/tickets/[ticketId]/update` | ticket mgmt |
| DELETE | `/api/events/[eventId]/tickets/[ticketId]/delete` | ticket mgmt |
| POST | `/api/events/admin/update-questions` | admin OR owner |
| POST | `/api/events/admin/update-feedback-link` | admin OR owner |
| POST | `/api/events/admin/send-thank-you` | admin OR owner |
| GET | `/api/events/guests` | get guests (admin OR owner) |
| GET | `/api/events/[eventId]/albums` | any identified viewer (session OR name+email guest cookie) |
| POST | `/api/events/[eventId]/albums` | admin OR owner (create) |
| PUT/DELETE | `/api/events/[eventId]/albums/[albumId]` | admin OR owner |
| POST | `/api/events/[eventId]/albums/send-code` | public — emails a 6-digit code to the typed address; creates nothing |
| POST | `/api/events/[eventId]/albums/guest-access` | public — `{name,email,code}`, matches or auto-creates account, sets `album_guest` cookie |
| GET | `/api/events/[eventId]/albums/participants` | admin OR owner — attendee suggestions for tagging (empty for others by design) |
| POST | `/api/events/[eventId]/albums/[albumId]/access` | any viewer — records access + notify email (once per person/album) |
| GET/POST | `/api/events/[eventId]/albums/[albumId]/tags` | GET any viewer (emails MASKED unless admin/owner or your own — `album-tag-visibility.ts`); POST signed-in only, guest cookie refused (emails the tagged person) |
| DELETE | `/api/events/[eventId]/albums/[albumId]/tags/[tagId]` | tagger, tagged person, or admin/owner |
| POST | `/api/events/[eventId]/albums/[albumId]/publish` | admin OR owner — emails all attendees; `{resend:true}` required to re-send |
| GET | `/api/events/[eventId]/albums/access-log` | admin OR owner — per-viewer access log (name/email/action/date) for the Albums analytics tab + CSV export |

### Check-in
| Method | Route | Access |
|--------|-------|--------|
| POST | `/api/check-in/validate` | admin OR owner |
| POST | `/api/check-in/record` | admin OR owner |
| GET | `/api/check-in/guests` | admin OR owner |
| GET | `/api/check-in/stats` | admin OR owner |
| GET | `/api/check-in/list` | admin OR owner |
| GET | `/api/check-in/booking-status` | — |

### Analytics
| Method | Route | Access |
|--------|-------|--------|
| GET | `/api/analytics/events` | admin OR owner (own event only for users) |
| GET | `/api/analytics/overview\|journey\|pages\|devices\|referrers\|visitors\|bookings\|utm\|top-events\|top-users` | admin only |
| POST | `/api/analytics/track\|track-action\|track-event-interaction\|track-page\|track-session-start\|track-session-end\|track-click\|track-scroll\|track-form` | public tracking (anonymous OK) |
| GET | `/api/analytics/journey/sessions\|guests` | admin only |
| GET | `/api/analytics/journey/session/[sessionId]\|funnel\|heat\|dwell` | admin OR event owner (when eventId scope applies) |
| GET | `/api/analytics/qr-signups/list` | admin only — paginated QR-signup rows; `dateFrom/dateTo/search/source/provider/hasRefCode/page/limit`, `format=csv` streams the full filtered set. Projection is an explicit allowlist (never password/tokens). |
| GET | `/api/analytics/qr-signups/funnel` | admin only — `/jetzyqrsignup` funnel (page view → form focus → submit → account created) + totals + top locations, all date-filtered |

**Perf pattern:** `overview.ts`, `visitors.ts`, `top-users.ts`, `top-events.ts` run all independent DB queries in one `Promise.all` (not sequentially). Earlier sequential version stalled the dashboard for 30+ seconds on Atlas. Also: prefer `countDocuments` over `.distinct()` for unique counts; for distinct counts use `aggregate([{$group:{_id:"$field"}},{$count:"count"}])` (avoids loading all IDs into Node memory). Connection pool `maxPoolSize: 10` + `bufferCommands: true` with an explicit `bufferTimeoutMS: 10000` (see `src/configs/database.ts`). Buffering was `false` until 2026-09-25 and that is what produced the intermittent ``Cannot call `events.findOne()` before initial connection is complete`` errors on Manage Event / Referral Codes / Custom Questions: on a cold serverless container a query can legitimately beat the handshake, and with buffering off mongoose throws instead of queueing. Every API route and `getServerSideProps` still opens with `await ensureDbConnected()` — buffering covers the gap, the guard is what bounds latency and surfaces a dead database cleanly. `ensureDbConnected()` re-opens the SAME connection on a failed first connect (`$initialConnection` is one-shot; models are bound to `dbconn` at import time, so it can never be replaced).

### Auth
`/api/auth/[...nextauth]`, `/api/auth/forgot-password`, `/api/auth/reset-password`, `/api/auth/send-login-otp`, `/api/auth/verify-login-otp` (the one sign-in form, 2026-12-02), `/api/auth/verify/send-code`, `/api/auth/verify/confirm-code`, `/api/auth/report-abuse`
`/api/create` — QR-signup account creation (EventUsers). Accepts optional `refCode`; stores it on the doc AND (when present) best-effort forwards signup to main backend `POST {EXTERNAL}/api/v1/accounts/create` with webchat/mobile payload shape so the referrer gets credited (8s timeout, 409 tolerated, failure never blocks local signup).

### Messaging
| Method | Route | Access |
|--------|-------|--------|
| POST | `/api/send-blast` | admin OR owner | (persists a Blast history record on success); `extraRecipients` = typed "To" addresses (max 50; hosts rate-limited) |
| GET | `/api/admin/attendee-mail/events` | admin only — event picker for Email Attendees |
| GET | `/api/admin/attendee-mail/recipients` | admin only — people behind picked events, by group (booked / pending / invited) |
| POST | `/api/admin/attendee-mail/send` | admin only — email a list about a new event (or `testTo`); records `admin-attendee-mailings` |
| GET | `/api/admin/attendee-mail?status=sent\|draft` | admin only — sent emails or drafts (no recipient lists) |
| POST | `/api/admin/attendee-mail/drafts` | admin only — save a new draft |
| GET/PUT/DELETE | `/api/admin/attendee-mail/[id]` | admin only — full record; PUT/DELETE drafts only (409 on a sent email) |
| GET | `/api/events/[eventId]/blasts` | admin OR owner |
| PATCH/DELETE | `/api/events/[eventId]/blasts/[blastId]` | admin OR owner | (PATCH edits stored record; DELETE soft-deletes) |
| POST | `/api/send-invites` | admin OR owner — `invitees[{email,name?}]` (or legacy `emails[]`), cap 500 |
| POST | `/api/send-email` | — |
| POST | `/api/send-thank-you` | — |
| POST | `/api/send-update-event-email` | — |

### Checkout
`/api/checkout/index`, `/api/checkout/confirm`, `/api/checkout/free-events`, `/api/checkout/send-code`, `/api/checkout/verify-code`

| Method | Route | Access |
|---|---|---|
| POST | `/api/checkout/send-code` | public, rate-limited — emails the buyer a 6-digit code (see "Email-verified ticket checkout") |
| POST | `/api/checkout/verify-code` | public, rate-limited — spends the code, returns a magic token to sign in with |
| POST | `/api/premium/check-email` | public — preview only, see "Jetzy Premium member discount" |

### Waiting List
`/api/waiting-list/[eventId]`, `/api/waiting-list/add`, `/api/waiting-list/approve`, `/api/waiting-list/remove` — `[eventId]`, `approve`, `remove` are admin OR owner (were unauthenticated until 2026-09-21); `add` is public

### Bookings
`/api/bookings/mine` — **GET, session required.** The guest's own bookings for `/my-bookings`. Matches on `bookerUserId` OR case-insensitive `customerEmail` via `buildBookerMatchClauses`. Loads up to 500, joins events, then filters/sorts/paginates **in JS** so `getEventStatus` stays the single source of truth for upcoming-vs-past. Query: `filter` (`all|upcoming|past|pending|confirmed|cancelled`), `page`, `limit`, `search`. Projects out `payment.paymentIntentId` / `payment.checkoutSessionId`. Returns `{ items, pagination, counts }` with per-row `moneyState`, `moneyAmount`, `canCancel`, `cancelBlockedReason`, `eventStatus`, `ticketCount`.

`/api/bookings/preview` — **GET, unauthenticated, keyed by `bookingRef`.** Backs the emailed cancel link (`/cancel-booking`). Returns only event name/slug/date, ticket count, money state and cancel eligibility. **Never** returns customer email, phone, custom answers or Stripe ids — the ref is a bearer token and a leaked one must not harvest PII.

`/api/bookings/cancel` — POST `{ bookingRef }`. Session ⇒ admin, event owner, or the booker; no session ⇒ `bookingRef` as bearer token (email link). **Guests and bearer-token callers are held to the event-start cutoff** (`canGuestCancel`); admins/owners are not. Releases an uncaptured hold, **never refunds**, sets `cancelledAt`/`cancelledBy`, deletes the `CheckIn` row, decrements `EventTracker` only when the booking was CONFIRMED, then emails guest (`sendBookingCancellation`) + host and `ADMIN_NOTIFICATION_EMAIL` (`sendHostCancellationNotice`). Both emails are best-effort. Returns `{ booking, moneyState, releasedAmount, cancelledBy }`.

`/api/bookings/update-tickets` — POST `{ bookingRef, tickets: [{ ticketId, quantity }] }`. **Session required** (no bearer path), admin OR event owner. **Free bookings only** — refuses `hold`/`captured`/`released`/`unknown`. Ticket set must be an exact permutation of the stored one; capacity re-checked on increase (this booking excluded); check-in count is a floor. Money fields untouched. Adjusts `EventTracker` by the delta via `adjustBookedTickets`, only when the booking was CONFIRMED. Writes `ticketsEditedAt`/`ticketsEditedBy`/`ticketsEditHistory`.

`/api/bookings/update-request` — POST `{ bookingRef, customerName?, tickets?: [{ ticketId, quantity }] }`. **Session required**, admin OR event owner. **PENDING requests only.** Name: booking only, audited in `customerNameEditHistory`. Tickets by `requestEditMode`: **free** → `tickets` changed up or down (no capacity check, no tracker write); **card hold** → DOWN only, `tickets` untouched, the lower number stored as `adjustedTickets` and applied by `approve.ts`; **locked** (membership, multi-type hold, mid-capture, lapsed hold, unknown money) → 400. No money field is written. Atomic write refused once the request is decided or `payment.status` is `capturing`.

`/api/bookings/my-for-event` — GET `?eventId`. The caller's live booking for one event, plus `moneyState`/`moneyAmount`/`canCancel`. Excludes CANCELLED/REJECTED/FAILED.

`/api/bookings/delete`
`/api/bookings/approve`, `/api/bookings/reject` — Require-Approval flow (admin OR event owner; keyed by `{ bookingRef }`). Approve → PENDING→CONFIRMED, consumes capacity, QR + `sendTicketConfirmation` to attendee, `sendAdminApprovalNotice(kind:"approved")` to contact@. Reject → PENDING→REJECTED, no email.

### No refunds — by decision, not by omission
**Do not add `stripe.refunds.create` anywhere.** Cancelling a booking whose payment was already captured releases the seat and keeps the money; the guest is warned before confirming.

Why: there is no Stripe Connect in this codebase (no `application_fee_amount`, `transfer_data`, `on_behalf_of`, `stripeAccount`), so every charge lands in Jetzy's own balance, and Stripe does not return its processing fee on a refund — *"Stripe's processing fees from the original transaction aren't returned."* A refund is therefore a straight ~2.9% + $0.30 loss with nothing recovered. Nothing is added to the buyer's total to cover it either: `tax` is always 0 and `calculateVAT` (`lib/utilities.ts`) is dead code with zero callers.

Cancelling an **uncaptured** authorization hold is *not* a refund — it costs $0, the guest was never charged, and it must always happen. Stripe explicitly recommends this over refunding.

Consequences to preserve:
- `BookingStatus.REFUNDED` stays in the enum for the mobile app but is never written. The "Refunded" option was removed from `bookingFilter.tsx` because it only ever returned an empty list.
- `sendBookingCancellation` must never claim a refund. It renders one of three money blocks off `moneyState`.
- A cancelled booking with `payment.status: "captured"` is correct and intentional — the money really is still ours.

### Private events are UNLISTED, not invite-only

A `privacy: "private"` event is excluded from the public listing — [api/events/index.ts](src/pages/api/events/index.ts) filters `privacy: { $ne: 'private' }` for non-admins — but **anyone holding the link can view and book it**. There is no access code.

**The `?code=` / `privateAccessCode` invite gate was removed.** It was enforced in three places (the `[slug].tsx` page, `checkout/index.ts`, `free-events.ts`) and **exempted owners and admins**. That exemption made every link bug invisible in testing: the host's own link worked, and only the guests they sent it to were blocked. It produced a steady stream of dead links across the share modal, QR codes, blast emails, discussion and chat notifications, and the invite-accept redirect — each needing the code threaded through separately.

**Consequence for future work: there is exactly one event link, `eventUrl(baseUrl, slug)`.** No share-vs-owner variants, nothing to append. Don't reintroduce a code-aware helper.

- **`privateAccessCode` is deprecated** on the schema and `IEvent` — no longer generated (`create.ts`, `update.ts`) and no longer read. The field is retained so existing documents and the mobile app reading the same collection are undisturbed; it can be dropped in a later cleanup. Old `?code=` links keep working, since the query param is simply ignored.
- **Private Premium events still force `requireApproval = true`** at creation. With the code gone, host approval of each booking is the only remaining gate on them.
- The manage page's yellow "Invite Link" banner is replaced by a plain note explaining that the event is unlisted and the share link grants access.
- `sendEventInvitation` and `sendBlastEmail` in `send-grid.ts` have **no callers** — dead code.

### Pending admin approval — outward-facing actions gated

Public events are created `adminApprovalStatus: "pending"` and are invisible to everyone but the owner/admins until approved. Outward-facing actions are now blocked while pending, because an invite or blast would send guests to the "Event Not Yet Approved" page.

**Use [src/lib/event-approval.ts](src/lib/event-approval.ts)** — `isPendingAdminApproval(event)` and `PENDING_APPROVAL_MESSAGE`. Seven sites previously re-derived this inline with two different spellings (`privacy === "public"` vs `privacy !== "private"`); all now call the helper.

> Naming collision: `ApprovalRequests`, the Approvals tab and `ticket-approval.ts` are all about a **host approving guest bookings** — unrelated to admin approval of the event itself.

- **UI**: the Quick Actions card in [manage.tsx](src/pages/console/events/[eventId]/manage.tsx) is replaced by an explanatory note while pending. The `?invite=true` deep link no longer auto-opens the invite modal. The post-creation modal in [create.tsx](src/pages/console/events/create.tsx) shows "submitted for review" instead of **Invite Friends** for public events (private events are auto-approved and keep it).
- **Server guards** (UI hiding is not enforcement): [send-invites.ts](src/pages/api/send-invites.ts), [send-blast.ts](src/pages/api/send-blast.ts), [invite-jetzy-user.ts](src/pages/api/events/[eventId]/invite-jetzy-user.ts). The latter two now load the event **for all callers, not just non-admins**, since the gate depends on event state rather than role.
- **`send-invites.ts` was previously unauthenticated** and never loaded the event — an open relay that let anyone send arbitrary email through our SendGrid. It now requires a session plus admin-or-owner.
- Not gated: editing the event, tickets, questions, referral codes.
- **Host emails (2026-09-21).** The owner is emailed when the event ENTERS the review queue (`sendEventSubmittedForReview`) and when an admin approves it (`sendEventApprovedByAdmin`). Always through **[src/lib/event-approval-notify.ts](src/lib/event-approval-notify.ts)** (server only, best-effort). "In the queue" = `isAwaitingAdminReview` (pending **and not a draft** — the create page autosaves a pending draft nobody has submitted). Sent on the **transition** only: `create.ts` (published straight away), `update.ts` + `details.ts` (`!before && after` — draft published, or private→public). `approve.ts` flips with a conditional `findOneAndUpdate({adminApprovalStatus:"pending"})` so only the request that actually flipped it emails. Entering review ALSO emails `ADMIN_SUPPORT_EMAIL` (`sendEventReviewAdminNotice`, `replyTo` = host, link to the manage page's Approve) — same trigger, same non-admin-owner rule. `clone.ts` now sets `adminApprovalStatus` like `create.ts` (public → pending); it used to take the schema default `approved`, so a cloned public event went live unreviewed. **Non-admin owners only**, judged by the OWNER's account role, not the session — an admin approving a host's event still reaches the host.
- **The queue is `isAwaitingAdminReview`, and an admin approves from the list (2026-09-28).** [console/events/index.tsx](src/pages/console/events/index.tsx) counted the Pending Approval chip with the looser `isPendingAdminApproval`, so every abandoned create-page autosave stub sat in the admin's queue — a list of 13 pending events that were all drafts. The chip count, the `pending` filter case, the **PENDING APPROVAL badge** (list row and manage-page header) and the **Approve Event** button now all use `isAwaitingAdminReview` (pending **and not a draft**), matching what the host emails already meant by "in the queue". A draft carries `DRAFT` alone — the two badges said the same "not live yet" thing, and only one of them was true.
  - **The chip is admin-only** — not rendered for a host, and `getServerSideProps` falls back to `all` for a non-admin `?filter=pending`, so hand-typing the URL doesn't reach it. `pendingCount` is already owner-scoped by `ownerFilter`.
  - **`approve.ts` refuses a draft** (400). `update.ts` re-stamps `pending` only on a private→public transition, so a draft approved ahead of time went live on publish **having never been reviewed**. The manage page's Approve Event button narrowed to `isAwaitingAdminReview` for the same reason; `isPendingApproval` there still gates the outward-facing actions and the header badge.
  - **Quick Actions stays gated on the loose `isPendingApproval`** — a draft mustn't invite or blast either — but its copy is now draft-aware ("once you **publish** this event and it's approved"), since on a draft the host is missing a step the old sentence never named.
  - **Delete Event on the row is ADMIN-ONLY, though `delete.ts` also accepts the owner.** A host reaches Delete through Manage Event, behind the event they are looking at; a one-click delete on every row of their own list is a different risk. It confirms in a Chakra `AlertDialog` **naming the event** — on a list of near-identical rows nothing else says which one is going. `deleteFile` is a no-op, so manage.tsx's image-cleanup loop does nothing and there was none to replicate. This is the first caller of `onEventRemoved`, a prop the card had carried unused since it was written: the row goes at once, then `router.replace` resyncs the heading total and the queue count.
  - **Approving asks first, on BOTH screens (2026-09-28).** Approval is irreversible — there is no reject or un-approve endpoint anywhere — it emails the host and puts the event live, and on the list the button sits on every awaiting-review row, so a misclick on the neighbour was unrecoverable. An `AlertDialog` naming the event now guards it on the row AND on Manage Event; the copy is **identical** on both so the two can't drift. Each dialog needs its **own** `leastDestructiveRef` — sharing the delete dialog's is a focus bug.
  - **An out-of-range page redirects instead of rendering.** `page > totalPages` used to render "No events found." with a Prev button — reachable by deleting the last row on a page, by switching to a filter with fewer pages, or by hand-typing `?page=99`. `getServerSideProps` now redirects to the last real page, **guarded on `page > 1`** or an empty result set redirects page 1 to itself forever. The query is rebuilt from the RESOLVED `filter`, so a host's refused `?filter=pending` drops off the URL too. `permanent: false`, for the same reason retired slugs use 307. `page` is also parsed defensively now: it indexes an array, and `?page=-1` gave a negative `skip`, which slices from the END of the list.
  - **`delete.ts` gained a `DELETE`-only method guard.** It answered any verb, including GET, so the bare URL `/api/events/<id>/delete` was a working delete link — clicked by a signed-in admin from an email or a message it destroyed the event with no form and no confirmation (NextAuth's cookie is `SameSite=Lax`, which a top-level navigation carries). Both callers already sent DELETE, so nothing had to change at the call sites. An API route with no `req.method` check is reachable by link; this codebase has more of them.
  - The row button is direct `axios.post` + `router.replace(router.asPath)`, copying `handleApproveEvent` in manage.tsx — there is **no approve thunk or service wrapper**. The reload is what keeps the badge, the count and the filtered list moving together.

### Ticket email — discount breakdown

The confirmation email showed per-ticket prices but **no discount and no total**. Everything was behind one gate — `referralCode && discountAmount > 0` — so a Premium-member-only discount rendered nothing, and the three callers that pass no discount data could never show a total at all.

- **[src/lib/ticket-pricing.ts](src/lib/ticket-pricing.ts)** is the single source: `buildTicketPricing` / `pricingFromBooking` return `{ subtotal, lines[], total }`.
- Discounts **stack multiplicatively**, matching the single Stripe coupon built in [checkout/index.ts](src/pages/api/checkout/index.ts): Premium applies first, referral on the remainder. The two line amounts sum exactly to `subtotal − total`. A supplied `total` always wins over the computed figure so the email can't disagree with Stripe; rounding drift is absorbed into the last line.
- **The summary now renders unconditionally.** With no `pricing`, it falls back to the legacy params, then to a plain subtotal/total from `tickets` — so every confirmation gains a Total, including free RSVPs and waiting-list approvals.
- **Booking schema gained `referralDiscountPercentage` and `premiumMemberDiscountPercentage`** (optional, no default). Only `discountAmount` and a boolean were stored before, so `approve.ts` — which emails later from the booking — couldn't split the two. Legacy bookings leave them undefined and fall back to one combined line.
- `approve.ts` builds its summary from the **booking**, not from the ticket rows: those are rebuilt from current event prices (bookings store no per-ticket price snapshot), whereas `subTotal` and the rates are what was recorded at purchase. Total is the captured amount.
- **Out of scope:** five hardcoded per-event templates (`send-grid.ts` ~1052, 1131, 1210, 1291, 1372) return early and are unchanged.

### Ticket display order is the ARRAY order

A host drags tickets into order on the create/manage forms and the public event page matches.

There is **no ordering field and no migration**, because there never needed to be:
`event.tickets` is a Mongoose sub-document array, Mongo preserves its order,
`api/events/[eventId]/update.ts` writes `tickets: resolvedTickets` in exactly the order the
payload arrived, and nothing anywhere sorts tickets — the public `EventTicketsComponent` and
`console/events/[eventId]/tickets.tsx` both render the array as-is. The only thing that was
missing was a control.

`src/components/events/SortableTicketList.tsx` (@dnd-kit) supplies the mechanism —
`SortableTicketList` wraps `DndContext`/`SortableContext`, `SortableTicketItem` supplies the
grip. Each form keeps its own card markup as children, because manage renders sales badges that
create has no data for; sharing the card would mean one component branching on which page it is
on. Reordering calls Formik `FieldArray`'s own `move`, so it is ordinary form state and autosave
carries it like any other edit.

**Reordering cannot affect bookings.** `update.ts` matches incoming tickets by `id` and carries
`_id` through, and `booking.tickets[].ticketId` references that `_id` — moving a ticket within
the array changes nothing a booking depends on.

Sensor config is the part that matters: `PointerSensor` needs `distance: 8` or a click on the
card's Edit/Delete menu is swallowed as a drag, and `TouchSensor` needs
`delay: 250` or dragging fights page scroll on a phone and neither works.

**Caveat:** the mobile app writes the same `events.tickets` array. If it rewrites the array in
its own order, the host's ordering is lost. Belongs in the mobile handover notes alongside the
preserve-`_id` and omit-don't-default rules.

### Memberships are SOLD PER TICKET (replaced the member discount)

The member discount was retired. A membership is no longer taken *off* a ticket — it is **sold
with one**. `eventTicketsSchema.memberships` (array of `MembershipKey`) lists what a ticket
sells: Jetzy Premium, Full Concierge, or both.

- buyer **already holds** a membership → not charged for that one;
- buyer **doesn't** → charged the ticket **+** the first period of each, then the
  subscriptions are created by us with a trial covering that period.

`includesPremium` (Boolean) is **deprecated** and read only as the fallback when `memberships`
is absent, so tickets saved before Full Concierge keep working with no migration. Resolve with
**`ticketMemberships()`** from `premium-bundle.ts` — never read either field directly. Writers
keep `includesPremium` in step with the array purely for the mobile app.

`event.premium` and `event.premiumMemberDiscountPercentage` are **deprecated** — kept on the
schema so the mobile app sharing the collection is undisturbed (same treatment as
`privateAccessCode`), but nothing reads them. Gone with them: the "only members may host"
gate, the Premium Event badge, and the private-premium force-approval rule.

**Helpers.** `src/lib/memberships.ts` is the product registry (see the Full Concierge section
below). `src/lib/premium-bundle.ts` is pure/isomorphic (React-safe) — `ticketMemberships`,
`eventHasAnyPremiumTicket`, `selectionMemberships`, `resolveBundlePlan`.
`src/lib/premium-eligibility.ts` is **server only** (loads the user models) —
`heldMemberships` / `hasMembership`. Membership still resolves from the **checkout email, not
the session**; under this model that decides whether money is charged, not merely how much
comes off, so getting it wrong either double-bills a subscriber or gives away a membership.

**Approval and bundling are compatible.** A bundled ticket is sold as a `mode: "payment"`
session either way, so `capture_method: "manual"` applies normally and the subscriptions are
created at approval. (The old "mutually exclusive" rule existed only because the immediate
flow used subscription mode, which has no manual capture.) A bundled ticket may now cost
**$0** — see "A bundled ticket may be free" below. The five host-side rejections that enforced
`price > 0` (both event forms, `create.ts` zod `superRefine`, and `validateTicketBundles`
behind `update.ts` and the inline tickets endpoint) have been removed.

**The typed email owns the membership — not the session.** `subscriberId` in
`checkout/index.ts` is `userDoc?._id || buyerId`. It shipped as `buyerId || userDoc?._id`,
which split the flow in half: eligibility was checked against the typed address while the
subscription was created for whoever happened to be logged in. Buying a bundled ticket for
someone else therefore gave *them* the ticket and *you* the membership — and because their
account was never activated, `isPremiumEmail` kept returning false, so every repeat purchase
stacked another subscription onto the logged-in user's single Stripe customer. Symptom: three
live subscriptions in one person's billing portal for tickets bought under other addresses.

`bookerUserId` deliberately stays the **session** user: the booking does belong to whoever
paid, and `booking-identity.ts` matches on `bookerUserId` OR `customerEmail`, so both parties
still see the ticket. Only the membership follows the email.

`hasActiveMembershipSubscription(customerId, key)` in `premium.ts` is the second half of that
guard — it asks **Stripe**, per product, for a live subscription before creating one, because
`heldMemberships` reads the `active` flags, which only exist once the webhook lands and so
cannot catch two purchases in quick succession. It returns false on error rather than throwing:
a duplicate subscription is recoverable, a refused checkout is not.

**Session details that bite:**
- `customer`, never `customer_email` — Stripe rejects both together, and the subscriptions must
  attach to a real Customer. `resolveStripeCustomerForUser` (`src/lib/premium.ts`) persists
  `user.stripeCustomerId` (root level; `premiumSubscription.stripeCustomerId` is still read as
  a fallback for pre-existing members). Without it every renewal/cancel webhook, which resolves
  the user by that id, is unattributable.
- `setup_future_usage: "off_session"` on EVERY bundled order. Stripe no longer creates the
  subscriptions, so without a saved card each membership would bill once and die at its first
  renewal.
- The referral coupon is scoped with `applies_to.products`, or a session-level discount takes
  the host's percentage off Jetzy's subscription revenue too. `ticket.stripeProductId` holds a
  **price** id (`create.ts` calls `stripe.prices.create`), so the product id must be read back
  off the price.
- **`metadata.ticketTotal` / `ticketSubtotal` are authoritative, not `session.amount_total`** —
  on a bundled session `amount_total` is the whole first invoice. Read by
  `checkout-fulfillment.ts` and `success.tsx`.
- `client_reference_id` is single-valued and the ticket flow claims it, so bundled sessions
  carry `metadata.membershipUserId` for the subscription side, plus `metadata.memberships`
  (JSON `[{ key, amount, currency, priceId, interval }]`).

**The webhook dispatches on metadata, not `mode`.** `webhooks/stripe.ts` used to read
`if (mode === "subscription") … else if (mode === "payment")` — mutually exclusive, so a
bundled session activated Premium and **never created the booking**: no `Bookings` row, no
`updateEventTracker()`, no QR, no ticket email, no referral increment, while the buyer was
charged in full. Now `if (session.subscription)` activates and `if (metadata.bookingRef)`
fulfils; both run. `fulfillCheckoutSessionById` also expands `invoice.payment_intent` (a
subscription session has no `session.payment_intent`, and writing `paymentIntentId: undefined`
orphans every capture/cancel path) and accepts a settled subscription session, since
`payment_status` is `no_payment_required` for a trial or a 100%-off coupon.

**Membership lifecycle emails.** Because membership can be acquired as a side effect of
buying a ticket, the recipient may not think of themselves as a subscriber — so every charge,
failure and ending is announced. `send-grid.ts` gained `sendMembershipRenewed`,
`sendMembershipPaymentFailed` and `sendMembershipCancelled`, all fired from the webhook:

- `invoice.paid` emails **only** when `billing_reason === "subscription_cycle"`. The first
  invoice is the bundled ticket purchase, which the ticket confirmation already covers —
  emailing there too would send two receipts for one transaction.
- `invoice.payment_failed` is the important one: without it a card expires, Stripe stops
  retrying, and the member loses access having never been told.
- Cancellation is detected inside `customer.subscription.updated` as a **transition** — the
  stored `cancelAtPeriodEnd` flipping false → true. With the portal set to "cancel at end of
  billing period", `customer.subscription.deleted` doesn't arrive until the period ends, up to
  a month later, so it can't be the trigger for "you cancelled". `deleted` sends the separate
  "has ended" variant.
- Every send is best-effort and swallows its own errors. A failed email must never fail a
  webhook, because Stripe would retry the whole delivery and duplicate the side effects.

**Cancellation and disclosure — required, not optional.** There was previously *no* way to
cancel a subscription anywhere: `cancel_at_period_end` was only ever read back. Selling
membership as a side effect of a ticket made that untenable, so `POST /api/subscriptions/portal`
(Stripe Billing Portal) plus "Manage membership" in the navbar now exist. **The portal must be
configured once per Stripe environment** or the call fails. The recurring amount and interval
are shown *before* purchase — `usePremiumPlan` supplies the figure, `TicketPricing.recurring` /
`dueToday` carry it. **Where** they appear was narrowed by decision: the per-ticket notice on the
browse view ("+ Jetzy Premium $20/month, renews until cancelled", under the ticket price in
[EventTicketsComponent.tsx](src/components/EventTicketsComponent.tsx)) was removed. What remains
is the line beside the order total, which appears only once the guest has actively selected the
ticket, plus the checkout modal and the receipt. Those are the point of sale and are **not** to
be trimmed further — the browse view was cosmetic, the purchase flow is the obligation. It is
deliberately NOT part of `lines`, which are all deductions, nor of `total`, which means "what
the ticket cost".

The disclosure wording has three moving parts and none of them may be hardcoded: the product
blurb comes from `MEMBERSHIPS[key].checkoutBlurb` (per product — a shared sentence would promise
Jetzy events to someone buying a concierge service), the amount from `plan.label`, and the
interval adverb from `renewalAdverb` in the checkout modal. **The approval and instant variants
must keep saying different things** — "charged only if your registration is approved" on a ticket
that charges immediately is a false statement about a charge at the point of sale. `plan.label`
drops the cents on whole dollars ("$20/month") but keeps them otherwise, so $59.50 is never
rounded away from what the card is actually billed.

`buildTicketPricing`'s `premiumPercentage` survives as **historical only**, so
`pricingFromBooking` can still itemise bookings made while the discount existed. Never pass it
for a new order.

### Stripe product and price ids

Recorded 2026-08-11. **Membership is resolved by PRODUCT id, never by price** — `findActiveSubscriptionForProduct` matches `item.price.product`, and `subscriptionMembershipKey` walks the same field. Every plan of a membership therefore has to be a **price on the same product**; a separate product is invisible to eligibility, to the webhook's product routing, and to the pre-create dedupe, and the member gets billed a second time on their next bundled ticket.

| | Test | Live |
|---|---|---|
| Premium product | `prod_Uxn2R9FQd5F3sp` | `prod_UzMR33CL777c3R` |
| Premium $10/mo — product default | `price_1TxrSKB7XccR5GE0D3uPXEF5` | `price_1TzNi9B7XccR5GE0JT9sMe3b` |
| Premium $100/yr | `price_1UGhmtB7XccR5GE0n4uLaXjp` | `price_1UH2dpB7XccR5GE07ESXO7Qg` |
| ~~Premium $20/mo~~ — retired 2026-09-18 | `price_1U16eYB7XccR5GE0AdABnPwO` | `price_1U16VVB7XccR5GE08PIyF8i7` |
| ~~Premium $200/yr~~ — retired 2026-09-18 | `price_1U3KA0B7XccR5GE0ZRwK6yKH` | `price_1U3KGWB7XccR5GE0h8qqEOtm` |
| Concierge product | `prod_UjabUJ9OXWhLPJ` | `prod_UlQTOgXS73TAEV` |
| Concierge $59.50/mo | `price_1Tk7QPB7XccR5GE0ZxMClLxs` | — |
| Concierge Annual product (separate) | `prod_UlPxrsQgIknFRQ` | `prod_UlQT3lIpJo2PK6` |
| Concierge $595/yr (annual product default) | `price_1Tlt7EB7XccR5GE03XkqG2Yd` | — (read from the product) |

- Test and live product ids share no resemblance. Never derive one from the other.
- **`default_price` must stay on the monthly price.** [api/subscriptions/plan.ts](src/pages/api/subscriptions/plan.ts) returns only `default_price`, and that figure is the recurring disclosure on every bundled ticket. Repointing it to annual would quote $200/yr on a $60 ticket.
- Adding the annual **price** needed no code change here: product-scoped detection picked it up, and `startMembershipSubscription` already derives the trial as `dayjs().add(1, interval)`, so an annual subscription gets a one-year trial rather than a month. Offering annual in our own UI does need work — the plan endpoint must list prices instead of reading `default_price`.
- The `productId` fallback in [memberships.ts](src/lib/memberships.ts) is a **test** id despite the comment claiming production. Inert only because production sets the env var.
- Premium carried a legacy `$10/mo` price predating the $20 one — 16 subscriptions in test, **zero in live**. **On 2026-09-18 it became the list price** (CEO), so the reprice reused it rather than creating a monthly price; annual was created fresh at $100 on the same product. Detection is by product, so no member's status changed in either direction.
- **Moving existing members to the new price: `scripts/reprice-premium-subscriptions.ts`** (2026-09-21). A price change never moves an existing subscription. The script swaps each `active`/`trialing` Premium subscription's item onto the current price for its interval with `proration_behavior: "none"` — nothing is invoiced or credited now; the period already paid runs out at the old rate and the next payment is at the new one (CEO decision). Skips cancelling-at-period-end, `past_due`, `unpaid`, multi-item. Dry-run by default; `--apply`, `--subscription sub_x`, `--limit N`. It stamps `metadata.repricedFrom`, which makes the webhook (a) send **no** plan-change email for the swap and (b) add a "we've lowered the price — you paid $10 instead of $20" line to the **first** renewal email that actually charges the new rate, then set `metadata.repriceAnnounced`. The member hears about it when money moves, never before — so a cancellation or failed card in between means they are told nothing about a price they never paid.
- **Repricing runbook, learned the hard way:** point/create the new prices → update EVERY billing-portal configuration that pins price ids (ours via `scripts/create-portal-config.ts --update <id> --switch`, SelectMember's on their side) → **archive the old prices last**. Archiving first leaves the switch flow pinned to prices Stripe will no longer accept, and the member gets a portal with nothing but Cancel. Configurations are per-mode, so test and live cut over independently and SelectMember needs warning before a live archive.

**Known gap — SelectMember's Concierge Annual is a separate product** (`prod_Ujacr6ekzXDpo1`), and its price is misconfigured to bill $595 *monthly*. We never reference it, so it can't be sold through ticketing — but annual Concierge subscribers cannot be found by product lookup. The only signal is their `/status` API, and `heldMemberships` currently accepts any `status: "active"` **without checking `plan`**, which would also read a $4.95 hotels-only member as holding Full Concierge and hand it to them free. Blocked on their response contract; do not enable Concierge on ticket types until resolved.

### Linking a Stripe Customer to an account — id first, email as the fallback

`findUserByStripeCustomerId` ([src/lib/premium.ts](src/lib/premium.ts)) resolves by `stripeCustomerId` across both collections and both the root and nested paths, and **falls back to matching the Stripe Customer's email** when no document carries that id.

The fallback is not an edge case — it is the normal path for any subscription created outside this app. selectmember.jetzy.com sells Jetzy Premium against the same Stripe account, and the Customer it creates has never paid us, so nothing here knows the id. Without the fallback the webhook fires, finds nobody, and the member is charged while their membership never activates.

**It persists the link, and that is the point.** `customer.subscription.updated` writes only the membership sub-document — `active`, `status`, `currentPeriodEnd`, `cancelAtPeriodEnd` — and **not** the customer id. Nothing else would ever record it, so the lookup would hit Stripe on every future event and `getUserStripeCustomerId` would still return nothing, leaving the member unable to open the billing portal.

- **Both collections.** 42 accounts in staging exist only in `EventUsers`; a `Users`-only resolver never links them. `EventUsers` carries the same billing fields as `Users` (root `stripeCustomerId`, `premiumSubscription`, `conciergeSubscription`).
- **Case-insensitive.** Neither collection declares `lowercase: true` on `email` — the same trap as `Bookings.customerEmail`.
- **A different stored id is never overwritten.** Two Stripe Customers for one person means the stored id belongs to their other subscription; replacing it would orphan that one's future events. Logged instead, so the duplicate can be merged in Stripe.
- **Never throws.** It runs inside webhook handlers, where an exception becomes a failed delivery that Stripe retries.
- Email matching is weaker than an id: whoever creates the Customer must use the address the person signed up with, or the subscription attaches to the wrong account rather than to none. Both outcomes log loudly.

### Plan switching is the Stripe Billing Portal's job — there is deliberately no code for it

Premium sells monthly ($20) and annual ($200). **Neither this app nor selectmember.jetzy.com implements switching between them.** Both sell the two plans to *new* subscribers and send existing members to the portal (`/manage-membership` → `POST /api/subscriptions/portal`). Two systems writing their own proration logic against one shared Stripe account would produce different answers to the same request, and the errors land in money that this system cannot refund.

Portal configuration, per environment (test config `bpc_1LsNj0B7XccR5GE0wle5UYCH`):

- `subscription_update.enabled: true`, `default_allowed_updates: ["price"]` — price only, never quantity
- `proration_behavior: "always_invoice"` — an upgrade bills the difference **today**. `create_prorations` would merely record it and wait for the next invoice, which on an annual plan is a year away.
- `schedule_at_period_end.conditions: [decreasing_item_amount, shortening_interval]` — both downgrade shapes wait for period end. Annual→monthly trips both.
- Switchable prices are scoped to `$20/mo` + `$200/yr` only. The legacy `$10/mo` price is deliberately excluded, or any member could downgrade themselves onto it.
- `subscription_cancel.mode: "at_period_end"`

**Verified end-to-end in test (2026-08-12), both directions, with no code changes here:**

- **Upgrade** monthly→annual: the subscription **id was unchanged** — the portal updates in place, so there is exactly one subscription and no double billing. $200 less the unused month = $182.63 invoiced immediately, anniversary moved a year out. `customer.subscription.updated` fired, `subscriptionMembershipKey` resolved it off the product id, and `premiumSubscription` updated itself.
- **Downgrade** annual→monthly: Stripe attached a subscription schedule (phase 0 annual → phase 1 monthly at period end). Nothing charged or credited. Critically **`cancel_at_period_end` stayed `false`** on both sides — the webhook detects cancellation as a transition of that flag, so a scheduled downgrade could have wrongly emailed "membership cancelled". It doesn't.

**Two known gaps for when the Monthly/Annual UI is built here:**

1. The webhook records status, `active`, `cancelAtPeriodEnd`, period end and ids — **not the interval or price id**. Mongo alone cannot say whether a member is monthly or annual; that needs storing at write time or fetching from Stripe.
2. Nothing records a *pending* scheduled downgrade, so between the request and the period end our record shows the old plan with no hint a change is queued.

Also note Stripe Adaptive Pricing converts for non-USD customers — the test member was charged PKR against a USD price. Our disclosure quotes the USD figure, which is what the price is denominated in; Stripe adds its own "charges can vary based on exchange rates" line.

### Membership wording across the bookings module (IMPLEMENTED 2026-10-20)
- **Use `src/lib/booking-membership-display.ts`** (pure) wherever a booking's memberships are shown — `membershipRowName` (receipt label: never "Full Concierge Membership membership"), `membershipRowKind` (`upgrade` / `included` / `held` / `trial` / `failed` / `new`), `membershipRowSummary`, `soldMembershipRows` / `soldMembershipNames` (included + already-held left out), `includedRowsCents`, `membershipIncludesLine`, `chargedMembershipTotal`, `cancellationMembershipNote`, `membershipRowsForEmail`. Never re-derive the sentence inline — every surface had drifted.
- **`upgrade` is detected by `upgradeFrom.subscriptionId` OR `upgradeFrom.paidThrough`** — host/guest APIs strip the ids and keep only the date.
- Surfaces: Approve dialog (`ApprovalDialogs.tsx` — per-row lines; "card will be charged" subtracts `includedRowsCents`, which `approve.ts` always releases), `EditBookingDialog`, the event-page Bookings panel (`HostedEvents.tsx`), `success.tsx` (upgrade sentence; a pending-approval order no longer says "is active"; "Held today"), My Bookings detail (memberships itemised + "continues if the booking is cancelled"), every `CancelBookingDialog` caller + `cancel-booking.tsx` (via `preview.ts` `memberships`, no ids).
- **Cancelling a booking never cancels a membership** — now SAID in the dialog, the cancel page, `sendBookingCancellation` and `sendHostCancellationNotice` (`membershipNote`), with the part of the money that bought it.
- Emails: `sendApprovalPending` (`approvalMembershipSentence`: new / free months / upgrade, "includes Jetzy Premium" from the registry, plain text too), `sendAdminApprovalNotice` itemises the hold (`memberships`), `sendApprovalRejected` ("was not started" / "stays on monthly billing"), `sendTicketConfirmation` (upgrade trial note, "Includes Jetzy Premium", partial-approval line names only rows actually sold, plain-text membership lines), `sendMembershipStarted` non-Premium branch.
- **Bug fixed: the host's approval-request notice quoted the TICKET as the hold** (`amountOnHold: total`) — a $595 yearly Concierge was missing. It passes `chargedAmount` now, like the approved/expired notices.
- **Stripe ids out of browser APIs**: `get-bookings.ts`, `event-bookings.ts`, `bookings/mine.ts`, `bookings/my-for-event.ts` also drop `payment.subscriptionId`, `payment.paymentMethodId`, `payment.memberships.subscriptionId`, `payment.memberships.upgradeFrom.subscriptionId/customerId`. Verified on staging data: no `sub_`/`cus_`/`pm_`/`pi_` in the response.
- Ticket card line beside the total (`EventTicketsComponent`) names a monthly → yearly switch for a logged-in member (asks `check-email` with the session email, only when a yearly ticket sells a membership they hold).

### A ticket upgrades a monthly Concierge member to yearly (IMPLEMENTED 2026-10-19)
- **CEO: a monthly Concierge member buying a ticket that sells Concierge YEARLY is moved onto yearly billing**, not treated as "already a member". Holding is still decided by membership, never billing period; this adds an UPGRADE on top. Registry flag **`upgradeOnTicket`** — Concierge only (Premium has its own portal switch).
- **Use `src/lib/membership-upgrade.ts`** — `liveMembershipSubscriptionsByEmail` (Stripe `customers.search` across EVERY customer with the email, so SelectMember-sold monthly plans count), `findMembershipUpgrade`, `findOrderUpgrades`, `resolvedMembershipInterval` (the ticket's yearly setting counts only if a yearly price exists), `subscriptionPaidThrough`, `UPGRADED_CANCEL_REASON`. Upgrade = live monthly sub, not already ending, and NO live yearly one. Members visible only through SelectMember's `/status` are never upgraded — no subscription to stop.
- **Decisions (2026-10-19):** the paid year starts when the current paid month ENDS (`trial_end` = old `current_period_end`/`trial_end` + 1 year, re-read from Stripe at creation); applies to EVERY monthly member incl. SelectMember's; **no free months for an upgrader** (ticket or referral months forced to 0 on that line).
- **`splitBundleCharges(selected, held, upgradeKeys)`** moves upgrade keys into `toCharge`; `BundlePlan.upgrades`. `api/checkout` detects them after `heldMemberships` and skips the per-customer Stripe re-check for them (that check would see the monthly and refuse). Line item reads "… — first year (replaces your monthly plan)"; the line carries **`upgradeFrom: { subscriptionId, customerId, paidThrough }`** in `metadata.memberships` → `booking.payment.memberships[].upgradeFrom` (schema, no default). `free-events.ts` sends a $0 ticket with an upgrade to Stripe.
- **`startMembershipSubscription({ replaces })`** — guard ignores the replaced sub but refuses if any OTHER live one exists; creates the yearly sub (`metadata.upgradedFrom`), THEN sets the old one `cancel_at_period_end` + `metadata.cancelledReason = "upgraded_to_yearly"`, `replacedBy` (never the other order). `source: "upgrade"` on `membership_purchases` (growth report: "Upgraded to yearly with a ticket").
- **`approve.ts`** re-asks Stripe for an upgrade row: gone yearly meanwhile → release its hold; still monthly → replace it; monthly gone → start fresh. Stripe unreachable → replace what checkout recorded.
- **Webhook follows `metadata.replacedBy` first** in `otherLiveMembershipSubscription` — the old monthly may sit on SelectMember's customer, where the same-customer search can't see the replacement. Ending → record kept on the yearly, no cancelled email, no cancelled mirror.
- **An upgrade ALWAYS sets `default_payment_method`** (the ticket card, else the customer's default card; no card → the row fails rather than creating a cardless sub). SelectMember's backend reads "trialing + trial > 30 days + no default card" as a GIFTED membership. And **no `cancelled` PATCH is ever sent for the replaced monthly** — both webhook branches `break` on the `replacedBy` replacement before `mirrorToSelectMember`; their backend would otherwise turn `isSelectMember` off and email "membership has ended".
- **A CANCELLED member (still in their paid period) buying a ticket that sells the membership (decided 2026-10-22):** yearly ticket + cancelled MONTHLY → treated as an UPGRADE (`findMembershipUpgrade` now accepts a cancelling monthly; $595, year starts when the paid month ends). Any other case → the cancellation is SWITCHED BACK OFF (`reactivateHeldMemberships` → `cancel_at_period_end: false`, `metadata.reactivatedBy = bookingRef`), no charge today, it renews as before. Runs at the three CONFIRM points only (paid fulfilment, `free-events.ts`, `approve.ts`), never for a pending request, and never for keys charged on the order. **Never undoes a cancellation WE made** (`cancelledReason` `included_with_concierge` / `upgraded_to_yearly`) — re-enabling a Premium that Concierge includes would bill it twice. Disclosed before purchase: `check-email` returns `reactivations` (key + interval only) and the checkout says "Your … was set to end… Booking this ticket keeps it: it will renew at $X until you cancel."
- **A membership bought WITH A TICKET now gets its own welcome email (2026-10-23, reversing "one email per purchase").** `sendTicketMembershipWelcome` (`membership-subscriptions.ts`) → `sendMembershipStarted`, sent from `checkout-fulfillment.ts` (incl. the Stripe-created free-months branch) and `approve.ts` — only for a membership the purchase CREATED, never an upgrade, a reactivation or one already held. Premium + Concierge both; selectmember.jetzy.com must NOT send its own Concierge welcome for subscriptions carrying `metadata.membershipKey`. The ticket receipt is unchanged. Checkout + the ticket card now say "Includes Jetzy Premium" under EVERY Concierge charge (`membershipIncludesLine`), not only when a ticket sells both.
- **`check-email` returns `upgrades` as KEYS ONLY** (no dates/ids from an unauthenticated endpoint); the modal applies them only when the selected ticket is yearly and says "covering the 12 months after your current paid month ends". The receipt (`RecurringCharge.replacesInterval` / `startsAt`) states the exact dates.

### Concierge sells annually + SelectMember review fixes (IMPLEMENTED 2026-10-19)
- **Concierge Annual is its OWN Stripe product** (test `prod_UlPxrsQgIknFRQ`, $595/yr; the old misconfigured `prod_Ujacr6ekzXDpo1` is archived). `MEMBERSHIPS.concierge.alsoProductIds` lists every product that IS Concierge (both modes' ids — one from the other mode just never matches) plus env **`NEXT_STRIPE_CONCIERGE_EXTRA_PRODUCT_IDS`** (comma-separated, for any future product). Live annual `prod_UlQT3lIpJo2PK6` is built in. **Detect with `isMembershipProduct` / `membershipProductIds`; sell from `productId`.** `membershipKeyForProductId`, `hasActiveMembershipSubscription`, `hasEverHadMembership`, `findActiveSubscriptionForProduct` all match any of them.
- **Annual Concierge is sellable on tickets.** `listMembershipPrices(key)` (`premium.ts`) gathers active recurring prices across those products (skips ones missing in this mode or archived); `findMembershipPriceForInterval` and `/api/subscriptions/plan` read it, so `offersAnnual` turns on for Concierge in the ticket dialog and the buyer is quoted $595/year. Main product's default wins its interval; `getMembershipPrice` (monthly default) is unchanged. Premium has no `alsoProductIds` — byte-identical.
- **SelectMember plan name follows the interval** — `selectMemberPlanFor(key, interval)`: `select_monthly` / **`select_yearly`** (confirmed by SelectMember 2026-10-19). An annual Concierge ticket MUST be priced from the ANNUAL product (it is — that product's default price): an annual price on the monthly product would show the member as Concierge Monthly on their site and offer them an upgrade.
- **`SELECT_MEMBER_API_URL`** (server-only) is the SelectMember BACKEND — prod `https://prod-api.jetzy.com`, staging `https://test.jetzy.com`. `NEXT_PUBLIC_SELECT_MEMBER_URL` pointed at their Vercel site and every status/sync call was an HTML 404; it is **no longer read**. Unset → `VERCEL_ENV === "production"` defaults to prod, everything else to test, so a preview can never sync test data into their live records.
- **Membership lookup by email asks STRIPE** (`customers.search` + subscriptions, any product of the key) after our own records — catches SelectMember buyers with no account here. Their `/status` is a fallback trusted only with `includesPremium` or a known `plan`; a bare `active` counts only while Stripe is unreachable (a hotels-only member must not read as Concierge).
- **Webhook: a replaced subscription doesn't revoke the membership** — `otherLiveMembershipSubscription`. Monthly → annual Concierge leaves the old one ending after the new one is live; `subscription.updated` (ending) and `.deleted` now keep the record on the live one and send no "ended" email / mirror.
- **No cleanup of existing double-holders (Concierge + Premium) — by decision (2026-10-19).** Only NEW Concierge activations retire a separate Premium.

### Concierge INCLUDES Jetzy Premium (IMPLEMENTED 2026-10-19)
- **CEO: a Full Concierge member is a Jetzy Premium member — every benefit — and is billed for Concierge only.** Nothing new is STORED: no Premium subscription, no `premiumSubscription` write. The rule is DERIVED: **Premium = `premiumSubscription.active` OR `conciergeSubscription.active`.** Ending Concierge ends the included Premium by itself.
- **`MEMBERSHIPS.concierge.includes = ["premium"]`** in `src/lib/memberships.ts`. Use **`expandEntitlements`**, **`isMembershipEntitled(doc, "premium")`**, **`membershipEntitlementSource`**, **`membershipsIncluding`** — never read `premiumSubscription.active` alone to answer "is Premium" again.
- **`heldMemberships` returns ENTITLEMENTS** — a scope with `premium` also looks up Concierge (incl. SelectMember `/status`). So check-email, both checkout endpoints, `approve.ts` (releases the Premium part of a hold) and `signup-trial` all treat a Concierge member as holding Premium. `api/checkout`'s Stripe re-check does the same via `membershipsIncluding`.
- **A ticket selling BOTH bills Concierge only** — `splitBundleCharges` in `premium-bundle.ts` (the ONE split; `resolveBundlePlan`, `EventCheckoutModel`, `EventTicketsComponent`, `TicketMembershipToggles` all use it) moves Premium into `BundlePlan.included`. No line item, no subscription, no `payment.memberships` row. `approve.ts` also skips a pending Premium row beside a pending Concierge row (bookings held before this rule).
- **`/api/subscriptions/me` returns `isPremium` + `premiumVia`**; `usePremiumStatus().isPremium` reads it (badge, nav, paywall, plan cards). `current-plan` returns `includedWith: "concierge"` and the plan card shows "Included" — no price, renewal or switch. NextAuth `isPremiumSubscriber` and the public profile use `isMembershipEntitled`.
- **Standalone Premium is refused to a Concierge member** (`subscriptions/checkout.ts`, `premium/applications/start.ts`, `PREMIUM_INCLUDED_MESSAGE`).
- **Already paying for Premium, then Concierge starts → `retireIncludedSubscriptions`** (`src/lib/premium.ts`) sets the Premium sub `cancel_at_period_end` + `metadata.cancelledReason = "included_with_concierge"`. No refund — they keep the period paid for. Called from `startMembershipSubscription`, the webhook's `checkout.session.completed` (covers SelectMember's Concierge sales too) and `subscription.updated` **only on the inactive→active transition** (a member who re-enables Premium is not re-cancelled every month). Idempotent, never throws.
- **Emails:** that cancellation sends the "now included" note (`sendMembershipCancelled({ includedWith })`), NOT the win-back, and its final `subscription.deleted` sends nothing. A member cancelling their own Premium while holding Concierge also gets `includedWith` — "you'll lose Premium" would be false. Concierge ending with no separate Premium adds `alsoEnds` ("your Jetzy Premium benefits end on the same date").
- **Host side: ticking Concierge greys out Premium** in `TicketMembershipToggles` ("Included with Concierge", disabled), and `toggle` drops any membership another ticked one includes — so new tickets store `["concierge"]` alone. Tickets saved with both still work (`splitBundleCharges` bills Concierge only) and are tidied on the host's next toggle.
- **Buyer side: `check-email` returns `includedWith`** (`membershipHoldings` in `premium-eligibility.ts` — `own` vs `held`). The checkout box says "Jetzy Premium — included with your Full Concierge Membership. You won't be charged for it." instead of calling a Concierge member a Premium subscriber.
- **Shared contract — the mobile backend (apis-service) and selectmember.jetzy.com must apply the same OR wherever they decide Premium, and refuse to sell Premium to a Concierge member.** Our webhook already keeps both fields in sync for everyone on the shared Stripe account.

### Second membership: Full Concierge (selectmember.jetzy.com)

A ticket can sell **Jetzy Premium**, **Full Concierge Membership** ($59.50/mo), or **both**.
Money is taken in *our* Stripe; SelectMember is told about it so the member sees it on their
site.

**`src/lib/memberships.ts` is the registry.** `MembershipKey = "premium" | "concierge"`, each
with `label`, `productId` (env-backed: `NEXT_STRIPE_PREMIUM_PRODUCT_ID` /
`NEXT_STRIPE_CONCIERGE_PRODUCT_ID`), `userField` (`premiumSubscription` /
`conciergeSubscription`) and, for Concierge, `selectMemberPlan: "select_monthly"`. Nothing
else may hardcode a product. `membershipKeyForProductId` returns **null** for anything
unrecognised, and callers must treat that as "leave it alone".

**The bug this exists to prevent.** `webhooks/stripe.ts` never checked *which* product a
subscription was for — `if (session.subscription)` wrote `premiumSubscription`, and
`customer.subscription.updated` / `.deleted` keyed purely on customer id. One Stripe Customer
holds every subscription a user has, so adding a second product meant a Concierge purchase
would overwrite the buyer's Premium record and **cancelling Concierge would revoke their
Premium**. Every subscription branch now resolves `subscriptionMembershipKey(subscription)`
first — `metadata.membershipKey` (stamped on everything we create), else the line-item product.

**Both flows unify on "we create the subscriptions".** A Checkout Session creates at most ONE
subscription, so a ticket selling two memberships can't use `mode: "subscription"` at all, and
one subscription carrying both products would mean cancelling either cancels both. So the
immediate flow moved to the shape the approval flow already used: `mode: "payment"` with each
membership's first period as an inline one-time line item, then one subscription per product
created afterwards with `trial_end` one interval out.

- immediate → `checkout-fulfillment.ts`, right after the charge;
- approval → `api/bookings/approve.ts`, right after the capture;
- both via **`src/lib/membership-subscriptions.ts` → `startMembershipSubscription`**, which
  owns the trial arithmetic, the Stripe-side duplicate guard, the user-record write and the
  SelectMember mirror.

**Trade-off, accepted:** the immediate flow loses Stripe's atomic charge-and-subscribe. A
failure between the two leaves someone charged with no membership — recorded per product as
`status: "failed"` on the booking, visible and retryable, money never rolled back. Also, the
first period is a one-time charge rather than an invoice, so Stripe's subscription reporting
and MRR start from month two for **every** membership.

**Booking storage.** `payment.memberships: [{ key, status: pending|active|failed, amount,
priceId, interval, subscriptionId, lastError }]`. The flat `premium*` fields are deprecated but
still read — live PENDING approval bookings predate the array. Always go through
**`src/lib/booking-memberships.ts` → `bookingMemberships(payment)`**, which normalises both.

**Partial capture on approval** subtracts only the memberships the buyer has acquired since
the hold, so holding one of two still pays for the other.

**SelectMember sync** — `src/lib/select-member.ts`, best-effort, swallows its own failures
(the card is already charged; their outage must not fail a booking). Driven from the **webhook**
as well as at creation, so a cancel made in the Stripe billing portal — which never passes back
through our checkout code — still reaches them.

- outbound: `PATCH {base}/api/v1/subscription/select`, `GET .../select/status?email=`.
  `NEXT_PUBLIC_SELECT_MEMBER_URL`, optional `SELECT_MEMBER_API_KEY` sent as `x-api-key`.
- **`heldMemberships(email, scope)` consults their GET for Concierge.** Concierge has been sold
  on their site since before this integration, and those subscribers have no
  `conciergeSubscription` record here — on our own data they look like non-members, so a
  bundled ticket would charge them $59.50 for a plan they already pay for and leave them with
  two live subscriptions. `scope` is what the ticket/event actually sells, so an event with no
  Concierge ticket never reaches out (this runs behind the unauthenticated
  `/api/premium/check-email` on a debounced keystroke). A failed lookup falls back to our own
  record — never worse than not asking.
- inbound: **`POST /api/webhooks/select-member`** `{ email, status: "cancelled" }` →
  `cancel_at_period_end` on the **concierge** subscription only. **Requires
  `SELECT_MEMBER_WEBHOOK_SECRET`** in an `x-webhook-secret` header, compared in constant time,
  and refuses with 503 if the env var is missing. Theirs is deliberately open; ours can stop
  someone's billing, so it isn't. Only `cancelled` is accepted — accepting `active` would let
  their side hand out a membership nobody was billed for.

**We share a Stripe account AND the Concierge product with selectmember.jetzy.com** (confirmed
2026-09-03). Stripe delivers an account's events to every registered endpoint, so a Concierge
sold on THEIR site arrives at our webhook indistinguishable by product id from one of ours.
**`billedByJetzy(subscription, key)` in `webhooks/stripe.ts` is the discriminator** —
`metadata.membershipKey`, which `startMembershipSubscription` has stamped since Concierge
shipped and which their checkout does not set. It gates the four lifecycle **emails** and
`mirrorToSelectMember`, so we no longer send Jetzy-branded renewal/cancellation notices beside
theirs for one purchase, nor PATCH a plan and `externalSubscriptionId` onto a record they own.
It deliberately does **NOT** gate the membership write or `findActiveSubscriptionForProduct` —
the person really does hold Concierge, and seeing their subscription is what stops us selling a
second one with a bundled ticket. **Premium is left on the old behaviour on purpose**:
subscriptions predating the metadata exist (hence the product-id fallback in
`subscriptionMembershipKey`), so gating it would silence a legacy member's renewal email.
Whether they also sell Premium on this product is an open question with their dev.

Two knock-ons already existed and were the precedent for this: `membership_purchases` tags
their sales `source: "external"`, and the welcome email was already gated on
`metadata.purpose === "premium_subscription"`.

**Known gap:** the inbound cancel webhook uses `findActiveSubscriptionForProduct`, which returns
the first match — if one person somehow holds both a Jetzy-billed and a SelectMember-billed
Concierge, it could cancel either. The double-sell guard makes that unlikely, not impossible.

**Concierge is live in the ticket form.** The `HOST_SELECTABLE_MEMBERSHIP_KEYS` /
`NEXT_PUBLIC_ENABLE_CONCIERGE_TICKETS` visibility gate is **gone** — it existed only to hold the
product back until someone had watched the flow work, and a switch kept "in case" is machinery
that rots. `c8fe3cf` has it if it is ever wanted back. It was never a kill switch: checkout
always charged for Concierge, subscriptions always renewed, the SelectMember mirror was always
live. Only the checkbox was hidden.

`TicketMembershipToggles` copy is **derived from what is ticked**, via `membershipLabelList` —
it used to read "For premium members only" / "+ Jetzy Premium subscription", which becomes a
misstatement to the host the moment a Concierge ticket is possible. `toggle()` rebuilds from
the full `MEMBERSHIP_KEYS` so the stored order stays canonical. Concierge is labelled
**"(billed monthly)"** because the Billed control appears whenever Premium is ticked, and on a
both-products ticket "Annual" would otherwise read as applying to both; the annual warning names
Concierge's first month separately for the same reason.

**Other knock-ons:**
- `user.stripeCustomerId` moved to the **root** (a billing identity, not a membership).
  `getUserStripeCustomerId` reads root then either sub-doc, so no backfill.
- `/api/subscriptions/portal` and `/manage-membership` gate on **`hasBillingAccount`**, not on
  Premium. Gating on Premium told a Concierge-only member they had "nothing to manage" while
  their card was being charged monthly.
- `TicketPricing.recurring` is now an **array**. Showing one line while billing two is a price
  disclosure failure — the receipt, `/success` and the checkout modal all loop.
- react-query keys are parameterised: `["membership-plan", key]`, `["membership-status", key]`.
  A bare key would have served Concierge's price from Premium's cache.
- Per-event ticket allowance (2) is counted **per product** — two Premium tickets must not
  exhaust the Concierge allowance.
- Membership lifecycle emails take a `label` from the registry. A member of both can't tell
  which one ended from an unlabelled message.

### Annual Jetzy Premium ($200/yr) — direct and bundled

Premium is sold at two intervals. Detection never changed: `subscriptionMembershipKey` and
`findActiveSubscriptionForProduct` resolve by **product id**, so an annual subscriber is
recognised everywhere with no code aware of the interval. Only price *selection* changed.

**Reuse the existing prices — never create new ones.** SelectMember's live portal
configuration pins these exact ids in `subscription_update.products`; a second annual price
would leave their switch flow offering the wrong one. The product default stays **monthly**,
because every bundled disclosure that doesn't specify an interval reads it.

| | product | monthly (default) | annual |
|---|---|---|---|
| live | `prod_UzMR33CL777c3R` | `price_1TzNi9B7XccR5GE0JT9sMe3b` ($10) | `price_1UH2dpB7XccR5GE07ESXO7Qg` ($100) |
| test | `prod_Uxn2R9FQd5F3sp` | `price_1TxrSKB7XccR5GE0D3uPXEF5` ($10) | `price_1UGhmtB7XccR5GE0n4uLaXjp` ($100) |

Repriced from $20/$200 on **2026-09-18**; the retired ids are in the price table above. The
rule below still holds, restated: a price id cannot simply be swapped, because every portal
configuration pinning it — ours and SelectMember's — has to list the new one BEFORE the old
one is archived, or the plan-switch flow breaks for everybody.

**Direct (`/subscribe`).** `/api/subscriptions/plan` returns `prices[]` alongside the
unchanged top-level `unitAmount`/`interval`/`name`. **One price per interval, product default
wins** — Premium still has a legacy active $10/month price, and without the dedupe the
selector showed two "Monthly" options. `PlanComparison` renders the selector only when
`prices.length > 1`. `/api/subscriptions/checkout` takes `interval: "month" | "year"` and
resolves the id server-side; it **never accepts a price id from the client**, which would let
anyone subscribe at any price on the account, and it errors rather than substituting.

**Bundled tickets.** `eventTicketsSchema.membershipInterval` — no default, no enum. `undefined`
means monthly, so every pre-existing ticket is unchanged and there is no backfill. One interval
per *ticket*, not per membership: only Premium has an annual price, so a per-membership map
would be structure with nothing to say. Read it with `ticketMembershipInterval` /
`ticketMembershipIntervalById` / `selectionMembershipInterval` — never the raw field.

- `api/checkout` resolves the bundled price with
  `findMembershipPriceForInterval(key, interval) || getMembershipPrice(key)`, reading the
  interval from the **event record**, never the request body — a crafted body could otherwise
  buy an annual membership at the monthly rate. The fallback is what lets a ticket set to
  annual still sell Full Concierge, which has no annual price.
- The line's stored `interval` comes from the **resolved price**, not the request, so
  `booking.payment.memberships[]`, `approve.ts` and the receipt describe what was actually
  charged.
- **Preserve-on-omit on update**, the same rule as `requireApproval` and `memberships`. A stale
  autosave must not move an annual ticket back to monthly.
- Nothing downstream needed changing: `startMembershipSubscription` computes `trial_end` as
  `dayjs().add(1, interval)`, and `renewalAdverb` already rendered "yearly".

**Disclosures follow the ticket, not the product default.** `planPriceForInterval` (in
`usePremiumPlan.ts`) picks the price for the ticket's interval and falls back to the default
*exactly as the server does*, so the two can't disagree. It feeds both previews
(`EventTicketsComponent`, `EventCheckoutModel`); `bundleApprovalNotice(keys, interval)` and the
host-side copy in `TicketMembershipToggles` take the interval too. A modal quoting $20/month
against a $200 charge is a disclosure failure, not a cosmetic one.

`membershipInterval` must survive every hop or the UI lies while the charge is right: the two
ticket mappers in `manage.tsx`, the ticket list and the redux payload in
`EventTicketsComponent`.

**The one thing to be deliberate about:** a bundled **approval** ticket holds the first period
on the card. On annual that is a **$200 authorization** — up to **$400** at
`PREMIUM_TICKET_MAX_PER_ORDER = 2` — on a hold that expires in ~7 days, on top of the ticket.
Legitimate, but large on a $60 ticket, so the host is warned where they choose it and the buyer
is told the annual figure before purchase.

### The plan card, and switching monthly → annual

**Two configurations, not one.** `STRIPE_PORTAL_CONFIG_ID` has switching OFF (see below).
`STRIPE_PORTAL_SWITCH_CONFIG_ID` has it ON but **scoped to Premium's product and its two
prices**, and `/api/subscriptions/portal` opens it with `flow_data.subscription_update.subscription`
pinned to the member's own subscription. Both locks are kept deliberately: one Stripe Customer
holds every membership, so an unscoped update button reappears on the Full Concierge row and
bypasses SelectMember's rules.

- Create it with `npx tsx scripts/create-portal-config.ts --switch`, once per environment.
  Prices are read from Stripe at run time (one per interval, product default wins) so the
  legacy $10/month price can never become a switch target.
- **The pinned API version (2024-04-10) does not echo `subscription_update.products` in the
  response.** It IS applied — Stripe 400s on an unknown product and on a price belonging to a
  different product. Don't "fix" an apparently missing scope by widening it.
- **`flow: "switch"` verifies the subscription is Premium** (`subscriptionMembershipKey`) before
  pinning the flow, even though the id comes from our own record.
- **Env var unset → the ordinary portal opens.** An update flow against a switching-disabled
  configuration is a hard Stripe error, so a missed deploy must degrade, not break.
- **Only monthly members are offered the switch** (`canSwitch`, decided server-side). Moving off
  annual mid-term leaves an unused credit on the customer and nothing here refunds cash.

**`GET /api/subscriptions/current-plan`** answers "which plan", live from Stripe. The interval is
deliberately **not stored** — a copy goes stale the moment someone switches in the portal. It is
its own route rather than a field on `/api/subscriptions/me`, because `/me` is polled by the
navbar on every page through `usePremiumStatus` and a Stripe round-trip does not belong behind a
page view. Best-effort: a Stripe failure returns the stored renewal date with no interval, and
the card then shows status + "Manage in Stripe" without offering a switch.

**`PlanComparison` renders both surfaces** — `/subscribe` and `PremiumPaywallModal` — in both
states. The modal previously passed no `prices` at all, so annual was unreachable from the door
most people use; it now shares `useMembershipPlan("premium")` with the page, which means one
cache entry and one formatter.

**The struck-through figure is a real former price (2026-09-18).** It used to be
`COMPARE_AT_MULTIPLIER = 2` — a $400/$40 nobody was ever billed, matching
selectmember.jetzy.com by CEO decision (2026-08-18). The reprice from $20/$200 to $10/$100 made
the honest version of the same claim available, so `FORMER_PRICES = { month: 20, year: 200 }`
now backs it and the saving is **computed** from the pair rather than asserted. A struck price
is expected to be a genuine recent selling price, and this one is.

**It expires by itself.** `LAUNCH_OFFER_ENDS` (2026-12-18) — past that date `formerPrice`
returns null, the strike-through and the badge stop rendering, and the card states the price
plainly. A "was" price that is months stale is precisely the claim this replaced. Extending the
window is a CEO decision. `LAUNCH_DISCOUNT_LABEL` in `send-grid.ts` makes the same claim inside
the CEO's verbatim welcome and win-back copy and does **not** expire on its own.

**The alternate-interval line lost its badge.** "or $10/month — 50% Off" sat beside the annual
card and implied monthly was the better buy, when twelve months of it is $120 against $100. It
reads "or $10/month · was $20" — the saving measured against that interval's own former price,
which is the only comparison that says anything true about it.

**An accepted invite code prices the card at $0** (CEO, 2026-09-02). The `trial` prop
(`{ months, label, chargesFrom }`) is set by all three callers — `/premium`, `/subscribe`,
`PremiumPaywallModal` — from the same debounced invite check that writes `inviteAccepted`, and
when it is present the headline becomes **$0**, the struck-through figure becomes the **real**
rate being waived (the current $10 / $100, not the `FORMER_PRICES` compare-at), the green badge becomes the offer
label ("1 Month Free"), and a new line states **"Then $20/Month from Oct 2, 2026. Cancel any
time."** Before this the card still read "$20 /Month" with a code applied — it disagreed with
what checkout was about to charge, and the free month appeared only in a small line under the
field that buyers scrolled past.

- **`trialApplied` requires a known `amount`.** With no rate loaded there is no "then $X from
  date" to write, and $0 with nothing after it would be the entire disclosure.
- **The callers clear `trial` at the top of every run of the invite effect**, so a code being
  retyped or re-checked never leaves a stale $0 on screen, and the `"Invite code applied."`
  fallback (which carries no months) sets it to null.
- **The line at the price does not replace the green line under the field.** That one confirms
  the code was accepted; this one prices it, where the price is actually read.
- The alternate-interval sale block ("$200/Year — Save Even More · 50% Off + 2 Additional
  Months Free") stays visible with a code applied, by decision.

**The annual pitch is the CEO's copy** (2026-09-02) — "Save Even More with Annual Membership /
Get 2 additional months FREE when you choose an annual membership. / $200/year — 12 months for the
price of 10!" Every figure is derived: the months free from `annualMonthsFreeOnSale`, and "the
price of 10" from twelve minus it. It renders only while monthly is the selected interval; with
annual selected the alternate is monthly and the plain "or $20/month · 50% Off" fallback shows.

**Cancelling has its own line, and it is the link.** It used to be three words on the end of the
billing line ("…from Oct 2, 2026. Cancel any time."), which reads as part of the charge and
pointed at nothing. The card now renders **"Cancel anytime by clicking here"** under the
price in the buying state (CEO's wording, 2026-09-03) — link to `ROUTES.manageMembership`, `target="_blank"` because this card is shown
mid-purchase on three surfaces and navigating away discards the form. Said ONCE: `trialDisclosure`
in `src/lib/invite-trial.ts` no longer appends "Cancel any time." to the invite-field line. A
member sees no such line — they have "Manage in Stripe".

**The switch button says what the switch is worth**: `Get 2 more free months by switching to
yearly`. The number comes from **`annualMonthsFreeOnSale`** — the prices on sale, $20/month
against $200/year — and deliberately **not** from `annualMonthsFree`, which is computed against
the member's own rate and would read "0" for a legacy $10/month member. The two months are a
property of what annual costs, not of what a given member pays (CEO, 2026-09-02). Still derived,
never hardcoded; the `Switch to {label}` fallback is unreachable in practice, since with no
annual price there is no switch target and the button does not render. The trial paragraph below
it keeps the member's own figures, because it names exact amounts. And the trial panel's annual paragraph now
answers the question that button raises directly — *"Switch to yearly and your free trial stays
active until {date} — you'll then be charged US$200/year instead of US$240. That's 2 months
free."* It replaces the earlier "Want to save even more?" wording (CEO, 2026-09-02). The
**cardless** trial branch is untouched: Stripe simply ends that trial, so no "you'll then be
charged" sentence may appear there. The claim that the trial survives is only true because
`STRIPE_PORTAL_SWITCH_CONFIG_ID` carries `trial_update_behavior: "continue_trial"`.

### Billing portal is scoped — no plan switching (`STRIPE_PORTAL_CONFIG_ID`)

`/api/subscriptions/portal` used to create sessions with no `configuration`, falling through to
the Stripe **account default**, which has `subscription_update` enabled. That offered an Update
button on the **Full Concierge** row as well as Premium — letting a member change a Select plan
through our surface, bypassing SelectMember's upgrade-only rules, proration preview and upgrade
email, and (because apis-service's webhooks are disabled) never reaching Mongo.

Our own configuration per environment: `subscription_update.enabled: false`,
`subscription_cancel.mode: "at_period_end"`, created by
`npx tsx scripts/create-portal-config.ts` so both environments are reproducible rather than
hand-clicked. `STRIPE_PORTAL_CONFIG_ID` is passed when set and **falls back to current
behaviour when absent**, so a missing var degrades rather than breaks.

**Do not touch the Stripe account default** — SelectMember depends on it existing. Cancel stays
enabled on both products: cancellation is the member's right, and a Concierge cancellation from
our portal already mirrors back via `mirrorToSelectMember`.

*If a switch flow is wanted later*, the pattern is a second configuration scoped to Premium's
two prices, opened with `flow_data` pinned to the member's Premium subscription — `flow_data` is
what makes Concierge unreachable by construction.

### Jetzy Premium member discount — resolved by EMAIL, not session (SUPERSEDED)

> Retained for context on pre-existing bookings. The discount described below no longer runs —
> see the section above. Booking fields `premiumMemberDiscountApplied` /
> `premiumMemberDiscountPercentage` remain readable so old receipts still itemise.

A premium event (`event.premium`) is open to everyone; a subscription just unlocks
`event.premiumMemberDiscountPercentage`. Eligibility used to be read off the NextAuth session
(`if (buyerId)` in `checkout/index.ts`, no `else`), which broke three ways at once: a guest who
pays for Premium got nothing silently, a logged-in member who typed a different email got a
discount on a booking belonging to that other address, and the modal preview could quote a
total Stripe never charged.

**The email typed into the checkout form is now the sole authority**, logged in or not. It is
the address the booking, ticket, QR code and auto-created Jetzy account all attach to, so it is
the only identity that cannot disagree with itself.

- **[src/lib/premium-eligibility.ts](src/lib/premium-eligibility.ts)** — `isPremiumEmail`,
  `resolveMemberDiscountPercentage`. **Server only**: it loads the user models.
- **[src/lib/premium-discount.ts](src/lib/premium-discount.ts)** — `eventMemberDiscountPercentage`,
  pure and isomorphic. React components import **this** one. Keeping them apart is what stops
  mongoose reaching the client bundle.
- **The email lookup MUST be a case-insensitive regex.** Neither `Users.email` nor
  `EventUsers.email` declares `lowercase: true` — same trap as `Bookings.customerEmail`. An
  exact match silently misses every subscriber who signed up with a capital letter.
- Both user collections are searched (`Users`, then `EventUsers`), mirroring `findUserRecord`
  in [premium.ts](src/lib/premium.ts).
- **A failed lookup fails the checkout** (500), it does not fall through to full price. The
  buyer was quoted a discounted total; charging them in full is worse than a retry. Same rule
  as the coupon-creation branch.
- Session is still read for `metadata.bookerUserId`, and drives only two UI things: prefilling
  the email, and the amber "this isn't the email on your Premium account" nudge.

**`POST /api/premium/check-email`** `{ email, eventId }` → `{ isPremiumMember, discountPercentage }`.
Unauthenticated by necessity — a guest subscriber has no session. **Preview only**; both
checkout endpoints resolve again server-side.

> **Accepted trade-off:** this lets an unauthenticated caller learn whether an address has a
> Premium subscription, and claim a member rate using someone else's. Deliberate product
> decision. Mitigations: it answers `false` without touching the user collections unless the
> event actually offers a member rate, returns no PII, and is rate-limited per IP. The ticket
> still goes to the typed address, so a discount claimed on a stranger's email buys a ticket
> you never receive.

**Client states** in [EventCheckoutModel.tsx](src/components/EventCheckoutModel.tsx), debounced
500 ms on the email field exactly like the referral field: unchecked → gray "members save X%";
member → green "X% off applied"; not a member *but* session is premium → amber mismatch +
"Use `<session email>`" button; not a member → gold Subscribe promo.

[EventTicketsComponent.tsx](src/components/EventTicketsComponent.tsx) shows a **session-based
preview** — it has no email field. Its running total now applies the member rate (it used to
show discounted per-ticket prices above an undiscounted total) and is labelled "confirmed at
checkout" so the modal correcting it reads as expected.


### A bundled ticket may be free

The rule that a ticket selling a membership must cost more than $0 has been reversed. The
membership is the product; the ticket price is independent of it. A $0 bundled ticket means:

- **non-member** → Stripe, paying for the membership alone, ticket at $0;
- **existing member** → instant free registration, because there is nothing to collect.

The old justification — "a subscription needs a real charge to start against" — did not hold.
The subscription starts against the card saved by `setup_future_usage`, which rides on the
membership's own line item, not on the ticket's.

**What was removed.** `validateTicketBundles` (deleted from
[src/lib/event-tickets.ts](src/lib/event-tickets.ts) along with its call sites in
[update.ts](src/pages/api/events/[eventId]/update.ts) and
[tickets/index.ts](src/pages/api/events/[eventId]/tickets/index.ts)), the `superRefine` in
[api/events/create.ts](src/pages/api/events/create.ts), and the submit guards in both console
forms. `bundleFreeTicketMessage` / `BUNDLE_FREE_TICKET_MESSAGE` are gone; **`bundleFreeTicketNotice`**
replaces them, and `TicketMembershipToggles` renders it in amber as guidance rather than in red
as an error — the host is being told what a free bundled ticket does, not stopped from saving one.

**The $0.50 floor is untouched.** `isBelowStripeMinimum` is `> 0 && < 0.5`, so exactly $0 always
passed it; $0.01–$0.49 is still refused everywhere it was before.

**The branch became two-sided, so neither side is trusted to be final.** Which path a free
bundled ticket takes depends on whether the buyer already holds the membership, and the client
knows that only from `heldByEmail` — a debounced lookup of the address typed in the form, whose
`null` (not answered yet) reads as "charge nothing". `EventCheckoutModel` therefore splits into
`submitFreeOrder(mayFallBack)` and `submitStripeOrder(mayFallBack)`, each hopping to the other
**once** on the server's own verdict rather than dead-ending on a message the buyer cannot act on:

- free → Stripe on **`data.needsCheckout`**, now attached to the existing `stillOwed` 400 in
  [free-events.ts](src/pages/api/checkout/free-events.ts);
- Stripe → free on **`data.freeOrder`**, a new short-circuit in
  [api/checkout/index.ts](src/pages/api/checkout/index.ts) when `chargePricing.total === 0` and
  no membership line is chargeable. It fires when the server's `hasActiveMembershipSubscription`
  check — which asks Stripe, not Mongo — finds the buyer already holds what the client thought
  was owed.

`mayFallBack` is false on the hop back, so the two can never ping-pong.

**Why `api/checkout` must refuse to open a $0 session.** It would carry `payment_intent_data`
with no PaymentIntent behind it. `fulfillCheckoutSessionById` classified that as `"not-payable"`,
and the webhook discards the reason — a checkout the buyer completed, with no booking, no email
and no log line.

**Belt and braces at fulfilment: `isSettledWithoutCharge`.** `isSubscriptionSettled` was gated on
`!!subscriptionId`, which a payment-mode bundle never has. A `complete` session with
`payment_status: "no_payment_required"` now fulfils — as **CONFIRMED**, since PENDING means
"awaiting the host" and only a hold is, and with **no `payment.status`**, so `bookingMoneyState`
reads it as `free` instead of telling the guest $0 was charged and kept. That is the shape
`free-events.ts` already writes for the same situation.

**Verified against Stripe in test mode:** a `unit_amount: 0` price used as a line item beside a
$20 `price_data` membership line is accepted in `mode: "payment"`, with and without
`capture_method: "manual"`; `amount_total` comes back as the membership alone. The free ticket
therefore still appears on the Stripe page rather than being hidden from the buyer.

Buyer-facing disclosure needed no change: `buildTicketPricing` already produces `total: 0`, the
recurring line and `dueToday: 20`, and the ticket card already renders "$0.00" above
"+ Jetzy Premium $20/month — confirmed at checkout".

### Email-verified ticket checkout (2026-11-18)

CEO: booking a ticket verifies the buyer's email with a code, which **creates their Jetzy account and signs them in**; the step takes name, email and phone, and the Terms page §1.1 says "By signing up for this ticket, you create an account at Jetzy." (in the Terms, not on the checkout form — decided 2026-11-18)

- **Server rule (`src/lib/checkout-identity.ts`, `sessionMayBookAs`)**: `api/checkout` and `api/checkout/free-events` accept a booking only from a session signed in AS the checkout email (case-insensitive); **admins / super admins are exempt** so they can book for a guest. Otherwise 401 `{ data: { needsVerification: true } }`, checked **before** `createOrUpdateUser` writes anything. Before this, `free-events` would register any address for anyone who called it.
- **Code endpoints** `api/checkout/send-code` / `verify-code` mirror `api/premium/*-code`: the backend login code (`purpose: "ticket"`, `source: "web_ticket"` — the backend stores `signupSource` as a free string and maps an unknown purpose to its neutral "login" email, checked in `jetzy-nodejs-backend`), our own code store (`purpose: "ticket"`, `eventId: null`) only on a backend outage. A correct backend code creates the account through `AuthLib.createUser()` with the typed name and returns a real accessToken inside the magic token.
- **Modal (`EventCheckoutModel.tsx`)**: `checkoutStep` is `details → verify → questions`. Verification runs after the details checks; skipped when `sessionMayBookAs` already holds. `confirmEmailCode` → `signIn("credentials", { magicToken, redirect: false })` → questions or `placeOrder()` (the old free/Stripe tail, shared). **A signed-in buyer who types another email is switched to the verified account** (decided 2026-11-18). On a switch only `sessionStorage.api_token` is removed — never `destroySession`, which clears ALL sessionStorage and would drop the app-return marker and stored referral code mid-checkout; `SessionSync` writes the new token. A `needsVerification` reply from either endpoint (stale session) drops the buyer into the code step instead of an error; `CreateCheckoutSessionThunk` RESOLVES that one verdict, since a rejection is serialized down to its message and toasted.
- **Profile gate held** during checkout (`useHoldProfileGate(showCheckout || leavingForPayment)`) and on `/success`. `leavingForPayment` covers the Stripe redirect: `submitStripeOrder` closes the pop-up a moment before `window.location.href` moves, and releasing the hold there flashed the profile form for a second (QA, 2026-11-18). A `pageshow` with `persisted` (Back from Stripe, bfcache) clears it. The checkout's dark text inputs carry `[color-scheme:dark]` so the browser's own autofill icon (Safari contact card, Chrome key) renders light instead of vanishing, so a brand-new account's empty profile doesn't cover the order or the check-in QR; it shows on the next page.
- **Phone onto the account**: `createOrUpdateUser` sets `phone` on an existing `users` doc only when it has none — never overwrites one.
- **Known, not changed**: `createOrUpdateUser` still upserts the whole `usersettings` default block on every checkout (pre-existing), so a returning account's settings are reset to those defaults each time it books.

### `free-events.ts` is a real checkout path, not a shortcut

Two things changed together here:

- **Free-vs-Stripe is decided on what is DUE** (`pricing.dueToday ?? pricing.total`), not the
  ticket prices. An order discounted to exactly $0 has nothing for Stripe to do — and an
  approval order asking Stripe to authorize $0 with `capture_method: "manual"` is rejected
  outright, which surfaced as an opaque failure at the very end of checkout.
  `isBelowStripeMinimum` deliberately treats $0 as free, so it never caught this. `dueToday`
  rather than `total`, because a membership's first period is due even when the ticket is not.
  Since a bundled ticket may be free, **neither side of the branch is final** — see below.
- **The endpoint no longer trusts the request body.** It issues a booking with no payment step,
  so a client-supplied price was a client-supplied authorization: a crafted POST booked a paid
  ticket for free. `resolveOrder` rebuilds names, prices and the subtotal from the event
  record, aborts on a ticket id that isn't on the event (an unknown ticket must not quietly
  contribute $0), re-validates the referral code, resolves the member rate by email, and
  **rejects anything where `pricing.total !== 0`**.

It now records `referralCode`, `discountAmount`, `referralDiscountPercentage`,
`premiumMemberDiscountPercentage` and `premiumMemberDiscountApplied` — matching what
`checkout-fulfillment.ts` writes — and increments referral usage on the **confirmed** branch
only. Approval-pending bookings must not burn a use; that latch belongs to `bookings/approve.ts`.

**[src/lib/referral-validation.ts](src/lib/referral-validation.ts)** (`validateReferralCodeForEvent`)
is now the single server-side referral check, shared by both checkout endpoints. The public
`referral-codes/validate` route is only a modal preview and proves nothing — a code can be
deactivated or exhausted between the green tick and submit.

### Stripe's $0.50 minimum charge

Stripe refuses any charge under **50¢ USD**, manual-capture approval holds included. A ticket priced at $0.20 looked fine everywhere until a buyer reached checkout, where session creation threw and they saw a generic 500.

- `STRIPE_MIN_CHARGE_USD`, `isBelowStripeMinimum`, `BELOW_MIN_PRICE_MESSAGE` live in [src/lib/ticket-pricing.ts](src/lib/ticket-pricing.ts) — pure, so forms and APIs validate identically. **$0 is free and always allowed**; only $0.01–$0.49 is rejected.
- Enforced in both ticket modals ([create.tsx](src/pages/console/events/create.tsx), [manage.tsx](src/pages/console/events/[eventId]/manage.tsx)) and in the `price` zod field of [create.ts](src/pages/api/events/create.ts) and [update.ts](src/pages/api/events/[eventId]/update.ts). The server check is the real guard — the mobile app posts the same schema. Re-saving an event with a legacy sub-minimum ticket is blocked until it is repriced.
- [checkout/index.ts](src/pages/api/checkout/index.ts) guards the **order total** separately, because form validation cannot see events already saved at a bad price, nor a discount dragging a valid total under the floor ($2.00 × 90% referral = $0.20). It prices from the event record, not the request body.
- The route's 500 handler now sets a **top-level `message`** alongside the nested `error`. `ServerErrors` in [_toaster.tsx](src/lib/_toaster.tsx) reads only `err.message`, so previously every failure here surfaced as "Something went wrong. Please try again."
- `unit_amount` uses `Math.round(price * 100)` in all three price-creating routes. Unrounded, `19.99 * 100` is `1998.9999999999998` and Stripe rejects a non-integer.

### Custom event slugs

Hosts choose their own event URL, stored on `slug` (`String, required, unique, index`). Renaming retires the old value into `previousSlugs` rather than discarding it — see **Retired slugs** below.

**All slug logic lives in [src/lib/event-slug.ts](src/lib/event-slug.ts)** — `validateEventSlug`, `slugifyFromName`, `buildUniqueSlug`, `slugTakenFilter`, `nextSlugHistory`, `findEventByPreviousSlug`, `escapeForRegex`, `withQuery`, and the URL builders `eventPath` / `eventUrl` / `eventAlbumPath` / `eventAlbumUrl`. Isomorphic apart from the three that take the Mongoose model as an argument, so the forms and the API validate identically.

**Permissive by design.** Spaces, accents, `&`, `.`, `_`, emoji are all allowed. Only characters that cannot survive a URL path are rejected, each with a message naming the character: `/` (Next matches one path segment), `?` and `#` (terminate the path), `%` (breaks percent-decoding), `\`, and control characters. Also rejected: `RESERVED_SLUGS` (route names that would shadow `/[slug]` — `login`, `console`, `api`, `profile`, …) and **any 24-hex string**, which would be ambiguous with the ObjectId fallback at [[slug].tsx:259](src/pages/[slug].tsx#L259).

**Blank slug derives from the event name** — `slugifyFromName` strips HTML, folds accents (`Fête` → `fete`), drops apostrophes, and hyphenates; falls back to `generateRandomId(10)` when nothing usable remains (e.g. an emoji-only name).

**Uniqueness is CASE-INSENSITIVE.** The page lookup falls back to a case-insensitive regex, so `MyEvent` and `myevent` would resolve to each other and must not coexist. `buildUniqueSlug` appends `-2`, `-3`… and deliberately **does not filter `isDeleted`** — the unique index has no partial filter, so a soft-deleted event still holds its slug; filtering would report "available" then throw E11000.

**A retired slug counts as taken.** `slugTakenFilter(value)` is the single source of that rule — `{ $or: [{ slug: rx }, { previousSlugs: rx }] }` — shared by `buildUniqueSlug` and `/api/events/slug-available`. Letting a new event claim a retired slug would silently kill the redirect pointing at it.

- **create.ts** — `slug` optional in zod; supplied → validate + uniquify, blank → derive from name. The `generateRandomId(10)` last resort now goes through `buildUniqueSlug` too, because it can no longer see what's taken from the id alone.
- **update.ts** — `slug` optional; **omit means unchanged** (a stale client or autosave can never blank it); uniquify with `excludeEventId` so a no-op save doesn't bump the slug to `-2`. On a real change it also writes `previousSlugs`.
- Both catch `E11000` → friendly message instead of leaking Mongo's text through the 500 handler.
- **`/api/events/slug-available`** (GET, session required) backs the form's debounced availability check, with a distinct message when the clash is with a retired slug.
- `clone.ts` still uses `generateRandomId(10)` — a clone shouldn't guess a URL — but now via `buildUniqueSlug`.

**UI** — shared [EventSlugField.tsx](src/components/events/EventSlugField.tsx) on both create and manage, rendering an `events.jetzy.com/` prefix, live validation and availability.

### Retired slugs (old links keep working)

Renaming an event used to **hard-404 every link already in circulation**: RSVP buttons in emails already sent, printed QR codes, links pasted into chats. It happened in production — marketing mailed `/f3Bs01E5nk`, the host later changed the URL to `/ExclusiveJetzyPicnic`, and the mailed link died. Only the raw `/{objectId}` deep link survived a rename.

- **Schema:** `previousSlugs: [String]` on [src/models/events/index.ts](src/models/events/index.ts), with `eventsSchema.index({ previousSlugs: 1 })`. Additive and optional, so the mobile app sharing this collection is unaffected. Deliberately **not** unique-indexed — uniqueness has to hold across `slug` *and* `previousSlugs` together, which a multikey unique index can't express; that rule lives in `slugTakenFilter` instead.
- **Recording:** `nextSlugHistory(currentSlug, newSlug, history)` returns the new array, or `null` when the slug isn't really changing so `update.ts` can leave the field out of the `$set` (preserve-on-omit is unchanged). **Reverting to a former slug removes it from the history** — otherwise the event would list its own live slug as an alias. Capped at `MAX_SLUG_HISTORY` (20), oldest dropped.
- **Serving:** `findEventByPreviousSlug` runs in [[slug].tsx](src/pages/[slug].tsx) as stage 3.5 — **only after every current-slug lookup has missed**, because a live slug must always outrank another event's alias (legacy rows predate the uniqueness rule). Same stage in [[slug]/album/[albumId].tsx](src/pages/[slug]/album/[albumId].tsx). Both sit before the ObjectId fallback, which is safe since `validateEventSlug` rejects 24-hex strings.
- **307, not 308.** Browsers cache a permanent redirect indefinitely; a later rename — or a revert — would be unfixable for anyone who had followed the old link once.
- **Query strings survive the hop** via `withQuery(path, context.query, [dynamic params])`. Old links carry `?invite=true` deep links and `?ref=` referral codes; dropping them would quietly change what the visitor lands on.
- **Backfill for links that broke before this shipped:** `npx tsx scripts/backfill-event-slug-alias.ts --slug <current> --alias <old> [--dry-run]`. It **refuses** rather than guesses — aborts if the alias is another event's live slug (that link works today and must not be hijacked), if another event already retired it, or if it isn't a valid slug. Also runs `createIndex` explicitly, since the connection sets `autoIndex: false`; never `syncIndexes()`, which would drop indexes created by the mobile app or admin portal.

**Every slug URL is now encoded.** ~20 sites previously interpolated the slug raw, safe only because slugs were `[A-Za-z0-9]{10}`. Always use `eventPath`/`eventUrl` — never `` `${base}/${slug}` ``. Note `send-grid.ts` imports them **aliased** (`buildEventUrl`) because several functions declare a local `eventUrl`.

**Non-obvious:** [analytics/events.ts](src/pages/api/analytics/events.ts) matches `eventPath(event.slug)` against `PageView.page`. The browser records the *encoded* path, so a raw comparison would silently report zero views for any slug containing a space.

### Require Approval (free AND paid tickets)

**Scope: per-ticket, not per-event.** `eventTicketsSchema.requireApproval` is a `Boolean` with **no default** — `undefined` means "inherit `event.requireApproval`". That tri-state is what makes the change backward compatible with zero migration; adding `default:false` would pin every legacy ticket to OFF on its next save. The event-level flag is retained and relabelled in the UI as "Default for tickets that don't set their own".

Resolve it **only** through [src/lib/ticket-approval.ts](src/lib/ticket-approval.ts) — `ticketApprovalFlag`, `ticketRequiresApproval`, `eventHasAnyApprovalTicket`, `eventRequiresApprovalForAllTickets`, `selectionRequiresApproval`. Never read `event.requireApproval` raw.

The old "force `requireApproval=false` when every ticket is paid" rule in `create.ts`/`update.ts` is **removed**. `update.ts` instead does **preserve-on-omit** on the per-ticket flag (incoming → existing → unset) so a stale-client autosave can't wipe overrides.

**Paid approval = authorize, don't charge.** Ticket selection is single-select (one ticket type per checkout, [EventTicketsComponent.tsx](src/components/EventTicketsComponent.tsx)), so the selected ticket alone decides the mode — mixed carts are impossible.
- [checkout/index.ts](src/pages/api/checkout/index.ts): when the selection needs approval, the Checkout Session gets `payment_intent_data.capture_method:"manual"` + `submit_type:"book"` + `custom_text.submit`, and metadata gains `bookingRef` + `requiresApproval`. `payment_intent_data.metadata` duplicates those because `payment_intent.*` webhooks carry PI metadata, not session metadata. `success_url` gains `&approval=1`.
- Approve → `paymentIntents.capture()`. Reject/cancel → `paymentIntents.cancel()`. **Authorizations expire in ~7 days** and are then unchargeable — this is a known, accepted limitation, surfaced in the UI, with no re-charge fallback.

**Booking money state lives in `booking.payment`** (new sub-doc on [bookings.ts](src/models/events/bookings.ts)): `checkoutSessionId`, `paymentIntentId`, `captureMethod`, `status` (`authorized|capturing|captured|canceled|expired|failed`), `amount`, `authorizedAt`, `authExpiresAt`, `capturedAt`, `canceledAt`, `lastError`. Absent on free bookings and everything predating this feature — always use `payment?.`.

**`BookingStatus` is unchanged and still means "awaiting approval".** Money state is orthogonal and lives in `payment.status`; a free pending booking is `{PENDING, payment:undefined}`, a paid one `{PENDING, payment.status:"authorized"}`. Expired holds use the previously-unused `FAILED`. [booking-status.ts](src/lib/booking-status.ts) gained `FAILED` to `isCancelledBooking` plus `isAuthorizedHold` / `isCapturedBooking` / `isCaptureFailed` / `isHoldExpired` / `holdTimeRemaining`.

**Fulfilment moved to [src/lib/checkout-fulfillment.ts](src/lib/checkout-fulfillment.ts)** (`fulfillCheckoutSessionById`), called from **both** [checkout/confirm.ts](src/pages/api/checkout/confirm.ts) and the Stripe webhook, idempotent via the unique `bookingRef` + `E11000` catch. Reason: with manual capture, a buyer who never returns to `/success` would otherwise leave a live card hold with no booking row anywhere — invisible, unapprovable, silently released a week later. Side benefit: fixes the pre-existing duplicate-booking / duplicate-referral-increment bug on `/success` reload. Approval orders skip `updateEventTracker()` and defer the referral `usageCount` increment to approve time.

**Webhook** ([webhooks/stripe.ts](src/pages/api/webhooks/stripe.ts)) now also handles `checkout.session.completed` with `mode:"payment"`, plus **`payment_intent.canceled`** (`cancellation_reason:"automatic"` ⇒ `FAILED`/`expired` + guest and host emails — the authoritative expiry signal) and `payment_intent.payment_failed`. **Subscribe `payment_intent.canceled` in the Stripe Dashboard per environment.**

**approve.ts order: capacity check → atomic latch → capture → confirm.** Capacity first so a refusal never follows a capture (no refund tooling exists). Capture before confirm because the failure modes aren't symmetric: confirm-then-fail leaves a confirmed booking with an emailed QR and no money; capture-then-fail leaves `PENDING`/`capturing`, which a retry self-heals via `payment_intent_unexpected_state` → `succeeded`. Capture failure leaves the booking **PENDING** with `payment.status:"failed"` so it stays visible and retryable. `reject.ts` refuses outright if the PI already succeeded rather than stranding a charge. `cancel.ts` releases outstanding holds and now only decrements the tracker for bookings that actually consumed capacity.

**Emails** ([send-grid.ts](src/lib/send-grid.ts)) — all payment blocks are conditional, so free flows render byte-identically:

| Trigger | Guest | Host |
|---|---|---|
| Request submitted | `sendApprovalPending` + hold amount/deadline | `sendAdminApprovalNotice{kind:"request", amountOnHold, holdExpiresAt}` |
| Approve → charged | `sendTicketConfirmation{approvalContext, amountCharged}` | `{kind:"approved", amountCharged}` |
| Approve → charge fails | none (nothing settled) | none (synchronous; the red toast is the notification) |
| Reject | `sendApprovalRejected{reason:"declined", payment}` | none |
| Hold expires | `sendApprovalRejected{reason:"expired", payment}` | **`{kind:"expired"}`** — the only fully async path |

**Approvals UI** `src/components/console/ApprovalRequests.tsx` — one query, partitioned client-side into **Pending** (Payment + Expires columns, sorted soonest-expiring first, 48h warning strip, Approve disabled on expired holds, "Retry charge" + inline error on capture failure) and **Processed** (`Charged $X` / `Declined — released` / `Hold expired — never charged`). Without the Processed view a booking vanishes on approval and nothing tells the host whether the card was charged. Gating everywhere is `eventHasAnyApprovalTicket`, not `event.requireApproval`.

**`/success`** renders a pending-approval variant (amber, "Request Submitted", hold explanation, Total → "Amount on hold"). Its `payment_status !== "paid"` guard now exempts approval orders — every one of them hits it otherwise.

**Revenue split:** `manage.tsx` ticket rollups separate `revenue` (captured) from `onHold` (authorized) — authorized money is not collected money.

**Public event page admin panel** ([HostedEvents.tsx](src/components/HostedEvents.tsx), `Bookings & Waiting List`): the Approvals tab button carries a pending count badge plus a red `!` when any hold expires within 48h. `EventBookings` rows use `BookingStatusPill` — `pending · $X on hold` (amber) / `charged` (green) / `charge failed` / `hold expired` — instead of painting every non-cancelled status green, and the expanded row shows a payment panel with the hold deadline, capture timestamp, or `lastError`. The amount turns amber while only authorized.

**Newest bookings on top (2026-11-17, CEO ask).** `event-bookings.ts` (the panel above) sorts `{ createdAt: -1, _id: -1 }` — it had no sort and returned natural (≈ oldest-first) order. The Manage Event **Guests** tab puts the **latest booking on top** (`buildGuestRows` in `src/lib/guest-rows.ts`): everyone with a booking first, by their newest booking's `createdAt` regardless of status, then invited-only people by `invitedAt`, newest first. This replaced the pending → invited-only → booked → cancelled bands — pending requests are no longer pinned to the top. Deliberately unchanged: the Approvals pending queue (soonest-expiring first), `/console/bookings/[eventId]` and `/api/bookings/mine` (already newest first), and `/api/get-bookings` (every consumer re-sorts client-side).

**Public ticket list** shows a per-ticket pill (`Approval required · card authorized, charged on approval` for paid) and the event-level banner distinguishes "every ticket" from "some tickets". The CTA reads **Request to Book** when the current selection needs approval. `[slug].tsx` serialises via `event.toJSON()`, so per-ticket flags reach the page unmodified.

**Both booking-list endpoints were unauthenticated and are now admin-or-owner with Stripe ids projected out**: [get-bookings.ts](src/pages/api/get-bookings.ts) and [events/[eventId]/event-bookings.ts](src/pages/api/events/[eventId]/event-bookings.ts).

- Manage `getServerSideProps` passes `isAuthorized` (admin OR event owner); the Approvals tab shows a "sign in as admin/host" message when false. `?tab=approvals` deep-links to the Approvals tab (tabIndex 6). Guests & Bookings tables show Pending Approval (yellow) / Rejected (red) badges.
- Location safety: pending email never contains location; only the approval-confirmed email reveals it (always, regardless of `locationDisclosedAfterBooking`). Public page never shows a hidden location on-page.
- **Gotcha:** [bookings.ts](src/models/events/bookings.ts) caches the compiled model (`dbconn.models["Bookings"] || …`). After a schema edit a hot-reloaded dev server keeps the old model and **silently drops every `payment` field with no error** — restart the dev server.

### Jetzy Premium application gate — questions, card setup, admin review (IMPLEMENTED)

Runs BEFORE checkout on the **standalone** Premium purchase (`/premium`, `/subscribe`, `PremiumPaywallModal`) when the buyer types **no invite code** — a ticket-bundled Premium purchase is untouched. Admin toggle, **default OFF**; flip it on at `/console/admin/premium-settings` once the question list is right.

- **`src/models/premium-application-settings`** — singleton (`key:"default"`): `enabled`, `questions: ICustomQuestion[]` (same subdocument shape as an event's custom questions, [src/models/events/types.ts](src/models/events/types.ts)). Seeded on first read with LinkedIn / Instagram / Website ([src/lib/premium-application.ts](src/lib/premium-application.ts) `DEFAULT_APPLICATION_QUESTIONS`), all editable/removable, plus arbitrary admin-added ones.
- **`src/models/premium-applications`** — one row per application: `status: awaiting_card → under_review → approved | rejected`, `answers[]`, `stripeCustomerId`, `paymentMethodId`, `trialMonths` (resolved and STORED at card-setup time, not re-derived at approval — same "price/terms locked in at the deal" rule as a referral-granted trial).
- **Flow**: questions (`PremiumApplicationQuestions.tsx`) → `POST /api/premium/applications/start` (creates the row) → `POST /api/premium/applications/checkout` (Stripe `mode:"setup"` session — collects a card, **never charges**; the fourth session shape, same as the free-ticket-plus-free-months case in `api/checkout/index.ts`) → `GET /api/premium/applications/confirm` (fast path) + the webhook's `purpose==="premium_application"` branch (authoritative), both calling the same idempotent `fulfillApplicationSetupSession`.
- **Approve** (`POST /api/premium/applications/[id]/approve`, admin only) calls `startMembershipSubscription` — the SAME call `bookings/approve.ts` makes — with the stored `paymentMethodId`/`trialMonths`. First period free, same as any other first-timer trial; welcome email is the existing `sendMembershipStarted`, no new copy needed. **Reject** (`.../reject`) detaches the saved card, never touches the subscription — nothing was ever charged.
- **`GET/PUT /api/premium/applications/settings`** — GET is public (the buy-Premium pages need it before anyone is signed in); PUT is admin-only.
- Repeat visits: `GET /api/premium/applications/mine` — while `awaiting_card`/`under_review`, `PremiumApplicationReview.tsx` REPLACES the plan card on all three doors. `rejected` is NOT sticky — a declined buyer sees the ordinary plan card again and can re-apply.
- Admin UI: `/console/admin/premium-applications` (Pending/Processed queue, Approve/Decline) + `/console/admin/premium-settings` (toggle + question editor). New nav link in `ConsoleNavbar.tsx`.
- `MembershipPurchaseSource` gained `"application"` ([membership-purchases.ts](src/models/events/membership-purchases.ts), [membership-subscriptions.ts](src/lib/membership-subscriptions.ts)) — shown on `/console/analytics/growth`'s Jetzy Premium tab as "Approved application".
- Index script: `scripts/create-premium-application-index.ts` (run once per database — `autoIndex:false`).
- **Answers are validated and stored NORMALISED** — `src/lib/profile-links.ts` (`validateApplicationAnswers`, pure/isomorphic): the questionnaire shows inline errors and `start.ts` enforces the same rules, so a name typed into "Instagram Handle" is refused. Instagram → `https://www.instagram.com/<handle>`, LinkedIn must be a `/in|company|school|pub/<slug>` link, `website` gets `https://` and needs a real TLD, non-http(s) schemes refused. It cannot prove an account exists. The admin queue renders only `http(s)` values as links (`isHttpUrl`; older unvalidated rows show as text), shows Profiles in Pending AND Processed, and the "new application" admin email lists the answers.
- **Stripe's card-setup page has no plan summary** (that left panel is subscription-mode only) — by decision we keep `mode:"setup"` and state the offer ourselves: a "Due today $0.00 / if approved: 1 month free, then $X" box above the button (live price via `useMembershipPlan`) and the same in `custom_text.submit` (price read server-side in `applications/checkout.ts`).
- **`usePremiumApplicationSettings()` carries NO `staleTime` and every buy click re-fetches it LIVE via `.refetch()`** before deciding questionnaire-vs-instant-checkout — never the react-query cache. An admin toggling the gate must take effect on the buyer's very next click; a cached read let a just-toggled gate sit invisible for up to a minute (only self-correcting via the server 403 in `api/subscriptions/checkout.ts` + `handleApplicationRefusal`'s retry, which read as "doesn't work the first time, works after refresh/second click").
- **Known gap**: the old `?go=1`/`premiumSubscribe=1` post-login resume paths (pre-dating this feature, for links already in the wild) gate on `appSettings`/`myApplication` that may not have finished loading yet when those effects fire — low-traffic legacy paths, not the main door.

### Discussions/Comments
`/api/events/discussions/create|get|list|update|delete|react|report|who-reacted|who-viewed`
`/api/events/discussions/comments/create|get|delete|reply|react|report|who-reacted`
`/api/events/comments/create|get|edit|delete|reply`

### Embedded Chat (JetzyChat iframe)
`/api/events/[eventId]/chat-info` — returns interestId for auto-join.
`/api/events/[eventId]/chat-tag-notify` (POST, no auth) — emails a tagged participant. Mailer `sendChatTagNotification` in `src/lib/send-grid.ts`.
`/api/events/[eventId]/chat-message-notify` (POST, no auth) — emails a participant on each new web-embed message. Body `{ senderName, recipientEmail, recipientName?, messagePreview }`. Mailer `sendChatMessageNotification` (mirror of tag-notify). No throttling: chat app fires one POST per recipient per message.
- Discussion dropdown in `src/components/HostedEvents.tsx` (`isChatExpanded`): when logged in the iframe (`JetzyChatIntegration`) is **always mounted**, hidden via `display:none` when collapsed, so it can load and report state. Iframe posts `jetzychat-state {eventId,hasMessages,...}`; child fires `onHasMessages` → parent auto-expands (expand-only). Origin checked by existing whitelist in `JetzyChatIntegration.tsx`.

### Admin / Misc
`/api/admin/compliance/unblock`, `/api/users/search`, `/api/delete-image`, `/api/get-bookings`, `/api/get-event-participants`, `/api/guests-list`, `/api/edgestore/[...edgestore]`, `/api/sendgrid-webhook`, `/api/welcome-email`

---

## Console Pages

| Page | File | Access |
|------|------|--------|
| Events list | `src/pages/console/events/index.tsx` | admin=all, user=own (ownerId filter) |
| Create event | `src/pages/console/events/create.tsx` | authenticated. Figma card design (mirrors Manage Overview): Basic Information / Interests(bare) / Event Benefits / Event Options / Date Poll / Status+Submit cards + Event Media sidebar. Shares styling tokens with manage (`#15181C`/`#343536`/10px cards, Roboto, full-width tz+chevron, date/time w/ icons). Logic unchanged (`CreateEventThunk`, success modal). |
| Edit event | `src/pages/console/events/[eventId]/update.tsx` | **Redirect shim → `/manage`** (editing merged into Manage Overview). Old route/bookmarks still resolve. |
| Manage event | `src/pages/console/events/[eventId]/manage.tsx` | admin OR owner. Figma redesign: **Overview tab is now the inline editable event form** (Formik, ported verbatim from old update.tsx — `initialValues`, `onSubmit`/`UpdateEventThunk` + send-update-event-email, image/video/ticket/poll handlers, Places autocomplete). 2-col responsive: main col (Basic Information, Post-Event Thank You, Interests, Event Benefits as chips over comma-string, Event Options, Date Poll, Status) + sidebar (Event Media `MediaUploadSection`, Quick Actions, Event Stats from `/api/analytics/events`). Header: breadcrumb + name, "Update Event" → `formikRef.submitForm()`, "Delete Event" → confirm dialog → `DeleteEventThunk`. Tabs: Overview, Guests, Referral Codes, Custom Questions, Responses, Blasts, Approvals (conditional), Photo Requests — desktop `TabList` and the phone section switcher both render from `buildManageSections`. **Phone layout (below `md`) is separate — see "Manage Event on a phone".** |
| Check-in | `src/pages/console/events/[eventId]/check-in.tsx` | admin OR owner |
| Event analytics | `src/pages/console/events/[eventId]/analytics.tsx` | admin only — Overview tab (existing metrics) + Journey tab (funnel/heatmap/dwell/top targets) |
| Ticket mgmt | `src/pages/console/events/[eventId]/tickets.tsx` | — |
| Bookings list | `src/pages/console/bookings/index.tsx` | admin=all, user=own events |
| Booking detail | `src/pages/console/bookings/[eventId].tsx` | admin OR owner (strips ownerId from props). Tabs: Bookings / Waiting List / Approvals — same `EventWaitingList` + `ApprovalRequests` components as the event detail page |
| Platform analytics | `src/pages/console/analytics.tsx` | admin only — dark themed (orange `#F79432` accent, `#1a1a1a` cards). Links to Journey page. |
| Journey analytics | `src/pages/console/analytics/journey.tsx` | admin only — dark themed. Sessions / Guests vs Auth / Heatmap / Funnels tabs |
| QR signup analytics | `src/pages/console/analytics/qr-signups.tsx` | admin only — dark themed. Metric cards + `/jetzyqrsignup` funnel + signups table (what each user entered: location, coords, placeId, invite code, provider) with date/search/provider/invite-code filters, pagination and CSV export. Linked from Platform + Journey analytics headers. |

---

## Public Pages

| Page | File | Notes |
|------|------|-------|
| Home / event listing | `src/pages/index.tsx` | users land here after login |
| Event detail | `src/pages/[slug].tsx` | public. Owns all OG/Twitter share meta (no `Layout` wrapper). See Social Share Meta below. |
| Login | `src/pages/login.tsx` | |
| Signup | `src/pages/signup.tsx` | |
| QR signup | `src/pages/jetzyqrsignup.tsx` | Invite code is FIRST field (optional, live-verified vs main backend). No name field — `firstName` derived from email local-part. Success screen says log in + "Forgot Password" (no temp password shown). |
| Jetzy portal links | `src/lib/jetzy-portal-links.ts` | Magic links to the hotel portal (`/sso#token=…&next=/dashboard/hotels`, token after `#`) and Jetzy Social (`/login?magicToken=…`) with the session `accessToken`. Prod portals only when `NEXT_PUBLIC_EXTERNAL_API_BASE_URL` is prod-api, else their staging (a token works only on its own backend); overrides `NEXT_PUBLIC_JETZY_HOTEL_URL` / `NEXT_PUBLIC_JETZY_SOCIAL_URL`. Link built ONLY on tap (`openPortal`, new tab, noopener+noreferrer) — the href holds the plain portal URL. No token → plain portal URL. Used by the `/jetzyqrsignup` success screen's three perk cards (2026-12-12): Up to 70% off hotels · Jetzy events (`/`) · Connect with people. |
| Success | `src/pages/success.tsx` | |
| **My Bookings** | `src/pages/my-bookings/index.tsx` | **login required** (`authorizedOnly`). The guest's own tickets. Not to be confused with `/console/bookings`, which is the host-side list of who booked events *you* run. |
| Cancel booking | `src/pages/cancel-booking.tsx` | unauthenticated, `?bookingRef=` from the confirmation email. Loads `/api/bookings/preview` to show what's being cancelled + the non-refundable warning. |
| Terms | `src/pages/terms.tsx` | |

### Social Share Meta (event links)

- All OG/Twitter tags for a shared event link live in the `<Head>` of `src/pages/[slug].tsx`. `Layout.tsx` / `EnhancedLayout.tsx` hold generic site-level tags and are **not** used by this page.
- `event.desc` is **Quill rich-text HTML**. Never put it in a `<meta>` raw — Apple/iMessage renders `og:description` literally and the card shows `<p><br></p>…`. Always run it through `toMetaDescription()` (`src/utils/text.ts`), which inserts spaces at block boundaries, strips tags, decodes entities, collapses whitespace and truncates to 200 chars on a word boundary.
- `og:image` is always emitted: `images[0]` normalized to absolute, falling back to `${NEXT_PUBLIC_URL}/imgs/logo.png` when the event has no images. `og:url` uses `slug || _id`. `og:type` is `website` (`event` is not a valid OG type).
- Previews are cached per-URL by iMessage/Facebook — re-scrape via the Facebook Sharing Debugger or test with a `?v=2` suffix before assuming a fix did not land.

### Event banner media

[src/lib/event-media.ts](src/lib/event-media.ts) is the single answer to "what does this event's banner show". `eventMedia(event)` returns `{url, type}[]` — images first, then videos. `normalizeEventMediaFields(source)` returns the cleaned arrays for normalising a payload before it becomes page props. **Never rebuild either inline**, or the slide count and the "No image available" placeholder will disagree.

The banner renders from three sources and only one of them is schema-checked: the Mongo document, the **external v2 API** (`?external=true&token=` in [src/pages/[slug].tsx](src/pages/[slug].tsx), which used to hand `externalData.data` to the page raw), and the mobile app's own writes to the shared collection. A bare string, a `null` entry or `""` all reached the banner and rendered as `<img src="">` or made a populated event look empty. `normalizeExternalEvent` in `[slug].tsx` now guarantees `images`/`videos` exist as string arrays, filling from the app's alternate keys (`image`, `photos`, `imageUrls`, `media`) before giving up.

**"No image available" and "Image couldn't load" are different faults and must stay worded differently.** The first means the event data carried no media; the second is a per-item `onError` in [HostedEvents.tsx](src/components/HostedEvents.tsx) meaning the url was there but the fetch failed. They used to be indistinguishable, so a screenshot could not tell stripped props from a dead S3 object — which cost a full production investigation (CEO report, 2026-08-12: event `Picnic` showed the placeholder on iOS Chrome while the DB, the server props and both S3 objects were all verified fine).

`[slug].tsx` logs the media count on every successful render, so the next such report resolves from server logs without needing the visitor's entry URL.

`clonedEvent` uses `structuredClone` with a `JSON.parse(JSON.stringify(...))` fallback. `structuredClone` is iOS 15.4+; without the fallback an older device threw into the `catch`, got `null`, and rendered **"Event Not Found"** for a perfectly valid event. The props are already JSON-derived, so the cheap clone is exact.

### Ticket revenue — never `quantity × list price`

[src/lib/booking-revenue.ts](src/lib/booking-revenue.ts) is the single answer to "what was this booking worth". Use `apportionRevenue` for per-ticket-type totals and `describeDiscount` for why a total is lower than its subtotal.

**`booking.total` is the authority, not the ticket's price.** The manage Overview cards and the Guests tab each computed revenue as `quantity × the ticket's CURRENT list price`. Measured against the live Jetzy Picnic that was wrong in both directions at once: three $95 tickets comped to $0 by a 100%-off referral code reported **"$285.00 collected"**, while a booking whose ticket type had since been deleted resolved to a $0 price and dropped its real **$20** from the totals entirely. Reading the price as it is *now* also means raising a ticket's price retroactively inflates what past buyers appear to have paid.

**Not `payment.amount` either** — on a bundled order that covers the first period of any membership sold with the ticket, so it would book subscription revenue against the ticket. See the `booking.total ≠ payment.amount` rule above.

**A $0 total has two causes and they must not look alike.** A genuinely free ticket is "Free"; a paid ticket comped to nothing by a code is "Free · CODE" — the host approving it needs to know a code did that. `describeDiscount().comped` is true only when a discount is what made it free (`subTotal > 0 && total === 0`), never for a ticket that was free to begin with.

**A priced booking with no `payment` sub-doc is "Not recorded", never "Free".** ~238 legacy rows predate payment tracking; their money state is genuinely unknown. `PaymentBadge` used to render `—` for all three of these cases, which reads as missing data — and did: a host looked at a comped request and assumed the amount had failed to load.

### Host-authored descriptions — always render through `EventDescription`

[src/components/events/EventDescription.tsx](src/components/events/EventDescription.tsx) is the single renderer for both `event.desc` and `ticket.desc`. It sanitizes (DOMPurify) **before** linkifying, and handles both stored shapes: Quill HTML from the rich-text editor, and the plain text with `\n` that everything written before it still holds.

**Never render either field as bare text.** A Chakra `<Text>{ticket.description}</Text>` collapses the host's line breaks into one run-on paragraph and leaves URLs unclickable — which is exactly how the manage and create ticket lists drifted out of agreement with the public one, so the host's preview showed something different from what a guest saw. Call sites: [EventTicketsComponent.tsx](src/components/EventTicketsComponent.tsx) (public ticket list), [HostedEvents.tsx](src/components/HostedEvents.tsx) (event description), and the ticket lists in [manage.tsx](src/pages/console/events/[eventId]/manage.tsx) / [create.tsx](src/pages/console/events/create.tsx). Pass `className` to size it in context; in the console include `roboto.className` so it matches the surrounding type.

---

## Navigation

### ConsoleNavbar (`src/components/layout/ConsoleNavbar.tsx`)
- role=user: All Events (`/`), My Events (`/console/events`), Create Event, Bookings, Share Profile
- role=admin: All Events, My Events, Create Event, Bookings, Analytics, Jetzy User Signup, Share Profile
- Active state: `pathname === item.href` (URL match, NOT page prop)

### Public Navbar (in `src/components/misc/EventsListing.tsx`)
- Unauthenticated: Login + Sign Up
- Authenticated user: My Events | + Create Event | Bookings | avatar menu
- Authenticated admin: Dashboard link | avatar menu

---

## Key Enums (`src/types/const.ts`)
- `Roles`: USER = "user", ADMIN = "admin"
- `EventPrivacy`: PUBLIC, PRIVATE, GROUP
- `TransactionStatus`: PENDING, SUCCESS, FAILED, RESERVED
- `Pages`: Dashboard, Events, Bookings, Manage, CreateEvent, Analytics

---

## Lib Files (`src/lib/`)
- `authSession.ts` — auth guards
- `booking-identity.ts` — **the** answer to "is this booking mine?". `buildBookerMatchClauses(session)` (Mongo `$or`), `sessionOwnsBooking(session, booking)`, `sessionUserId`, `sessionIsAdmin`. Matches `bookerUserId` OR a **case-insensitive anchored regex** on `customerEmail`. Before this, three call sites used three different comparison semantics and `my-for-event.ts` silently missed every booking stored with a capital letter in the email (4 such rows in prod).
- `booking-cancellation.ts` — cancellation rules + money state. `bookingMoneyState` (`free|hold|captured|released|unknown`), `bookingMoneyAmount`, `hasEventStarted`, `canGuestCancel`, `NON_REFUNDABLE_MESSAGE`. **`unknown`** = non-zero `total` but no `payment` sub-doc: 238 production bookings are in this state (pre-`payment` legacy rows, plus `waiting-list/approve.ts` which still creates priced bookings with no payment). It must never render as "Free booking" (it may have been paid) nor as "charged" (it may not have been) — every surface phrases it conditionally. `hasEventStarted` compares the exact `startsOn` instant — deliberately **not** `getEventStatus`, which keeps the whole start day alive (right for badges, wrong for a cutoff). No `startsOn` (TBD/date poll) ⇒ not started ⇒ still cancellable.
- `booking-status.ts` — `isCancelledBooking`, `isPendingBooking`, `isAuthorizedHold`, `isCapturedBooking`, `isCaptureFailed`, `isHoldExpired`, `holdTimeRemaining`
- `connect-db.ts` / `db.ts` — DB connection
- `helpers.ts` / `utilities.ts` / `utils.ts` — general helpers
- `email-service.ts` — SendGrid templates (event update emails etc.)
- `send-grid.ts` — SendGrid integration (102KB, full template library)
- `event-helpers.ts` — resolveEventLocation, hardcoded venue fallbacks
- `event-participants.ts` — participant management
- `user-utils.ts` — user utilities
- `qr-generator.ts` — QR code generation
- `edgestore.ts` — EdgeStore file management
- `magicLink.ts` — magic link auth
- `currency.ts` — currency utilities
- `responseCodes.ts` — HTTP response code utilities
- `react-query-provider.tsx` — React Query provider
- `_toaster.tsx` — toast notifications
- `activity-sync.ts` — activity sync
- `validator/authValidtor.ts`, `validator/event.ts` — validation rules

---

## Components (`src/components/`)
- `analytics/` — BookingTrendsChart, DateRangeSelector, MetricsCard, VisitorChart
- `auth/` — SessionSync
- `bookings/` — BookingEventsTable, BookingEventsDetailsTable
- `console/` — ReferralCodesManager
- `events/` — AddTickets, CreateDiscussionModal, DiscussionBoard, DiscussionPostView, EventsTableComponent, EventTicketTable, JetzyChatIntegration, QRCodeModal, ReactionsListModal, TicketCard
- `form/` — CheckoutForm, DatePicker, TimePicker
- `layout/` — ConsoleLayout, ConsoleNavbar, EnhancedLayout, Layout
  - `ConsoleLayout` takes optional `stickyHeader` (type in `src/types/layout.ts`): pins the title + action-button header to `top-0` (`z-30`) and publishes its measured height as the CSS var `--console-header-h` (ResizeObserver) so page content can stick beneath it. Used by `console/events/[eventId]/manage.tsx` so **Update Event / Clone / Delete** stay reachable while scrolling the long edit form; that page also pins its `TabList` at `top: var(--console-header-h)` and swaps the button label to "Save Changes" + dot when Formik is `dirty` (via local `FormDirtyWatcher`). With `stickyHeader` the header container is `pt-2 gap-2 md:gap-4` on phones (manage is the only user).
  - Header height must stay **constant** — an earlier collapse-on-scroll version jittered (height change → reflow → threshold re-crossed → oscillation).
  - `html, body` use `overflow-x: clip` (not `hidden`) in `src/styles/globals.scss`; `hidden` makes body a scroll container and disables `position: sticky` everywhere.
- `misc/` — EventsListing, LoginModal, ForgotPasswordModal, RichTextEditor, SafeHTML, Pagination, ProgressBar, Spinner, CardGroup, DragAndDropUploader, ListGroup, TicketQuantityInput
- Top-level: CheckInPortal.tsx, CheckInStats.tsx, ErrorBoundary.tsx, EventCheckoutModel.tsx, EventDetails.tsx, EventTicketsComponent.tsx, HostedEvents.tsx, image-upload-box.tsx, media-upload-section.tsx, video-upload-box.tsx, timezone-select.tsx

---

## State Management
- Redux slices: `appSlice`, `authSlice`, `eventsSlice`, `ticketsSlice`, `checkoutSlice` (in `src/redux/reducers/`)
- Store: `src/redux/stores.ts` — Next Redux Wrapper integration
- React Query (tanstack v5) for server state
- NextAuth session for auth state

---

## Services (`src/services/`)
- `auth/` — authapis.ts, authendpoints.ts
- `checkout/` — index.ts
- `events/` — eventsapis.ts, eventsendpoints.ts, discussionApis.ts, discussionEndpoints.ts
- `interests/` — interestsapis.ts, interestsendpoints.ts
- `tickets/` — ticketsapis.ts, ticketsendpoints.ts
- `users/` — userapis.ts, userendpoints.ts, getUser.ts
- `upload.service.ts`

---

## Feature: Event Albums
Photo/video albums on the public event page, rendered **above** the Discussion section ([HostedEvents.tsx](src/components/HostedEvents.tsx) — `<EventAlbums>` above `#discussion-section`).
- **Models:** `event-albums` (IEventAlbum) + `event-album-access` (IAlbumAccess).
- **Field limits (2026-10-09):** [src/lib/album-field-limits.ts](src/lib/album-field-limits.ts) — `ALBUM_TITLE_LIMIT` (120), `ALBUM_DESCRIPTION_LIMIT` (2000), `ALBUM_FIELD_MESSAGES`, `albumFieldRefusal`, `albumFieldCounter`. Read by both write routes (`albums/index.ts` POST, `albums/[albumId].ts` PUT) and both forms (the modal in `EventAlbums.tsx`, the inline editor on the album page). The routes return the **first zod issue's message** as `message`; they used to return a bare "Invalid album data", and the modal's title input had no `maxLength`, so a long title was refused without naming the field or the limit. Counted in UTF-16 units on purpose — that is what `maxLength` and zod's `.max()` both count.
- **Component:** [src/components/events/EventAlbums.tsx](src/components/events/EventAlbums.tsx) — dark theme card. Album grid → gallery modal (react-slick, images + `<video controls>`). Create/Edit modal: multi-file photo+video upload via `uploadFile` ([upload.service.ts](src/services/upload.service.ts), folder `posts`), **per-file `AbortController`** so uploads are cancelable; Cancel aborts all in-flight + discards. **Drag-to-reorder** staged media via framer-motion `Reorder` — media is an ordered array and the cover = first image (Cover badge marks it). **Share** (copy `/{slug}?album={id}` + QR + Copy Link) is available to **every logged-in viewer**; Edit/Delete are admin/owner only.
- **Email verification (required since 2026-08-21):** the guest gate is two steps — the form, then a **6-digit code** mailed to the address typed (`POST …/albums/send-code` → `src/lib/album-verification.ts`). **Nothing is written until the code checks out**: no account, no cookie, no interest row, so a mistyped or borrowed address leaves no trace. 10-minute TTL, 5 attempts, 60s resend cooldown, per-IP limit via `src/lib/rate-limit.ts`. A correct code is deleted, so it is single-use. Codes live in their own collection — **never reuse `EventUsers.manualVerificationCode`**, which belongs to the compliance-unblock flow, or an album code would also unblock an account.
- **`verified` / `identifiedAt`:** verification happens at the gate but the analytics row is written later by `…/[albumId]/access`, which never sees it — so `verifiedAt` rides on the signed `album_guest` cookie (`MagicLinkData.verifiedAt`) and `resolveAlbumViewer` returns it. Cookies issued **before** this gate carry neither field: those rows read as **unverified**, which is not the same as failed, and reports must say so. A NextAuth session is `verified: true` with **no** `identifiedAt` — there is no such moment recorded, so the UI shows a dash rather than inventing one.
- **View gate (no login required):** a logged-in user is never prompted; everyone else fills an inline **name + email** form ([album-auth.ts](src/lib/album-auth.ts) + `guest-access` API). Existing email → matched to that account; unknown email → account auto-created silently via `createOrUpdateUser` (same helper as ticket checkout). Identity is kept in a signed HttpOnly `album_guest` cookie (90 days). Deliberately low friction — the old `/login` redirect was losing people.
- **Tagging:** any viewer can tag people in a photo; the tagged person gets an email. Hosts get an **`@`-mention** search over registered attendees (suggestions are host-only so the attendee email list doesn't leak to link recipients); everyone else types name + email. People are **staged locally and only sent after an explicit confirm dialog** — nothing is emailed on a misclick — and several can be tagged in one pass. **No duplicate restriction:** the same person can be tagged again on the same photo (and is re-emailed); nobody is hidden from the `@` dropdown. `PhotoTagging` is keyed by photo URL so staged tags reset when you swipe.
- **Auto-login:** entering name + email signs the visitor in for real **only when the account is brand new** (`guest-access` returns a `magicToken` → `signIn("credentials", …)`). Emails that already belong to someone get album access via the cookie but **no session**, so a share link can't be used to take over a known account.
- **Publish:** albums are visible immediately; the Publish button emails all attendees (`getEventParticipants`) that the photos are up. Re-sending requires explicit confirmation (`resend:true`).
- **Share deep-link:** `/{slug}?album={albumId}`. Logged-out recipient is bounced to login; after auth returns, that album auto-opens AND `POST …/access` fires once (sessionStorage guard `album_access_<id>` + server unique-index dedupe).
- **Notify email:** `sendAlbumAccessNotice` ([send-grid.ts](src/lib/send-grid.ts)) → `SENDGRID_EMAIL_SENDER` inbox, first time each user opens each shared album. login-vs-signup comes from the `isNewAccount` flag the gate posts; account age (<10 min = signup) is only the fallback for an already-logged-in session.
- **Analytics:** `/api/analytics/events` returns an `albums` block (albumCount, totalAccesses, uniqueViewers, **verifiedViewers**, logins, signups, perAlbum[]). The Access Log carries `Verified` and `Signed in/up` (`identifiedAt`) columns beside the existing `Viewed` date, and the Viewer Interests table carries `Verified`; both are in the CSV export. Surfaced in [analytics.tsx](src/pages/console/events/[eventId]/analytics.tsx) as a dedicated **"Albums" tab** (4th tab): summary cards + Top Albums table + per-viewer **Access Log** (name/email/login-vs-signup/date from `GET …/albums/access-log`) + **Export CSV** (summary + per-album + full access log). Admin-only page.
- **Unwatermarked photo requests (2026-08-27):** every photo carries the `JetzyLifeMark` overlay; **"Request Unwatermarked Photos"** sits under the grid on the album page, and the lightbox carries a **side panel** (beside the photo on desktop, under it on mobile) for the photo that is open — on the side by CEO decision (2026-08-27), since clicking a photo is the moment someone decides they want it. Opened from there the dialog shows that photo with a "Pick a different photo" link instead of the grid. **Per photo, by decision** — a host reading "someone wants some photos" has nothing to act on. **Multi-select**: the picker toggles any number of photos (cap 30), which writes one row per photo sharing a `batchId` so the host can mark off what they have sent while still seeing they arrived together (`2 of 3` badge, and two columns in the CSV). Each row stores its own **`batchIndex`** (1-based, written beside `batchId`) — the badge used to be a hardcoded `1 of N`, so a three-photo request read "1 of 3" three times; it is stored rather than derived because every row of one submission shares a timestamp to the second, and the table falls back to listing order only for rows written before the field existed. One confirmation email per submission, not per photo. The dialog is `RequestUnwatermarkedDialog.tsx`: pick a photo → (already verified) file it, or email → 6-digit code → Verify → **"Request received! We'll get back to you soon."** The **email IS editable** (2026-09-01): the cookie's address can be old or wrong and it is where the host replies, so the pick step shows "We'll reply to X · Use a different email". Safety is unchanged — **any** address other than the resolved viewer's costs a 6-digit code sent to that address, verified before a row is written, whether or not the viewer is otherwise verified, so a request can still only be filed under an address the sender can read; `userId` is dropped on the row when the address isn't the viewer's own. (It was previously an `isReadOnly` input, which on Safari still raises a caret and keyboard and so read as broken.) Confirmation email is `sendAlbumPhotoRequestReceived` (CEO's copy, verbatim), plus a best-effort `sendAlbumPhotoRequestNotice` to the admin inbox. Host reads them on the **Photo Requests** tab of `/console/events/[eventId]/manage` (owner **or** admin, unlike the analytics Albums tab which is admin-only): thumbnail-first table, search, status filter, Mark handled, client-side CSV over the whole filtered set. **`status` gates nothing** — fulfilment is manual and off-platform; the `/albums/:albumId/download` proxy still serves the clean original to anyone, as it always did, so this flow is a request channel and not an access control.
- **Album page funnel (2026-08-27):** `POST /api/events/[eventId]/albums/[albumId]/view` records `landed` → `gate_shown` → `code_sent` → `identified` against the analytics `anonId`, anonymously. Fired from `useAlbumViewerGate` (which owns the dialog state; `GuestAccessModal` gained `onCodeSent`), with stages queued until the album id and anonId are both known. Surfaced as the **Album Page Funnel** strip on the analytics Albums tab, a **Visitors** column on Top Albums, and lines in the CSV; `/api/analytics/events` returns `pageVisitors`, `pageViews`, `gateShown`, `codeSent`, `identified`, `abandoned`. The strip is hidden when there is no history rather than showing zeroes.
- **Cross-team contract:** `MEDIA_CONTRACT.md` (repo root) documents `images`/`videos`/`mediaOrder`, the ordering algorithm and the create/update write rules for the mobile app team. Keep it current with any change here.
- **Host-ordered banner media:** `mediaOrder: [String]` on the event (urls across `images` + `videos`), no default — absent = legacy images-then-videos. [event-media.ts](src/lib/event-media.ts) `eventMedia()` applies it via the shared `applyMediaOrder`, which the host's media grid uses too. Unnamed urls append (the mobile app writes `images`/`videos` without knowing about the field); dead entries are skipped. Edited in [media-upload-section.tsx](src/components/media-upload-section.tsx) — one combined draggable grid (native HTML5 DnD, same approach as the album form), a **FIRST** badge on position 0, shared by create and manage. Both forms hold `mediaOrder` state beside `uploadedImages`/`uploadedVideos`, include it in `mediaVersion` (a drag changes neither array, so autosave wouldn't otherwise fire) and pass it through `buildEventPayload`.
- **Banner videos autoplay** ([HostedEvents.tsx](src/components/HostedEvents.tsx)): `autoPlay muted loop playsInline preload="metadata"` plus `controls`. Muted is mandatory — browsers refuse unmuted autoplay. `afterChange` replays `.slick-current` because the existing `beforeChange` pauses every video on the page.
- **Cards use `eventMedia(event)[0]`**, so a video lead shows its first frame (`#t=0.1`) with a play badge, on the listing/dashboard card, My Events, My Bookings and the album rail. None autoplay. Any endpoint projecting event fields needs `videos` + `mediaOrder` (`api/bookings/mine` did).
- **One event card, two surfaces:** [EventListingCard.tsx](src/components/events/EventListingCard.tsx) renders the card on the public listing AND the console dashboard ([CardGroup.tsx](src/components/misc/CardGroup.tsx) is now just the grid). The dashboard used to be a separate Tailwind card with its own image treatment, stats and Edit button, so an admin saw two different cards for the same event. Fixed `h="500px"`, 2-line title clamp, letterboxed banner, admin-only ticket counts on ONE line, and a footer where RSVP and Manage Event share the row as equals when both are shown — a 1fr/auto/1fr grid put RSVP off-centre and pushed the pair past the card's bottom edge. The totals query is `enabled: isAdmin`, so anonymous visitors no longer fire one request per card.
- **Ended events lead with the photos:** once `getEventStatus(event) === "past"`, the event page collapses **Description** and (for host/admin, the only ones who still see it) **Tickets** behind chevron toggles, closed by default, and the album CARDS get bigger (`EventAlbums largeCards` — 2 columns instead of 4). The section keeps its normal `max-w-4xl`: widening the container instead just left small cards adrift in a wide box. A live event renders exactly as before — no toggles, no width change. Guests never saw tickets on an ended event; that rule is unchanged.
- **Promoted events on the album page:** [PromotedEvents.tsx](src/components/events/album/PromotedEvents.tsx) — `usePromotedEvents(excludeEventId)` (one `useQuery` on `/api/events?page=1`, filtered to **live + future** via `getEventStatus`, this album's own event dropped), `PromotedEventCard`, `PromotedEventsRail`. Cards are stacked (banner on top, then name/when/where and an RSVP pill), with a bigger `size="lg"` variant on mobile — a small row between two full-bleed photos reads as a footnote. Desktop: **every** live/upcoming event, uncapped (decision 2026-08-21), in the sticky **left** column under an "UPCOMING EVENTS" heading — the album title/description/count moved to the **right**, above the photos. The column renders only when there is something to promote, so the photos take the full width otherwise. It has `maxH`/`overflowY` with a thin custom scrollbar (the native one is a wide light bar on a dark page). The only ceiling is `/api/events`'s hardcoded page size of 20. Mobile: one card interleaved **at row boundaries** whenever the running tile count crosses a multiple of 2 — never inside a row, because a 2-up row is a flex `row` from `sm` up. The slots are precomputed over the whole row list (`promoSlotByRow` / `promoSlotCount`) so any events a short album had no room for are appended **below** the grid once every row is rendered — a 5-photo album has only two slots, and without that the rest would never be seen on mobile. Each side is hidden at the other's breakpoint so the same events never show twice. `/api/events` has no `limit` param (LIMIT 20, hardcoded) so the slice is client-side, and `search` is never passed — that path makes an outbound call to the Jetzy interests API.
- **"Jetzy Life" mark:** `JetzyLifeMark` in [[albumId].tsx](src/pages/[slug]/album/[albumId].tsx) — a translucent pill on every tile and on the lightbox stage. On the **tile**, not the `<img>`, so videos carry it; `pointerEvents="none"` so it can't eat a tile click. **Not baked into the file** — the lightbox Download button still serves the original, and a CSS overlay is branding, not anti-theft.
- Full mobile-parity spec: `ALBUM_API.md` (repo root).

## Feature: Custom Questions
Types: `text`, `options`, `multiple_choice`, `social_profile`, `company`, `checkbox`, `terms`, `mobile`, `website`
Social profile: auto-title, opt-out supported
API: `POST /api/events/admin/update-questions` (admin OR owner)
Guest detail modal shows answers
Pagination + serialization fixes applied

## Feature: Date Poll
Schema: `datePoll.isActive`, `datePoll.question`, `datePoll.options[]` (id, date, time, label, votes), `datePoll.pollOptionConfigurableByJoinees`
API: `GET /api/events/[eventId]/poll`, `POST /api/events/[eventId]/poll/vote`, `POST /api/events/[eventId]/poll/options`
Safari date parse issue fixed (commit 5b977a7)

### Guests add dates — "Allow others to add poll options" (2026-12-16)
- Field is the **mobile app's** `datePoll.pollOptionConfigurableByJoinees` (same collection, mobile route `POST /api/v2/events/:id/poll/options`). **Absent = allowed** — mobile reads `!== false`; web reads it only via `pollAllowsGuestOptions` (`src/lib/date-poll.ts`). Web schema has NO default.
- Host toggle "Allow others to add poll options" in Create (on by default, as on mobile), Manage → Date & time, and the event page's inline Options editor. `update.ts` / `details.ts` keep the stored value when the client omits it; `clone.ts` copies it.
- `POST /poll/options` `{ date: "YYYY-MM-DD", time?, label? }`: signed in; poll active; host/admin always, others only when allowed; a date already in the poll is refused ("vote for it instead"); max `DATE_POLL_MAX_OPTIONS` (30). `$push` guarded on the date so two guests can't add the same one.
- Event page poll card: "+ Suggest another date" (date, optional time + label) when allowed. Signed-out → "Sign in to suggest a date".
- GET / vote / options all answer with `datePollPayload` (`src/lib/date-poll-server.ts`), which also returns `yourVote` and the flag. A vote now `$set`s only the `votes` arrays — writing the whole `datePoll` back used to drop keys the web schema didn't know.

### Votes survive every save (2026-09-01)
`votes` is **never taken from the client and never wiped by a save**, on either editing surface.
- **`update.ts` (Manage Event)** used to write `{isActive:false, question:'', options:[]}` whenever the submitted poll wasn't active — so switching the poll off, or merely picking a fixed start date (which clears the poll client-side), destroyed every vote guests had cast. It now reads the stored options first, re-attaches votes **by option id** to the surviving options, and turning the poll off writes the dotted path `datePoll.isActive = false` only, leaving question/options/votes intact so re-enabling restores the poll as it was. Matches `details.ts`, which has always done this.
- `votes` is still accepted by `update.ts`'s zod schema (so an older client doesn't fail validation) but **ignored** — the stored value wins. Only an option actually removed loses its votes.
- **`datePoll` omitted entirely = unchanged** (preserve-on-omit, like `venueName`/`mediaOrder`). It used to switch a poll off.
- `clearDatePoll()` in `manage.tsx` now sets `datePoll.isActive` alone instead of replacing the whole object, so the options stay in form state too.

### Mutual exclusion with fixed dates (Date Poll ⟷ Start/End)
An event has EITHER a fixed start/end date OR an active date poll, never both.
- **Server (authoritative):** if `datePoll.isActive && options.length > 0`, `create.ts`/`update.ts` drop `startsOn`/`endsOn` (update `$unset`s them); `clone.ts` skips copying dates when the source poll is active. Heals legacy both-set records on next save.
- **Client (create.tsx + manage.tsx):** enabling the poll switch clears start/end fields; setting a start/end date calls `clearDatePoll()`. A section is greyed only when the OTHER side has data AND this side is empty — so a legacy conflict (both set) unlocks BOTH sections, shows an orange conflict banner, and `onSubmit` blocks with a toast until the user removes one. Date Poll section renders directly beneath Start/End inside Basic Information.

### Start/End time now optional
`create.ts`/`update.ts` build the date from `startDate` alone (`startTime || '00:00'`) — previously required both, so a date without a time was silently dropped. `DatePicker.tsx` no longer sets `minDate`, so past/today dates are selectable (today's/ended events stay editable).

### Date-only vs midnight — `hasStartTime` / `hasEndTime` flags
Because `startsOn`/`endsOn` is a single `Date`, it can't tell a date-only event apart from a real 12:00 AM event. Two optional booleans on the event model ([models/events/index.ts](src/models/events/index.ts), [types.ts](src/models/events/types.ts)) record intent:
- **Write:** `create.ts`/`update.ts` set `hasStartTime = !!(start && startTime)` (empty time string = date-only). `clone.ts` copies the flags with the dates.
- **Read (show unless explicitly false):** every time-display site guards on `event.hasStartTime !== false` (and `hasEndTime`). Legacy events (flag `undefined`) still show their time, so real 12 AM events are preserved — no backfill needed. Only events the new flow marks `false` hide the time.
- **Sites:** `manage.tsx` (editor init + update-email change detection), `HostedEvents.tsx`, `EventsListing.tsx`, `success.tsx`, `send-grid.ts` (both booking-confirmation builders). `email-service.ts` uses a `${startTime ? ...}` string guard fed the flag-derived time from manage. (An earlier `00:00`-heuristic helper `hasEventTime` was removed in favor of these flags.)

## Feature: Draft Events
`status` field on IEvent: `draft` | `published`
Draft events filtered from public `/api/events` listing
Validation/redirection flow: draft→published handled on My Events page
Commit: 86af2a6, f2f23e8

## Feature: Autosave to Draft (event create/edit forms)
Debounced (~2s) autosave with a "Saving… / Saved / Unsaved" pill next to the Save button.
- **Create page** (`console/events/create.tsx`): first meaningful change (name required) creates ONE draft record (`status:draft`), then keeps updating it. `autosaveIdRef` + `creatingRef` + `createPromiseRef` prevent duplicates; `onSubmit` promotes/saves that same record (draft→published) instead of a second create.
- **Manage page** (`console/events/[eventId]/manage.tsx`): a **draft** event autosaves in place (stays draft); a **published** event autosaves into a server-side **shadow draft** `event.draftRevision` — live fields untouched until Save. On load, if `draftRevision` exists the form seeds from it and shows a banner with **Discard draft** (reverts to live).
- Autosave bypasses the redux thunks (which toast) and calls service APIs directly: `CreateEventApis`/`UpdateEventApis`/`SaveDraftRevisionApis`/`DiscardDraftRevisionApis`. Always stores `status:'draft'`; never runs the published Zod schema.
- Schema: `draftRevision: { payload, savedAt }` (Mixed, optional) on `src/models/events/index.ts` + `IEvent`. `update.ts` `$unset`s it on every real save. New route `src/pages/api/events/[eventId]/draft-revision.ts` (POST save / DELETE discard, admin-or-owner).
- **A stale shadow draft used to override the live event (fixed 2026-09-01).** Only `update.ts` cleared `draftRevision`, so an edit made through the **inline editor on the event page** (`details.ts`) or the **tickets endpoint** left an older draft in place — and Manage Event prefers the draft unconditionally. The symptom was "the creator added interests/images/dates and an admin can't see them in Manage Event": the form was seeding from a draft written before those edits, and the next "Update Event" would have republished the old values over them. Three changes: `details.ts` and `tickets/index.ts` now `$unset` `draftRevision` on save; `draft-revision.ts` writes with **`timestamps: false`** (autosaving a draft doesn't change the live event, so it must not move `updatedAt`); and `manage.tsx` seeds from the draft only while `draftRevision.savedAt + 5s >= event.updatedAt`, which retires drafts already in the database with no migration.
- **A write that changed NO content used to retire the draft (fixed 2026-09-29).** The staleness rule is `draft.savedAt + 5s >= event.updatedAt`, and `updatedAt` is a poor proxy for "the content changed": **approving** an event, a **guest voting** on the date poll, saving a feedback link, editing custom questions and sending a thank-you blast all moved it. QA found it as "approve the event and the host's autosaved changes are gone" — the draft row was still there, just never read again, which is why the next autosave appeared to fix everything.
  - **Use `src/lib/event-draft.ts`** — `draftIsCurrent(draft, updatedAt)` (imported by `manage.tsx`, so it must stay mongoose-free) and `carryDraftForward(event)`. Never re-derive either inline.
  - **`draftRevision.carriedAt` is a SECOND field, not a rewrite of `savedAt`.** `savedAt` is what the banner shows the host ("unpublished changes from Sep 26, 1:08 AM") and must keep meaning when THEY last edited; `carriedAt` means "a non-content write vouched for this draft" and is read only by the staleness rule. `draftRevision` is `Mixed`, so no schema change and no migration — absent behaves exactly as before.
  - **The vouch must ride in the SAME `$set` as the write it accompanies**, or it races its own `updatedAt`. It is judged from the document as it was BEFORE the write, so a draft that was already stale stays stale — this keeps a live draft alive, it never resurrects a retired one.
  - **Every one of those loads needs `.select("+draftRevision")`** — the field is `select: false`, so a plain `findById` sees no draft and the carry-forward silently does nothing.
  - **`tickets/[ticketId]/update.ts` and `.../delete.ts` now `$unset` the draft** like `tickets/index.ts`, `update.ts` and `details.ts` — a ticket edit IS content, and a draft written before it would restore the old ticket on the next Update Event.
  - `api/delete-image.ts` is deliberately untouched: Manage calls it on the click and autosaves ~2s later, so the window is tiny, and clearing the draft there would throw away the host's in-progress edits.
- Shared UI/logic: `src/components/events/AutosaveManager.tsx` — `<AutosaveManager>` (inside Formik, debounces via `useFormikContext`), `<AutosaveStatusPill>`, `buildEventPayload(values, images, videos, overrides)`. Media (`uploadedImages`/`uploadedVideos`) merged in via `mediaVersion` signature since it lives outside Formik.
- **Leaving Manage Event with an unpublished draft now interrupts (2026-09-26).** The shadow draft is invisible to guests and the only notice was the orange banner on the host's NEXT visit, so hosts edited, left, checked the event page and reported their changes "weren't saved". `src/hooks/useUnsavedDraftGuard.ts` blocks the departure: in-app navigation is aborted the documented pages-router way (`routeChangeError` + throw) and the page renders its own dialog — **Update Event** / **Leave as draft** / **Keep editing**; tab close and reload get the browser's own prompt via `beforeunload`, whose wording is not ours to set. **Published events only** — a draft event autosaves in place and was never live.
  - The guard reads the **autosave pill's status** (`unsaved`/`saving`) plus a `hasPendingDraft` flag, **never Formik's `dirty`**: the mount effect seeds tickets and media with `setFieldValue`, so `dirty` can be true with no edit behind it.
  - **Aborting a popstate navigation leaves the address bar on the page you refused to go to**, so the hook re-stamps `router.asPath` with `history.pushState` inside the abort.
  - `bypass()` suppresses one departure and is cleared on `routeChangeComplete`/`routeChangeError` — Discard draft does `router.replace(router.asPath)`, which reloads props without remounting, and a bypass that stuck would kill the guard for the rest of the page's life. Called by Discard draft, Clone, Delete and the successful save.
  - **The form was DIRTY the moment any event with tickets loaded (fixed 2026-09-26).** `initialValues` seeded tickets with ten keys and the mount effect then overwrote them with five (`id/title/price/description/requireApproval`); react-fast-compare counts own keys, so Formik reported `dirty`, the pill read "Unsaved changes" on a page nobody had touched, and an autosave fired ~2s later — **creating a shadow draft on an untouched event**, which is the stale-draft trap of 2026-09-01 all over again. There is now ONE mapper per source (`mapEventTicket` / `mapDraftTicket`) and the mount effect no longer touches tickets at all: `initialValues` + `enableReinitialize` already seed them, and writing them again was the whole bug. The effect keeps only the media state, which lives outside Formik.
  - **`draftRevision.payload.intendedStatus` carries the host's Status choice.** `payload.status` is always `"draft"` (autosave forces it so a shadow-draft write can never publish), so it could not carry what the host picked: set Status to Draft, leave, come back, and the dropdown read Published again — the one field a draft silently forgot. Absent (drafts written before this) still means published. `update.ts` destructures named keys, so the extra field is inert on a real save.
  - **Media is its own save trigger, and its own reason to stop the host (2026-09-28).** Images/videos live OUTSIDE Formik, so they can never set `dirty` — and on Manage `initialValues` used to carry `images` from state while `enableReinitialize` was on, so every upload ran `resetForm()`, which cleared `dirty` *and* discarded anything typed but unsaved. A media-only edit therefore saved nothing and raised no dialog. `AutosaveManager` now takes **`mediaDirty`** and fires on `dirty || mediaDirty`; each page computes it against the signature of what was **last written** (seeded on mount, advanced on each successful autosave, captured *before* the request so a mid-flight edit isn't counted as saved). `initialValues` carries no media at all — nothing reads `values.images`.
  - **Three cases the dialog now names.** An **upload in flight** guards on BOTH pages regardless of `isPublished` (leave and the file lands attached to nothing) and hides the primary — saving then would publish without it. On Create, **media added before a name** is guarded too: `canSave` needs a name, so those photos belong to no record yet. And because `handleImageDelete` deletes from the live event **on the click**, a session that removed one gets an amber line saying so — "Guests keep seeing the published version" is not true of a photo already gone.
  - **The Create page has the same guard** (no publish button): leaving a half-finished event says it is saved as a draft under My Events and private until published. A primary action there could only fail validation — the form is usually incomplete. `autosaveLocked` is set the moment a manual submit starts and stays set on success, which covers both the draft branch's own navigation and every link in the post-creation modal, so no `bypass()` calls are needed.
  - **VOCABULARY RULE: "Draft" names the STATUS and nothing else; unpublished edits are "changes".** The two were both called draft on one screen — a Status dropdown reading Draft beside a banner about "autosaved changes" and a **Discard draft** button — and they mean opposite things (not published vs published with newer edits waiting), so a host could not tell which one Discard would take. The banner now says "unpublished changes", its button is **Discard changes**, and the leave dialog says "your changes are saved" / "Changes saved 1:04 AM" / **Leave unpublished**. Still legitimately "draft": the Status options, the My Events badge, Create's "Save as Draft" and its leave dialog (that record IS a draft event), and the unpublish dialog quoting the control by name. Internal identifiers are untouched — `draftRevision` is a schema field on a collection the mobile app and admin portal share, so renaming it is a migration, not copy.
  - **Logging out is OUR dialog too (2026-09-29).** `signOut` is a full page load, so a host with unpublished changes used to meet the browser's own "Leave site?" — whose wording cannot be set and which iOS Safari may not show at all. `requestAppLeave(onProceed)` in the hook asks the mounted page first and returns false when there is nothing pending, so logout is untouched on every other screen. It uses a module-level slot, not a context: the asker is `ConsoleNavbar`, nowhere near the page holding the state, and only one such page is ever mounted. **The primary is hidden on a logout** for the same reason as mid-upload — publishing navigates to My Events and would quietly drop the logout they asked for; the draft is on the server either way. Refresh, tab close and a typed URL stay the browser's: the page is being destroyed, so there is no frame left to render our own dialog into.
  - **One dialog component, `src/components/events/UnsavedDraftDialog.tsx`**, used by both screens (`primary` optional, `tone` amber/red) — same rule as `BenefitsField`: two screens must not drift about what leaving means.
  - **The dialog has three copy states, because "press Update Event" is not always a publish.** Form status switched to Draft on a published event → "Saving will unpublish this event" (red mark, button reads *Save & unpublish*; the header button switches too). Awaiting admin review → "your changes aren't in the review yet", since claiming guests see a published version would be untrue of an event nobody can see. Otherwise the plain "aren't live yet". The form's pending status leaves Formik on `FormDirtyWatcher`, which now reports `values.status` alongside `dirty`.
  - **Update Event from the dialog runs the SAME `onSubmit`**, so validation is unchanged. The destination the host clicked rides on `afterSaveUrlRef` (a ref, not an argument — Formik owns `onSubmit`'s parameters), read once at the top of `onSubmit` and cleared. The dialog closes when `isSubmitting` goes false, not when `submitForm()` resolves: the update thunk isn't awaited in there, so returning early would drop the spinner while the save was still in flight.

## Feature: My Bookings (guest-facing) + cancellation

Guest-side counterpart to `/console/bookings`. Before this, a guest had no way to see a booking after the confirmation email, and self-cancel only worked on free events.

**Page** `src/pages/my-bookings/index.tsx` — `authorizedOnly` SSR guard, public `Navbar`, dark card grid. Filter + page live in the URL (same convention as My Events). Chips: All / Upcoming / Past / Pending / Confirmed / Cancelled, each with a live count. Data via react-query + axios against `/api/bookings/mine`.

**Components** (`src/components/bookings/`)
- `BookingCard.tsx` — reproduces the public `EventCard` visual shell (`#1e1e1e` / `#434343`, 200px cover, `scale(1.03)` hover, fixed `h="24"` date+location block). Deliberately a *separate* component: `EventCard` is module-local inside `EventsListing.tsx`, fetches per-event totals and carries the admin Edit pill — reusing it would drag booking concerns into the public listing. Badge shows booking status + event time status; cancelled cards render at `opacity 0.55` with the title struck through. Unknown statuses fall back to the **confirmed** badge, never "pending approval".
- `BookingDetailModal.tsx` — house modal recipe (`#1E1E1E`, `#9C9C9C` labels). Event link via `eventPath` (never interpolate a slug), price breakdown via `pricingFromBooking`, hold expiry via `HoldExpiry`, custom answers, Cancel button.
- `CancelBookingDialog.tsx` — shared `AlertDialog` used by My Bookings, the event page and the host table. **Its whole purpose is the money warning**; copy switches on `moneyState` (`hold` → "you were not charged"; `captured` → red "non-refundable, will NOT be returned"). `asManager` flips the wording for host/admin.
- `PaymentBadge.tsx` — `PaymentBadge` + `HoldExpiry`, extracted from `ApprovalRequests.tsx` so the approvals panel, host table and guest modal can never disagree about whether a card was charged.

**Cancellation rules** — all in `src/lib/booking-cancellation.ts`, never re-derived inline.
- Cutoff is **event start**. Guests may cancel free, held and captured bookings until `startsOn`; after that the button is hidden and the API returns 403. TBD/date-poll events stay cancellable.
- Hosts and admins have **no cutoff** — they need to clean up after an event too.
- **No refunds** in any path (see "No refunds — by decision" above).
- Capacity is released only when the booking was CONFIRMED (a PENDING approval never incremented the tracker). The `CheckIn` row is deleted.

**A dead booking is one of THREE things, and the console used to call them all "Cancelled"** (2026-10-05). `BookingStatus.FAILED` is written only when a card authorization lapsed or was already canceled — `webhooks/stripe.ts` on `payment_intent.canceled`, and `approve.ts` finding the PI canceled — always alongside `payment.status: "expired"`. So the status alone distinguishes them.
- **Use `deadBookingKind` / `DEAD_BOOKING_LABEL` / `DEAD_BOOKING_COLOR` / `DEAD_BOOKING_TOOLTIP` / `deadBookingLabel`** in `src/lib/booking-status.ts`. Never re-derive, and never print `booking.status` raw — `/console/bookings/[eventId]` did, so an expired hold read as the literal word **`failed`**.
- `cancelled` (somebody ended it; `cancelledBy` says who) · `rejected` (the host declined) · **`expired`** (NOBODY acted — the ~7 day hold lapsed). Expired renders **grey, not red**: it is not the guest's doing, and telling a host the guest cancelled is backwards.
- **`DEAD_BOOKING_TOOLTIP_GUEST` is the second-person twin**, for `BookingDetailModal` — `/my-bookings` is the only surface that uses it, and the host copy talks *about* the guest.
- Covered: Guests tab (badge, check-in cell, CSV, and the filter chip, now "Cancelled / expired"), the host bookings table + its Excel export, the guest modal, and `BookingStatusPill` in `HostedEvents.tsx`. The Approvals tab already said "Hold expired" and `BookingCard` already said EXPIRED — those were right and are untouched.
- The guest's own email was always honest: `sendApprovalRejected({ reason: "expired" })` says the request "wasn't reviewed in time", that they were not charged, and offers **Book Again**.

**Host side**
- `BookingEventsDetailsTable.tsx` gained a Payment column (`PaymentBadge`) and a **Cancel** action. Cancel is gated on the new `canManage` prop (admin **or** owner); Delete stays `isAdmin`-only. `/console/bookings/[eventId]` now projects the `payment` sub-doc (minus Stripe ids) and serializes its dates.
- **Cancel is on all three host surfaces now** (2026-10-05): that table, the **Guests tab** of Manage Event, and the **Bookings & Waiting List** panel on the event detail page (`EventBookings` in `HostedEvents.tsx`). All three post to the same `/api/bookings/cancel` and mount the same `CancelBookingDialog` with `asManager` — no second endpoint, no second confirmation copy.
  - **Live bookings only.** A pending request keeps Approve / Reject, which already releases the hold and emails the guest; a Cancel beside them would be a second, differently-worded way to decline the same request.
  - The Guests tab **keeps its Delete** (`/api/bookings/delete`) alongside Cancel, by decision. Note Delete destroys the record and sends the guest **nothing** — Cancel is the normal action and the only one that writes `cancelledBy` / `cancelledAt`.
  - **Invalidate the right queries or the page contradicts itself.** Guests tab: `guests-list`, `event-bookings`, **`event-availability`** (the Approvals "doesn't fit" badges read it). Event detail panel: `eventBookings` **and `eventTotals`** — the Active / Inactive counters above the rows come from the second query.
- `sendHostCancellationNotice` emails the event owner + `ADMIN_NOTIFICATION_EMAIL` on every cancellation; non-fatal by design. It de-duplicates owner against admin, so a Jetzy-run event gets one copy. **It is the ONLY mail the Jetzy inbox gets for a cancellation** — `sendBookingCancellation` used to hardcode `tech@jetzyapp.com` into its `to` as well, which meant two near-identically titled emails per cancellation and an internal address in the guest's `To:` line (fixed 2026-10-05).

**User linkage** — paid bookings previously had **no `bookerUserId`** (35 such rows in prod); it was only ever written by `free-events.ts`. Fixed forward: `checkout/index.ts` puts `bookerUserId` in the Stripe metadata and `checkout-fulfillment.ts` persists it. Older bookings still resolve by email, which is why the email match must stay case-insensitive.

## Feature: Event Sorting & Status Badges
Canonical order everywhere: **live → future → tbd → past**. Single source of truth in `src/utils/eventSort.ts`:
- `getEventStatus(e, now?)`: `effectiveEnd = endsOn ?? startsOn`; no dates→`tbd`; `effectiveEnd < now`→`past`; `startsOn > now`→`future`; else `live` (also end-only "by mistake" events stay live until `endsOn`).
- `sortEvents(events, now?)`: bucket rank, then within-bucket — live=effectiveEnd ASC, future=startsOn ASC, tbd=createdAt DESC, past=endsOn DESC.
- `getStatusRank`, `STATUS_LABEL`, `STATUS_RANK` exports.
Consumers: `api/events/index.ts` (public list), `console/events/index.tsx` getServerSideProps (My Events — writes `timeStatus` per event, `isEnded = timeStatus==="past"`; filter chips map upcoming→live|future, ended→past, tbd→tbd), `EventsListing.tsx` client re-sort (bucket rank first, then distance within bucket when location granted).
Per-card status badge (LIVE green / UPCOMING orange / TBD gray / ENDED gray) on both public `EventCard` and My Events `ListingCard`. NOTE: event lifecycle `status` (draft/published) is separate from `timeStatus` — do not conflate.

## Feature: Premium Event tag (`premiumEvent`, 2026-09-03)
An **admin-only** toggle in **Event Options** that badges and filters an event. **It is a curation tag and nothing else** — no pricing, no membership, no hosting gate.

- **ADMIN-ONLY since 2026-10-09.** It was a host toggle; a host could tag their own event Premium, and the tag is Jetzy's curation. Same shape as free months on a referral code — **hidden in the UI, ignored on the server, never a 403**, so a stale tab still saves everything else.
  - **UI:** the switch renders only for `admin` / `super admin` on all three edit surfaces. `HostedEvents.tsx` also **omits** the key for a host rather than sending `false` — `/details` moves a key only when sent, so omitting is what keeps an admin's tag.
  - **Server (the actual rule):** `create.ts` writes `false` for a non-admin; `update.ts` and `details.ts` treat a non-admin's value as omitted (neither sets nor clears); `clone.ts` gives a non-admin an **untagged** copy (cloning must not mint a Premium event nobody chose); `draft-revision.ts` **deletes the key from a non-admin's draft**.
  - **Why the draft matters:** a shadow draft is read back as the manage form's seed by whoever opens it next. A host's draft carrying `premiumEvent: true` would be published by the first admin to press Update Event. With the key gone, `manage.tsx`'s draft seed falls back to the live event's value.
  - A host still **sees** the badge and the "· Premium" section summary — only the control is gone. Events a host tagged before this stay tagged; no migration.

- **Not the deprecated `premium` field.** That one was the retired member-discount concept and stays dead (kept only so the shared collection and the mobile app are undisturbed). Two separate fields on purpose; the comments beside both say so. Nor is it `@/components/premium/PremiumBadge`, which marks a premium *subscriber*.
- Schema `premiumEvent: { type: Boolean, default: false }` (`src/models/events/index.ts`), `IEvent.premiumEvent?`, `CreateEventFormData.premiumEvent?`.
- `create.ts` writes `premiumEvent ?? false`. **`update.ts` is preserve-on-omit** (`...(premiumEvent !== undefined ? …)`) like `mediaOrder` — the mobile app and the admin portal write this collection and must not clear a host's tag by not knowing about it. `details.ts` accepts it too — the toggle is in the **Event Options block of the on-page inline editor** alongside Require Approval / Show on Mobile, so it is in that route's zod schema, its `set`, **and its `.select()` projection** (a field missing from that projection never comes back in the response).
- Autosave needs nothing — `buildEventPayload` spreads `...values`.
- **Three edit surfaces, all of which must keep the toggle (for an admin)**: Create Event, Manage Event, and the inline "Edit" on the public event page (`HostedEvents.tsx` → `draftPremiumEvent`, seeded in `startEventEdit`, sent in `saveEventEdits`).
- Badge component: **`src/components/events/PremiumEventBadge.tsx`**, one definition for every surface. Plain markup, not Chakra, so it drops into the Tailwind pages. **Shown to everyone**, unlike the PRIVATE badge, which is admin-only.
  - Public/dashboard card (`EventListingCard`): absolute **top-left** — status + PRIVATE own the top-right, benefits own the bottom.
  - My Events row (`console/events/index.tsx` → `ListingCard`): **right edge**, above Manage Event, not in the badge cluster by the title (that cluster is *state*: status/DRAFT/PENDING/PRIVATE).
  - Event detail banner (`HostedEvents.tsx`): **shares one top-left column with the benefits chips** — two absolutes at the same corner would overlap. The wrapper renders when either exists.
  - `ListingCardPreview` passes it through, so the host's "In the events list" preview shows it too.
- Filters:
  - Public list — **its own chip group, visible to everyone** (gold active state; white = status, orange = visibility, gold = premium). `ml-auto` sits on the WRAPPER holding both right-hand groups, because the Visibility group is admin-only and would otherwise strand Premium mid-row. Param `?premium=premium`, applied in the **Mongo query** in `api/events/index.ts` **outside** the `isAdmin` branch — it can only narrow what the caller could already see.
  - My Events — one more chip on that page's single mutually-exclusive axis: `FilterKey`, `FILTERS`, `allowedFilters` and the `switch` must all agree or the chip silently falls through to `all`.
- Only "premium only" is offered, so events predating the flag need no match-by-exclusion (unlike `privacy`).

## Feature: Location Disclosure
`locationDisclosedAfterBooking` boolean on IEvent
Location hidden until booking confirmed when true
Commit: 606a968

## Feature: Referral Codes
Full CRUD: `/api/events/[eventId]/referral-codes`
Admin OR owner access
Tracks discountPercentage, commissionPercentage, usageCount, maxUses
Stats endpoint available

### Referral codes scoped to tickets (2026-09-15)
- CEO ask: a host picks, per code, which tickets of the event it works on. "Applies to" in the create/edit modal of `ReferralCodesManager` (All tickets / Specific tickets + checkboxes); a **Tickets** column in the table. `manage.tsx` passes `tickets`.
- Schema `ReferralCodes.ticketIds: [String]` (ticket `_id` strings), `default: undefined`. **Absent or empty = every ticket** — every legacy code and every mobile/admin-portal code. No migration, no index.
- **A stale list never widens.** If every scoped ticket was deleted, the code covers NOTHING; the table shows "No tickets (deleted)" in red.
- **All logic in `src/lib/referral-ticket-scope.ts`** (pure): `referralAppliesToAllTickets`, `referralCoversTicket`, `selectionHasEligibleTicket`, `referralEligibleSubtotal`, `resolveReferralTicketIds` (server: dedupe + filter to live ids, refuse a non-empty list resolving to none), `liveScopedTicketIds`, `REFERRAL_NOT_FOR_SELECTION_MESSAGE`.
- APIs: POST `referral-codes` accepts `ticketIds` (revive replaces the old scope); PATCH `[codeId]` — omitted = unchanged, `[]` = `$unset` (all tickets). `validate.ts` takes optional `ticketIds` and returns the code's `ticketIds`.
- **Mixed cart: only eligible tickets are discounted.** `buildTicketPricing` gained `referralSubtotal` (defaults to the whole subtotal). A selection with no eligible ticket is **refused** ("This code doesn't apply to the tickets you selected"), in `validateReferralCodeForEvent(eventId, code, selectedTicketIds)`, the modal and both checkout endpoints.
- `api/checkout`: eligibility decided from the STORED ticket matched by price id, never the body. The Stripe coupon's `applies_to.products` lists only eligible tickets' products whenever the code is scoped (every ticket price is minted with its own `product_data`, so products are per-ticket). `metadata.referralSubtotal` stamped; `checkout-fulfillment.ts` records `discountAmount` from it (falls back to the subtotal for older sessions).
- **Free months from a code follow the scope** — granted only when a covered selected ticket sells that membership (checkout + modal).
- Standalone `/premium?code=&event=` share link is unaffected — there is no ticket.

### Default referral codes on admin-created events (2026-09-15)
- When an **admin / super admin** creates (`api/events/create.ts`) or clones (`[eventId]/clone.ts`) an event, `seedDefaultReferralCodes` (`src/lib/default-referral-codes.ts`) adds **`JETZY-ME`** (2 free months of Jetzy Premium) and **`1M-OFF`** (1 free month): 0% discount, all tickets, unlimited uses, active. Host-created events get none.
- Upsert with `$setOnInsert` (idempotent) and best-effort — errors are logged, the event is still created. An 11000 means the per-event index migration (`scripts/migrate-referral-code-index.ts`) is missing on that database.
- The free months only apply on tickets that sell Premium. These are event referral codes, unrelated to the `TRIAL_CODES` invite codes of the same names on `/subscribe`.

## Feature: Invite Code on QR Signup (user-level referral, NOT event referral codes)
- **REMOVED 2026-12-02** — the QR page is the email-code form now, with no invite code. See "One sign-in form for login AND signup". History below.
- UI: `jetzyqrsignup.tsx` — optional invite-code input, first field. Non-empty code live-verified via `VerifyReferralCodeApi` (`src/services/auth/authapis.ts`) → `GET external:/v1/referral/verify/{code}` (200 = valid; main Jetzy backend, same host as SSO). Invalid → inline error, blocks submit. Empty → skipped.
- `refCode` flows: page → `handleEmailSignup` spread → `/api/create` → stored on EventUsers (`refCode` field in `eventUsersModal.ts`) + forwarded to main backend `/v1/accounts/create` (see Auth API section). `SignUpFormData.refCode?` in `src/types/form.ts`.
- SSO (Google/Apple) signup does NOT carry invite code (goes through firebase-auth provider).

## Feature: QR Signup Attribution + Analytics
- **Since 2026-12-02 the email path is the code form** — the row is written by `api/auth/verify-login-otp.ts` for a NEW account only (see "One sign-in form for login AND signup"). `/api/create` is no longer posted to by the page.
- `EventUsers` gained `signupSource` (e.g. `"jetzyqrsignup"` / `"signup"`) and `signupSessionId` (analytics sessionId at signup) — both optional + indexed, in `src/models/eventUsersModal.ts`.
- Email path: `jetzyqrsignup.tsx` reads `sessionId` from `useAnalytics()` and spreads both fields into `handleEmailSignup` → `SignUpFormData` → `/api/create` → `EventUsers.create`.
- SSO path: `handleGoogleLogin`/`handleAppleLogin` in `useSignup.ts` take `{ signupSource, signupSessionId }` and forward them as `signIn("firebase-auth", …)` credentials; the provider in `[...nextauth].ts` stamps them on `EventUsers.create`. SSO rows have no location and no invite code.
- `/api/auth/start-signup` stamps `signupSource: "signup"`.
- Legacy rows (pre-field) are classified at **query time only**, never written back: `location`/`placeId` are collected exclusively on `/jetzyqrsignup`, so their presence infers a QR signup (`isInferred: true` → "QR (inferred)" badge). Shared matcher + date/CSV helpers live in `src/lib/qrSignups.ts` (`qrSourceMatch`, `buildDateFilter`, `escapeCsv`, `escapeRegex`).
- Funnel caveat surfaced in the UI: form focus/submit stages only exist for post-journey-tracking sessions, and `submit` fires for the email `<form>` only — the Google/Apple buttons sit outside it, so social signups jump straight to "Account created".
- Welcome email (`sendWelcomeEmail` in `send-grid.ts`): CEO-approved invite-only copy; single font (`'Times New Roman', Times, Arial, serif` inlined on EVERY element — Outlook doesn't inherit); "Jetzy Select Concierge" → https://selectmember.jetzy.com/; no greeting line; no temp password (users use Forgot Password); signoff "Live the Jetzy Life! / Jetzy.com / Live like a Traveler | Travel like a Local"; order: body → closing → signoff → app-badge CTA → plain-divider safety text (yellow box removed). Store badges: `public/email/*-badge-v2.png` — trimmed artwork, identical 404×120 canvases, displayed 135×40 (old `-336x120.png` kept for already-sent emails; Gmail proxy caches by URL, so changing badge art requires NEW filenames).

## Feature: Check-in Portal
QR code + manual check-in
`CheckInPortal.tsx` (28KB) — main component
Tracks: totalTickets, checkedInCount, checkInHistory[], guests
Admin OR owner access on all check-in APIs

### Fast QR check-in — live scanner, one scan = one guest (2026-11-18)
- **📷 Scan opens `src/components/checkin/LiveTicketScanner.tsx`**: a full-screen camera that stays on and checks in every ticket QR it reads. The old Capture & Scan → booking card → Check In flow is gone from the scan path (the manual email/ref search + Validate + Check In is unchanged).
- **`POST /api/check-in/scan` `{ eventId, bookingRef }`** — admin or owner. One round trip, **+1 guest, atomic**: `$setOnInsert` upsert of the `CheckIn` row (relies on the unique `bookingId` index — present on staging `test-v2`; an 11000 from a racing first scan is ignored), then a conditional `$inc` that only matches while `checkedInCount < total`. Five parallel scans of a 3-guest QR can only ever seat 3. Outcomes: `checked_in` / `already_full` (status true), `pending` / `cancelled` / `not_found` / `not_ticket` (status false, `data.outcome`).
- **Re-scan rule (user decision)**: the camera sees a held QR many times a second, so the code just acted on is BLOCKED until it has been out of view for `REARM_MS` (1000ms). Holding it up never adds a guest; moving it away and back seats the next one. A different QR is acted on immediately. One request in flight at a time.
- Decoding: native `BarcodeDetector` (Chrome/Android) when available, else `jsQR` on a frame downscaled to 640px, every ~120ms. Big coloured result banner over the video (green / amber / red), vibration + beep, last 5 scans listed, screen wake lock while open.
- After each check-in the portal invalidates react-query `["checkInStats", eventId]` and refetches the guest list.
- **Only a QR deliberately shown counts** (fix after a 2026-11-18 staging incident: the host scanned one ticket and a second booking whose QR was merely in view on the same screen was checked in 2.4s later — every test booking goes to one inbox). A code must be read in `STEADY_HITS` (3) consecutive decodes (~0.4s); EVERY code acted on is remembered in `seenRef` until out of view for `REARM_MS` (it used to remember only the last one, so two QRs in view could take turns re-triggering); a frame with 2+ distinct codes (BarcodeDetector) checks in nothing and shows "Two QR codes in view"; new codes are ignored for `RESULT_PAUSE_MS` (1.2s) after each result.
- **No undo** — by decision (2026-11-18).
- `record.ts` (manual path) is still read-modify-write; a manual check-in racing a scan on the same booking at the same instant could clobber the count. Accepted — not the door's normal path.

### Check-in tiles open the list behind them (2026-11-20)
- **Each stat tile on `/console/events/[eventId]/check-in` is a button** (`CheckInStats.tsx`) that opens `src/components/checkin/CheckInListModal.tsx` on its own tab: Checked In → **Checked in**, Remaining → **Not checked in**, Total Bookings / Total Tickets → **All bookings**. Tabs carry GUEST counts (bookings for All), search by name / email / booking ref, one card per booking with a "2 of 3 in" badge, ticket names, last check-in time + who did it, and the ref. Full-screen on phones.
- **`GET /api/check-in/list?eventId=`** — admin OR owner. One row per booking from `Bookings` + `CheckIn` (ticket names off the event's embedded `tickets`). No payment fields.
- **Stats and list share ONE population: `liveCheckInBookingsFilter` in `src/lib/check-in-bookings.ts`** — `isDeleted: { $ne: true }` + status NOT pending / cancelled / rejected / failed / refunded, i.e. exactly what the door (`scan.ts` / `record.ts` / `validate.ts`) accepts. `stats.ts` used to count `status: confirmed` only, which left out `checked_in` bookings (mobile app) that the door lets in, and summed `checkedInCount` over EVERY `CheckIn` doc for the event, including bookings later cancelled. On staging one event read 8 bookings / 13 checked in, where the true figures are 12 / 8. `remainingGuests` is now summed per booking (never below 0), the same sum as the "Not checked in" tab.
- **The old bottom card is renamed "Guest details collected"** — it reads `EventGuest` (`/api/check-in/guests`), written only by `record.ts`'s "collect guest details" option, so scan check-ins never appeared in it. Logic unchanged.
- A manual check-in now invalidates `["checkInStats", eventId]` too (it used to wait for the 30s poll); both check-in paths invalidate `["checkInList", eventId]`.

### Walk-in "scan to buy" QR + guest check-in QR on the success screens (2026-11-17, CEO ask)
- **Walk-in QR** — `src/components/WalkInTicketQR.tsx`, under `CheckInPortal` on `/console/events/[eventId]/check-in`. Shown to an admin / super admin or the event's owner. Encodes `eventUrl(window.location.origin, slug) + "?buy=1"`; Show full screen (large QR to turn toward the guest) + Copy link. While the event can't sell (`isPendingAdminApproval`, `status === "draft"`, or `getEventStatus === "past"`) the card shows a note instead of a QR.
- **`?buy=1` is decided on the EVENT PAGE at scan time** (`EventTicketsComponent.tsx`), never on the check-in side — a ticket can be added or sell out while the door screen is open. One ticket, not sold out → `handleTicketSelection` then `handleCheckoutClick` (so the membership cap / stock checks / funnel tracking all still run); free event with no tickets → `handleCheckoutClick`; otherwise scroll to `#event-tickets`. Waits for the availability query to settle (unloaded availability reads as unlimited). The param is consumed with a shallow `router.replace` (other params kept) and latched, so refresh / closing the modal doesn't reopen checkout. Inert under `?preview=1`. Survives the retired-slug redirect (`withQuery`).
- **Guest check-in QR** — `src/components/bookings/CheckInQR.tsx` renders the BARE `bookingRef` (same payload as the email, so the scanner and `validate.ts` need nothing new) + the ref in text. On the free success pop-up (`EventCheckoutModel.tsx`, `freeRegistrationSuccess` only) and paid `/success` (only when the booking returned by `/api/checkout/confirm` exists and is not pending / cancelled). **Never for a pending request** — check-in refuses those.
- **The free pop-up no longer reloads the page after 2.5s** — that wiped the QR. `reloadOnCloseRef` reloads when the pop-up closes instead (any close path, via the `showCheckout` reset effect); still skipped for app buyers (`cameFromApp`).

---

## App Links / Universal Links (IMPLEMENTED 2026-12-07)
- `/.well-known/apple-app-site-association` + `/.well-known/assetlinks.json` are served by `src/pages/api/well-known/*` via `beforeFiles` rewrites in `next.config.mjs`. Content = the mobile team's spec, in **`src/lib/app-links.ts`** (change it only with them — the app must handle every path the AASA claims).
- **Picked by request HOST**: `events.jetzy.com` → production app (`3HRATPKGBE.Jetzy` / `com.icreon.travelconnect`, + `get_login_creds`); anything else (jetzy-events.vercel.app, previews, localhost) → staging app. A preview must never claim links for the production app.
- AASA claims `/*` except `/subscribe*`, `/login*`, `/api/*`, `/_next/*`, `/assets/*`, and any url with `#no_universal_links`. So emailed links to `/success`, `/my-bookings`, `/cancel-booking`, `/manage-membership`, `/premium`, `/auth/*`, `/console/*` and albums also open the app when installed.

## Feature: Return to the mobile app after checkout

The Flutter app sends buyers here to pay. It opens the **system browser**
(`LaunchMode.externalApplication` in `event_native_details_screen.dart`), not an in-app webview,
so once the browser is up the app has left the foreground: there is no webview to dismiss on
success and no way for the app to observe the outcome. The only route back is a link the OS
routes to the app.

**Deep link:** `https://jetzy.com/jetzy_event?eventId=<id>&bookingRef=<ref>&status=<status>`
— registered on jetzy.com as a universal link / app link, and verified opening the app from a
WhatsApp tap. Held in `NEXT_PUBLIC_APP_RETURN_URL`; mobile owns the value, web sets the variable
(Vercel, per environment). `NEXT_PUBLIC_` is baked at build time, so **changing it needs a
redeploy**. Unset = every buyer keeps the old "Back to Event" / "Try Again" behaviour, so the
feature is inert until it is configured.

- **Use `src/lib/app-return.ts`** — `queryMarksAppOrigin`, `rememberAppOrigin`, `cameFromApp`,
  `buildAppReturnUrl`, `useAppOriginTracking`. Never re-derive inline.
- **Arrival markers:** `src=app`, `external=true` (already appended by `/login` when it forwards
  a magic-token arrival, so logged-in app buyers work with no mobile release), `app=1` (our own,
  coming back off Stripe). Tracked in `_app.tsx` because the marker is on the visit's FIRST url
  and is long gone by the time a checkout modal mounts.
- **The flag rides the Stripe redirect URL, not just sessionStorage.** `api/checkout` stamps
  `&app=1` onto `success_url` and `?app=1&eventId=` onto `cancel_url` when the client sends
  `fromApp`. `/cancel` never sees a Stripe session, so it cannot recover the event id any other
  way.
- **`ReturnToAppButton` is an anchor the visitor TAPS, never an auto-redirect.** iOS will not
  open a universal link from a JS-initiated navigation without a user gesture — it follows the
  https URL instead, and `jetzy.com/jetzy_event` answers **404 with a marketing page**. An
  auto-redirect would put a 404 in front of someone who just paid.
- **`buildAppReturnUrl` returns null without an event id** — a deep link lacking one drops the
  buyer on the app's generic feed with no sign of what they bought. Rendering the web fallback
  is better.
- The free path never leaves the origin, so it keeps `bookingRef` in component state and
  **skips its 2.5s `window.location.reload()`** for app buyers — the reload would destroy the
  return link before it could be tapped.
- Ids on `/success` come from **Stripe session metadata** (`eventId`, `bookingRef`), the only
  copy that survives the redirect intact.
- **Known gap (mobile side):** the logged-out branch opens a bare `/{eventId}` with no marker,
  indistinguishable from a Google result. Mobile should append `?src=app` to both branches.
- The app is not known to read `bookingRef` / `status` yet — they are additive, ignored until
  mobile ships support.

---

## Key Patterns

### getServerSideProps auth
```ts
const authResult = await authorizedOnly(context)
if ('redirect' in authResult) return authResult
```

### Serialize ObjectId in props
```ts
const { ownerId: _o, ...rest } = doc  // strip before spreading
```

### API ownership check
```ts
const userRole = (session.user as any)?.role
const isAdmin = userRole === "admin" || userRole === "super admin"
const userId = (session.user as any)?._id?.toString()
if (!isAdmin && event.ownerId?.toString() !== userId) {
  return sendResponse(res, null, "Forbidden.", false, ResCode.FORBIDDEN)
}
```

### Events filter (console list)
```ts
const ownerFilter = isAdmin ? {} : { ownerId: userId }
const events = await Events.find({ isDeleted: false, ...ownerFilter })
```

---

## Environment
- `NEXT_PUBLIC_EXTERNAL_API_BASE_URL` — external Jetzy API for JIT user sync
- `NEXT_PUBLIC_APP_RETURN_URL` — deep link back into the Jetzy mobile app after checkout
  (`https://jetzy.com/jetzy_event`). Unset = feature off. See "Return to the mobile app".
- Firebase client + admin config in `src/configs/firebase.ts` + `firebase-admin.ts`
- Stripe keys in env
- SendGrid API key in env
- MongoDB connection string in env

---

## Commit History (recent, as of 2026-05-04)
- `86af2a6` — draft/published event validation + redirection flow to my events
- `f2f23e8` — draft feature for event
- `5b977a7` — safari date poll issue fix
- `f23c2b0` — share feed/discussion link, QR code, jetzyqrsignup in console navbar
- `f520137` — vote bug for mobile event, strip id bug
- `606a968` — optional dates, locationDisclosedAfterBooking, datePoll, CORS fix

---

## Location disclosure, one sender name, signup invite code (2026-08-18)

**A booked guest sees the address.** `locationDisclosedAfterBooking` used to show
"Location will be disclosed after registration" to everyone permanently — including a guest who
had booked and was signed in with the same email, and including the host who typed it in.
`HostedEvents` now gates on the booking it *already* fetches for the Cancel button
(`/api/bookings/my-for-event`): a live booking or `canManage`. That endpoint already excludes
cancelled / rejected / expired bookings, so the only extra exclusion is **pending** — awaiting
approval is not being approved. Use `isPendingBooking` from `src/lib/booking-status.ts`.

The address also comes back on that response as `eventLocation` (withheld while pending), which
is what lets it appear straight after a booking made on the page rather than on the next load.

> **Still leaked, deliberately.** The real address is serialised into the page props for every
> visitor and only hidden in the UI. Closing that means masking in `[slug].tsx`
> `getServerSideProps`, which changes what other consumers receive — explicitly deferred, not
> forgotten. Don't tell a host it is hidden.

**One sender: `mailFrom()`.** `from:` was a bare address string in ~20 sends, so mail clients
displayed the mailbox name — every Jetzy email arrived from **contact**. `mailFrom()` in
`send-grid.ts` supplies name and address together, with a single `SENDER_NAME = "Jetzy"`, and is
now the only way `from` is set. The address is unchanged, so SendGrid sender verification and
domain reputation are untouched. The two **admin-inbox** alerts keep "Jetzy Security" /
"Jetzy Compliance" on purpose: those are triage labels in a shared internal mailbox.

**The ticket confirmation links back to the event** — `buildEventUrl(baseUrl, slug)`, never
interpolation.

**`/signup` accepts an optional invite code**, mirroring `/jetzyqrsignup`: `VerifyReferralCodeApi`
runs only when the field is non-empty (a blank code must never block a signup), `start-signup.ts`
stores `refCode` on the `EventUsers` record, and **`complete-signup.ts`** forwards it to
`/v1/accounts/create`. That call waits for the password step because the backend requires a
password and a verification-link signup has none until the link is followed. Best-effort with an
8s abort, 409 treated as success, failures logged and swallowed — a referral outage must never
stop someone finishing their own signup.

---

## Mobile referral code on the Premium card (2026-09-14)

- **Where:** `/subscribe`, `/premium`, `PremiumPaywallModal` only. Signup is unchanged.
- **What counts:** a code that is NOT in `TRIAL_CODES` and has no `event` param is checked against the Jetzy backend `GET /api/v1/referral/verify/{code}` via `checkMobileReferralCode` in `src/lib/mobile-referral.ts` → `valid | invalid | unavailable` (4xx = invalid, 5xx/timeout = unavailable; bad code verified to return 400).
- **What it grants: nothing extra.** A valid code keeps the standing offer (`DEFAULT_TRIAL_MONTHS`), silently withheld from returning members, same as an empty field. It counts as a code for `applicationRequiredForPurchase` (skips the application gate).
- **Card:** signed out → checked in the browser (600ms debounce); signed in → `/api/subscriptions/invite-code` returns `{ valid: true, kind: "mobile_referral", code, months?, label?, chargesFrom? }`. Shows "Referral code applied.". Invalid → existing "isn't valid — continuing without it"; unavailable → "couldn't check … continuing without it" (code dropped, standing offer kept).
- **Checkout:** `/api/subscriptions/checkout` re-verifies; `unavailable` → 400, `invalid` → existing invite-code 400. Valid → metadata `mobileReferralCode` (never `referralCode`, which the webhook counts against an event's `maxUses`).
- **Recorded:** webhook writes `membership_purchases.mobileReferralCode` with `source: "mobile_referral"`. `/api/analytics/memberships` searches it, exports it (CSV column "Mobile Referral Code"), and returns `mobileReferralCodes[]` per-code totals; growth page Jetzy Premium tab shows them + source filter.
- The referrer is **not** credited on the Jetzy backend — analytics only, by decision.
- **Application gate is enforced in `/api/subscriptions/checkout`** (same day): gate ON + no code accepted by that route → 403 `{ applicationRequired: true }`; an open application (`awaiting_card`/`under_review`) → 400 `{ applicationInProgress: true }`. Codes that skip the gate: `jetzy-me`, `1m-off`, host referral link, valid mobile referral code. Cards react by opening the questions / refreshing `premium-application-mine`.

---

## Free months of Jetzy Premium from a code (2026-08-18)

Two different codes can now hand out free membership months. They share the mechanism — a Stripe
**trial**, never a coupon — and nothing else.

| | Where it is typed | Where the offer lives | Applies to |
|---|---|---|---|
| Invite code | `/subscribe`, `PremiumPaywallModal` | `TRIAL_CODES` in `src/lib/invite-trial.ts` (hardcoded) | A direct Premium subscription |
| Referral code | Event checkout | `referralCodes.freeMembershipMonths` (per code, **admin-set** since 2026-10-06) | A **ticket that already sells Premium** |

**A trial, not a 100%-off coupon.** `trial_end` bills nothing until the date it names and then
charges the normal price — which is exactly "2 months free, then $20/month". A 100% coupon would
raise a $0 invoice every cycle forever, and would need product scoping to avoid discounting Full
Concierge as well.

**`trialing` already counts as an active membership everywhere** — `findActiveSubscriptionForProduct`,
`hasActiveMembershipSubscription`, the webhook, and `startMembershipSubscription`'s own activation
write all treat it as active. So a trial member gets member benefits, is skipped from being charged
the membership on their next bundled ticket, and reads as a member on selectmember.jetzy.com.

### The referral-code half

- **One number, `freeMembershipMonths` (0–12), not a tickbox plus a count.** Two fields can
  disagree — ticked with zero months, three months with the box unticked — and then the record no
  longer says what the buyer gets. Absent (every pre-existing code) means none. An **admin** sets
  it when creating the code (admin-only since 2026-10-06 — a host neither sees nor can write the
  field); the table shows it.
- **Premium only, by decision.** Full Concierge is sold on selectmember.jetzy.com's terms; we don't
  give their product away. Enforced server-side in both checkout endpoints, and the checkout modal
  only previews the offer when the selection is actually buying Premium (`chargedKeys`) — a code
  carrying months is worth nothing on a ticket that sells no membership, or to a buyer who already
  has one, and saying "2 months free" there describes a gift nobody receives.
- **`amount` is money that moved; `renewalAmount` is what it renews at.** A gifted line is charged
  $0 today, so `amount: 0` — which keeps `payment.amount`, `bookingMembershipTotal` and the
  `booking.total` reconciliation in `approve.ts` correct — while `renewalAmount` carries the price
  the receipt must state. Every receipt path (success page, ticket email, approval email) prints
  the renewal price plus "free for N months", never `$0.00/month`.
- **`recurringTotal` skips trial lines**, so `dueToday` matches what Stripe actually charges. The
  line still renders: it is a recurring charge the buyer has agreed to, and hiding it is the
  disclosure failure this whole path exists to avoid.
- **A trial line is never a Stripe line item.** `api/checkout` filters it out of `line_items` — a
  $0 line item is rejected outright — but the order stays `chargesMembership`, so it still gets a
  `customer` and `setup_future_usage: "off_session"`. Without the saved card the membership would
  have nothing to bill when the trial ends.
- **The offer is STORED on the booking, never re-resolved.** `trialMonths`, `priceId`, `interval`
  and `renewalAmount` ride on `booking.payment.memberships[]`, because `bookings/approve.ts` never
  sees the Stripe session and a code edited (or a plan price changed) while a request sits pending
  must not move the buyer onto terms they were never quoted.
- **Free path (`checkout/free-events`)**: a bundled ticket that would otherwise be rejected as
  "still owing a membership" is now allowed through when the code settles it. There is no card on
  this path, so the subscription is created without a payment method and
  `startMembershipSubscription` sets `trial_settings.end_behavior.missing_payment_method: "cancel"`
  — otherwise Stripe raises an invoice nobody can pay and the subscription sits `past_due` forever.
  A gift that expires is the honest shape of it.
- **`approve.ts` starts memberships OUTSIDE the capture branch.** It used to sit inside
  `if (needsCapture)`, which was fine while a hold was the only way a booking could owe a
  membership. A free ticket + a gifting code has no PaymentIntent at all, so those approvals would
  confirm the booking and silently drop the gift. With no hold there is also no Customer from
  Stripe, so one is resolved via `resolveStripeCustomerForUser`.
- **A gift counts as a use of the code.** Both the free path and `approve.ts` increment
  `usageCount` when membership months were granted, even against a $0 ticket where nothing was
  discounted — otherwise `maxUses` would never limit the gifts.

### Files

`src/lib/invite-trial.ts` (invite codes), `src/models/events/referral-codes.ts`
(`freeMembershipMonths`), `src/lib/referral-validation.ts`, `src/lib/membership-subscriptions.ts`
(`trialMonths`, cardless `end_behavior`), `src/lib/ticket-pricing.ts` (`RecurringCharge.trialMonths`),
`src/lib/checkout-fulfillment.ts`, `src/pages/api/checkout/index.ts`,
`src/pages/api/checkout/free-events.ts`, `src/pages/api/bookings/approve.ts`,
`src/pages/api/events/[eventId]/referral-codes/{index,[codeId],validate}.ts`,
`src/components/console/ReferralCodesManager.tsx`, `src/components/EventCheckoutModel.tsx`,
`src/pages/success.tsx`, `src/lib/send-grid.ts`.

---

## Membership follows the PERSON, not the document (2026-08-18)

**The bug:** buy Premium while signed in and the badge plus "Manage membership" appear; log out,
log back in, and they are gone. Nothing was cancelled — the membership was being read off the
wrong document.

One person can hold **two** account documents in the same database:

- `users` — created by every checkout (`createOrUpdateUser`) and by the mobile app;
- `eventusers` — created by this portal's own signup and social login.

`[...nextauth].ts` binds a session to whichever collection it finds them in first (the order
depends on the `isJetzyMember` flag on the login request, with a fallback to the other), while a
purchase attaches the membership to the account behind the **checkout email** — `subscriberId` in
`api/checkout`, which is deliberately the typed address and not the session. When those two
resolve to different documents, `/api/subscriptions/me` — which looked the user up by session id
alone — reported no membership for someone who is being billed monthly.

**Fix: `findMembershipRecord(userId, email)` in `src/lib/premium.ts`**, used by every membership
read (`subscriptions/me`, `current-plan`, `portal`, `checkout`, `invite-code`) in place of
`findUserRecord`. It resolves by identity:

1. an **active membership** on the signed-in document settles it, with no second lookup;
2. otherwise the same email, case-insensitively, in both collections (one projected `findOne`
   each — email is unique per collection);
3. a live membership is preferred over a bare billing record. A Stripe customer id alone is
   enough to open the portal (cancelled, `past_due`) but it is **not** a membership and must
   never shadow the document that holds one.

It also links the Stripe customer id onto the signed-in document when that document has none —
which is what stops the next `resolveStripeCustomerForUser` opening a **second** Stripe customer
for someone who already has one. A *different* stored id is never overwritten: it belongs to
their other subscription (same rule as `linkStripeCustomerByEmail`).

> `session.user.isPremiumSubscriber`, stamped at login in `[...nextauth].ts`, still reads only the
> login document. Nothing in the UI consumes it (the navbar and paywall use `usePremiumStatus` →
> `/api/subscriptions/me`), so it was left alone rather than given a query at every sign-in.

**The real cure is one account per person.** This resolves the symptom for reads; it does not
merge the duplicates.

## Invite-code trial now covers ANNUAL (2026-08-18)

`TRIAL_CODES["jetzy-me"]` was `intervals: ["month"]`. It is now `["month", "year"]` — a product
decision, since the earlier restriction was about disclosure, not mechanics: the same two free
months precede a **$200** charge on annual instead of $20.

So the acceptance message no longer says a bare "2 months free applied." Both doors (`/subscribe`
and `PremiumPaywallModal`) now render `trialDisclosure` from `src/lib/invite-trial.ts` against the
price of the interval **currently selected** — "2 months free, then $200/year from Oct 18, 2026.
Cancel any time." — and it is re-checked whenever the buyer flips the interval, because the answer
changes with it. `chargesFrom` comes from `/api/subscriptions/invite-code`, which already returned
it.

Nothing else changed: `subscriptions/checkout` was already passing the price's real interval to
`resolveTrialCode`, so an annual purchase with the code now resolves instead of being refused.

## The portal config env var IS the switching lock (2026-08-18)

An annual member on a trial was shown **"Update subscription"** in the billing portal. Nothing in
the code had changed — `STRIPE_PORTAL_CONFIG_ID` was simply never set in that environment, and
`billingPortal.sessions.create` without a `configuration` uses the **account default**, which has
`subscription_update` enabled. Every guard in `portal.ts` about scoping the switch to Premium is
downstream of that one variable being present.

- `portal.ts` now logs an error when it is missing, rather than degrading invisibly.
- The switch flow is **monthly → annual only**, checked server-side. `canSwitch` in
  `current-plan.ts` kept the button off an annual member's card, but a hand-made
  `flow: "switch"` request still built a year→month flow and Stripe would carry it out. Mid-term
  downgrades leave an unused credit that nothing here refunds.

Test-mode configurations: default `bpc_1U5WCiB7XccR5GE08VxzpoXf`, switch
`bpc_1U5j0eB7XccR5GE06Iv5s7as`. Live mode needs its own pair —
`npx tsx scripts/create-portal-config.ts [--switch]`, then set the variable and redeploy (a
server env var only reaches a build made after it was added).

## Membership emails: welcome and plan change (2026-08-18)

Two gaps in the lifecycle: buying Jetzy Premium from **"Buy Jetzy Premium"** sent nothing at all
(the first invoice is deliberately skipped in `invoice.paid`, which only emails on
`subscription_cycle`), and a **monthly → annual switch** sent nothing either — that happens inside
Stripe's portal, so the member had only their card statement to tell them what they now pay.

`sendMembershipStarted` and `sendMembershipPlanChanged` in `send-grid.ts`, both fired from
`webhooks/stripe.ts`, both best-effort.

**Welcome — `checkout.session.completed`, gated on `metadata.purpose === "premium_subscription"`.**
That marker is stamped by `/api/subscriptions/checkout`. Any other subscription Checkout Session
on this Stripe account belongs to selectmember.jetzy.com, which sends its own confirmation. A
membership sold WITH A TICKET never reaches this branch — `mode: "payment"`, subscription created
afterwards by `startMembershipSubscription`, recurring terms already on the ticket receipt.

Trial-aware: with an invite code the copy reads "free until 18 October 2026, then $200/year",
because nothing has been charged yet and the date the first payment lands is the whole point.

**Plan change — `customer.subscription.updated`, detected from `previous_attributes.items`.** The
interval is deliberately not stored (a stored copy goes stale the moment someone switches in the
portal), so there is nothing local to compare against. Stripe includes `items` in
`previous_attributes` only when the items actually changed, so a trial converting or a card being
replaced doesn't fire it. The previous price is retrieved so the message can name both rates —
stating only the new one reads like a price rise nobody announced.

## Deleting a referral code now frees its string (2026-08-18)

Delete a code, create it again, and the form said **"Referral code already exists"** with an empty
table behind it. `code` carries a plain `unique: true` index with no partial filter while delete is
a soft delete (`isDeleted: true`), so the removed row still owned the string and the insert hit a
duplicate-key error that was being reported as a duplicate code.

`POST /api/events/[eventId]/referral-codes` now revives the soft-deleted row instead of inserting
beside it — reassigning `eventId` (the string is unique across events, so the host asking for it
now is the one who gets it) and restarting `usageCount` at 0, since this is a new offer with its
own `maxUses`. Past redemptions are unaffected: the stats endpoint counts them from bookings,
which store the code string.

A partial index would be the other fix and is deliberately not taken — the mobile app and admin
portal share this collection, and `syncIndexes` on it is already forbidden elsewhere in this
codebase for the same reason.

**Editing.** `ReferralCodesManager` now opens the same modal prefilled, saving through the
existing PATCH: discount, free Premium months, max uses, active. The **code text itself is
read-only** — bookings record the string rather than the id, so renaming one would orphan every
redemption already attributed to it.

## Referral and membership reporting (2026-08-18)

Two questions that had no answer: *how many people came in on which referral code*, and *who
bought Jetzy Premium — and which of them used an invite code*.

### `/console/analytics/growth` (admin)

One page, two tabs, linked from the analytics header. Both tabs export CSV across the whole
filtered set rather than the page being displayed, matching the QR signup export.

### Referral codes — read from bookings

`GET /api/analytics/referrals`. Every booking stores the code string it was bought with, which is
why the report reads bookings rather than `usageCount` on the code: that counter restarts when a
host deletes and recreates a code, and it says nothing about who, when, or for how much.

- Grouped by **code + eventId**. A code string is globally unique but can be reassigned to another
  event when it is revived, and folding those together credits one event with another's sales.
- Buyers are counted as **unique lowercased emails**, not bookings — one person booking twice is
  one person.
- Cancelled / rejected / failed / expired are excluded by default (`includeCancelled=true` keeps
  them). Classified by exclusion, since `status` is not a closed set.
- `code=ABC` returns the individual bookings behind one code — the list to hand over when someone
  asks who a campaign actually brought in.
- Admin sees every event; an owner's queries are constrained to their own `ownerId` events before
  anything else runs.

### Membership sales — a new collection

`membership_purchases` (`src/models/events/membership-purchases.ts`), one row per sale, written at
the moment the subscription is created and never updated. Current state stays on the user
document; this is the sale as it happened.

`source` is the field the whole report turns on:

| | |
|---|---|
| `subscribe` | bought deliberately at `/subscribe` or the paywall |
| `ticket` | came with an event ticket, first period paid |
| `gift` | came with a ticket, first months given away by a referral code |
| `external` | a subscription on this Stripe account this app didn't sell (selectmember.jetzy.com) |

Writes **upsert on `stripeSubscriptionId`**, so a redelivered webhook updates one row instead of
inflating the count, and use `$setOnInsert` for the codes and source — the first write is the one
that saw the checkout, and a later replay carrying less context must not blank it.

**The invite code is finally recorded.** It was previously applied to Stripe's `trial_end` and
then forgotten, so "how did that campaign do" was unanswerable. `subscriptions/checkout.ts` now
stamps the resolved code into the Checkout Session metadata and the webhook reads it back.

`GET /api/analytics/memberships` is **admin only** — a list of paying customers with their email
addresses. Filters: membership, source, has/hasn't an invite code, free-text, date range.

**No backfill.** Sales predating the collection are absent, and the empty state says why: Stripe
holds no record of our events or codes, so anything reconstructed would be invented.

## Referral report, per event (2026-08-19)

The referral report is now a shared component, `src/components/analytics/ReferralPerformance.tsx`,
rendered in two places:

- `/console/analytics/growth` — every event (admin);
- the event manage page, **Referral Codes** tab, behind the **Analytics** action on each row —
  that one code, for the host who owns the event.

The per-event report is deliberately NOT rendered under the codes table. That tab exists to manage
codes; a permanent report below them pushed the create/edit/delete work off the screen. The `code`
prop filters the same summary the platform page reads rather than re-deriving totals from the
bookings, so the two views can't disagree about one code.

One component on purpose. A host looking at their event and an admin looking at everything are
asking the same question, and two implementations would eventually disagree about it. Scope comes
from the `eventId` prop; `/api/analytics/referrals` independently constrains a non-admin to their
own `ownerId` events, so the embed cannot be widened by passing someone else's id.

**"All buyers"** (`detail=bookings`, no `code`) lists everyone across every code in scope with a
Code column — a host wants that before they want any single code's list. The per-code **Buyers**
button is unchanged. Both export CSV over the full filtered set.

## Premium page funnel: opened vs. bought (2026-09-03)

`/console/analytics/growth` gained a fourth tab, **Page funnel** — how many people opened
`/premium`, `/subscribe`, or a host's referral share link (`/premium?code=&event=`), how many
started checkout, and how many actually bought. None of that existed before: generic pageviews
covered `/premium`/`/subscribe` but only by `router.pathname`, which drops the query string, so a
referral link's `?code=&event=` was invisible and there was no "opened but didn't buy" number
anywhere.

**New collection `premium_page_views`** (`src/models/events/premium-page-view.ts`), same shape as
the album funnel (`event-album-views`): anonymous, keyed on the analytics `anonId`, one row per
**(page, code, anonId)** so a plain visit and a referral-link visit by the same person are two
rows, and stage timestamps write with `$min` so the earliest moment wins. `views` counts return
visits. Index built by `scripts/create-premium-view-index.ts` (`autoIndex: false`, run once per
database — same rule as every other analytics collection here).

Three stages, two different writers:

- **`landed`** and **`checkout_started`** — written client-side by `POST
  /api/analytics/premium-view` (mirrors `albums/[albumId]/view.ts`: zod-validated, rate-limited,
  never fails loudly). `src/lib/premium-view-tracking.ts` (`trackPremiumView`) is the one call
  site both pages use, so they can't drift. `checkout_started` fires via `navigator.sendBeacon`
  (like the session-end dwell flush in `AnalyticsContext`) because it happens immediately before
  `window.location.href` leaves for Stripe — an ordinary fetch can be aborted mid-navigation.
- **`purchased`** — written by the Stripe webhook, which never sees the browser. `code` mirrors
  exactly what checkout sent as `inviteCode` (not the normalized `trialCodeApplied` /
  `referralCodeApplied`), so the row the webhook updates is the same one the browser wrote.

**The webhook needs the browser's `anonId` to close the loop**, so `/api/subscriptions/checkout`
now takes an optional `anonId` in the body and, when `returnTo` is exactly `/premium` or
`/subscribe`, stamps `premiumPage` / `premiumAnonId` / `premiumCode` into the Checkout Session
metadata. A session started from the paywall modal (`returnTo` is whatever page it was opened on)
carries none of this and the webhook's funnel write is skipped — that surface isn't part of this
report. In `webhooks/stripe.ts`, right after `recordMembershipPurchase` in the subscription
branch, a `PremiumPageView.updateOne(..., { upsert: true })` sets `purchasedAt`.

`GET /api/analytics/premium-funnel` (admin only, same reasoning as `/api/analytics/memberships`):
totals by page, the same totals restricted to rows carrying an `eventId` (referral-link traffic),
and a per-`(code, eventId)` breakdown with opens/checkout-started/purchased and event name — CSV
export on the last one.

**No backfill**, same rule as every funnel in this app: rows from before this shipped don't exist.

## The invite-code field moved up the Premium card (2026-08-19)

It was below the benefit list, in the same grey as the rest of the form, so buyers holding a code
scrolled past it and paid full price. It now sits directly under the price — above the benefits —
in a yellow-tinted box (`rgba(245,197,24,0.10)` on a `0.45` border), the same accent every other
membership disclosure on the site uses.

Both surfaces that render `PlanComparison` — `/subscribe` and `PremiumPaywallModal` — pick this up,
which is the point of them sharing the card.

## Free Premium from an invite code at signup (2026-08-19)

`jetzy-me` typed into the invite field on `/signup` or `/jetzyqrsignup` now grants **2 months of
Jetzy Premium**, with **no card collected** — a CEO decision, built on the same trial mechanism as
the referral-code gift on tickets.

`grantSignupTrial` (`src/lib/signup-trial.ts`) creates the subscription with no payment method, so
`trial_settings.end_behavior.missing_payment_method: "cancel"` ends it when the months run out.
A gift that expires, not a subscription that quietly starts billing someone who never entered a
card. That is also why nothing here discloses a recurring charge: there isn't one until they
choose to add a card.

**Where it is granted, and why there:**

| Route | Granted at | Why |
|---|---|---|
| `/signup` | `api/auth/complete-signup` | The link has been followed and a password set — the address is proven |
| `/jetzyqrsignup` | `api/create.ts` | The generated password only ever reaches them by email |

**One per address, ever.** Checked against `membership_purchases` for that email AND against
Stripe's own history for the customer (`hasEverHadMembership`) — our collection only covers sales
made since it existed. No global cap, by decision; the code can be withdrawn from `TRIAL_CODES`.

**A trial code is not a referral code.** Both forms previously verified every code against
`VerifyReferralCodeApi` and *blocked the signup* when it failed, which would have rejected
`jetzy-me` outright — it credits no referrer and the backend has never heard of it. The forms now
skip that check for trial codes, and the servers skip the `/v1/accounts/create` referral call.

**Keep the pure/server split.** `isSignupTrialCode` and `signupTrialOffer` live in
`invite-trial.ts`; `signup-trial.ts` reaches SendGrid, Stripe and Mongo through dynamic imports,
and webpack follows those into the client bundle — importing it from a page fails the build with
`Can't resolve 'fs'`.

**The offer is stated three times, always as waiting rather than granted:** a green line under the
code field, the `/post-signup` panel (carried as `?trial=N` so a refresh doesn't drop it), and the
verification email (its subject and a gold box). The membership doesn't exist until the link is
followed, so anything else would be untrue for as long as the email sits unopened.

The welcome email that follows uses `sendMembershipStarted({ endsWithoutCard: true })` — "free
until 19 October, then it ends unless you add a card", never "renews until you cancel".

Reported as `source: "signup"` in `membership_purchases`, shown on `/console/analytics/growth` as
**Invite code at signup**, separated from ticket gifts in the "Given free months" card.

## Who signed up with an invite code (2026-08-19)

`GET /api/analytics/signup-trials`, plus a **Signup invite codes** tab on
`/console/analytics/growth`. Admin only — it lists people by email.

It reads `EventUsers.refCode`, the signup side, and joins the membership onto it. Reading
`membership_purchases` alone would have been wrong: that collection records the moment a
membership is *created*, which for a signup code is after the verification link is followed.
Someone who typed the code and never opened their email has no row there at all — and they are
precisely who a campaign report has to surface. The join is by **email**, because a person can
hold an account document in either collection.

Four numbers, all computed across the whole filtered set rather than the visible page:

| | |
|---|---|
| Typed a code | signups carrying a `TRIAL_CODES` code |
| Verified their email | followed the link (or came via QR, which creates a usable account outright) |
| Membership granted | free months actually created |
| Not redeemed | typed it, never finished — the list worth chasing |

Only codes present in `TRIAL_CODES` are matched. The same `refCode` field also holds ordinary
backend referral codes, which credit a referrer and grant nothing.

`emailVerified` is written only by the link flow, so `/jetzyqrsignup` rows are treated as verified
rather than reported as dead leads — that route emails the generated password, so an address the
person doesn't control gets them nothing anyway.

## "Referral code already exists" against an empty table (2026-08-19)

Two distinct causes, one useless message, and the second only showed up on production data.

1. **Codes are unique across events.** `code` carries a plain `unique: true` index, so a live
   `JETZY-ME` on another event blocks creation here — and that code is invisible from this
   event's table, which is why the screen looked empty. The message now names the event holding
   it, or says "on this event" when it really is a local duplicate.
2. **Rows with no `isDeleted` field at all.** The mobile app and the admin portal write to this
   shared collection without it, so `findOne({ code, isDeleted: false })` missed them, the revive
   query (`isDeleted: true`) missed them too, and the insert fell through to a duplicate-key
   error reported as a duplicate code.

The create route now does ONE lookup by code alone and decides from the row: anything not
explicitly `isDeleted: true` is live (rejected, with the owning event named), a deleted row is
revived, nothing found means create.

> Making codes unique per event instead would mean dropping `code_1` and building a compound
> unique index on a collection the mobile app and admin portal share. Not taken — deliberately.

## Referral codes are unique per EVENT (2026-08-19)

`code` carried a plain `unique: true`, so one event holding `JETZY-ME` blocked every other event
from using the string — invisibly, since a host only sees their own event's codes. A code has
never meant anything without the event it discounts (`validateReferralCodeForEvent` has always
resolved the pair), so uniqueness moved to the pair and one campaign string can now run across
many events, each with its own terms, counter and limit.

**`scripts/migrate-referral-code-index.ts` — run once per database.** Reports any duplicate
`(eventId, code)` and refuses rather than half-migrating, creates `{ eventId: 1, code: 1 }` unique,
*then* drops `code_1`. That order is deliberate: the collection is never left without a uniqueness
guarantee. `--dry-run` first. Already run on `test-v2`; **live still needs it**, and until it runs
there creation keeps failing with a duplicate-key error.

**Every lookup by code string alone became a bug the moment duplicates were possible.** Fixed:
`incrementReferralUsage(code, eventId)` in `checkout-fulfillment.ts` and the counter in
`approve.ts` — an unscoped lookup burns another host's `maxUses` and misreports their campaign.
The one-off scripts in `src/scripts/` still match by code alone; scope them before reuse.

> **Unverified:** whether the mobile app or the admin portal resolves a referral code without an
> `eventId`. Both write to this collection. If either does, it will now pick an arbitrary event's
> row — worth confirming with those teams.

The env loader shared by the older `src/scripts/*` files is broken on Windows: it splits on `
`
and its `^([^=]+)=(.*)$` never matches a CRLF line, so every variable reads as unset. New scripts
use `dotenv`.

## A plan switch must not end a trial (2026-08-19)

Stripe's billing portal defaults `subscription_update.trial_update_behavior` to **`end_trial`**.
Harmless while nothing was ever on trial; not harmless now. An invite code grants two free months,
and "Switch to annual" sits on the same plan card — so a member two weeks into a gift who moved to
annual would have the trial ended and be invoiced $200 immediately, having been told in writing
they were free until a named date.

`scripts/create-portal-config.ts --switch` now sets `trial_update_behavior: "continue_trial"`, and
prints it back: unlike `products`, the API echoes this field, so it is verifiable rather than
assumed. Done in both environments — test `bpc_1U5j0e…` and live `bpc_1U5sbo…`, each confirmed by
retrieving the configuration afterwards and reading `trial_update_behavior`.

The default (non-switch) configuration disables `subscription_update` entirely, so the setting
doesn't apply there. But the failure chain is worth stating plainly: if `STRIPE_PORTAL_CONFIG_ID`
or `STRIPE_PORTAL_SWITCH_CONFIG_ID` is missing in an environment, Stripe falls back to the
**account default**, which has plan switching enabled *and* `end_trial`. Two unset variables is all
it takes to bill a trial member.

Raised by selectmember.jetzy.com, who found the same default on their own Premium configuration.
They also confirmed their side treats `trialing` as a member throughout — every lookup filters
`["active","trialing","past_due","unpaid"]`, the pre-checkout dedupe uses that same lookup so a
trial member can't have a second subscription created, and their confirmation copy now reads
"free trial until <date>" rather than implying a charge.

**One divergence their reply surfaced, now closed:** their lookup filtered four states, ours three
— we were missing `unpaid`. That is where Stripe parks a subscription once dunning retries are
exhausted. The member has lost their benefits either way (the `active` flag is written from
`active|trialing` alone), but the subscription still exists, and
`findActiveSubscriptionForProduct` is what stops a second one being created on the same customer.
A lapsed member buying a bundled ticket would have been subscribed twice over. `unpaid` is now in
`ACTIVE_SUBSCRIPTION_STATUSES`.

## Two apps, one Stripe account, four portal configurations (2026-08-19)

selectmemberjetzy ran their own reconcile against the live account and reported the trial issue
closed. It is closed **for their configurations**, not ours:

| id | owner | plan switching | trial on switch |
|---|---|---|---|
| `bpc_1U5sc4…` | ours — `STRIPE_PORTAL_CONFIG_ID` | off | n/a |
| `bpc_1U5sbo…` | ours — `STRIPE_PORTAL_SWITCH_CONFIG_ID` | on (Premium-scoped) | `continue_trial` ✓ |
| `bpc_1U43Bh…` | theirs (`jetzy_role=select`) | off | `end_trial` (never applies) |
| `bpc_1U43Gb…` | theirs (`jetzy_role=premium`) | on | `continue_trial` |
| `bpc_1Lu1FD…` | account default, shared | on | `end_trial` |

Both apps sell Jetzy Premium through one Stripe account, so both maintain portal configurations
against the same product. Theirs are the ones their script reconciles; ours are the ones
`api/subscriptions/portal.ts` opens by id. A fix applied to one pair says nothing about the other,
and their note that "live is now continue_trial" is true only of `bpc_1U43Gb…`.

Their run also used **our** live secret key (`sk_live_…waeX` belongs to events.jetzy.com; theirs
ends `…10nb`). They changed only configurations they own and left the account default untouched,
so nothing of ours was altered — but a full-access live key that can charge and refund has now
been used by another team's tooling, and rotating it is ours to schedule, not theirs.

Their reconcile also confirms the legacy live **$10/month** Premium price (`price_1TzNi9…`) is
still active and is correctly left out of the switch scope, since Stripe offers one price per
interval. It should be archived.


## Preview as a guest (2026-08-24)

**The problem.** A host built an event in a form and never saw the result. Worse, opening
their own event link did not show it either: `HostedEvents` unlocks a dozen blocks behind
`canManage` (Quick Actions, the bookings / waiting-list / approvals tabs, the guest list,
the post-event album controls, Manage Event), and `canSeeLocation` hands the host the real
address even on an event set to disclose it only after booking. So the one person who has
to check the page before mailing it to a few hundred guests was the only person who could
not see what those guests would get. Luma and Partiful both make this the centrepiece of
their create flow; this is the same idea.

- **Use `src/lib/event-preview.ts`** — `PREVIEW_PARAM`, `isPreviewQuery`, `previewPath`,
  `previewUrl`, `exitPreviewPath`. Never re-derive the parameter name inline.
- **The preview renders the REAL page, never a mock-up.** `?preview=1` on the ordinary event
  url; all it does is suppress the viewer's own privileges. A separate preview renderer
  would drift from the live page, which is the exact failure the shared `EventListingCard`
  was extracted to stop.
- **Suppression happens ONCE, at the source.** In `HostedEvents.tsx` the two role flags
  (`hasAdminRole`, `ownsEvent`) are ANDed with `!previewAsGuest` before `isAdmin` / `isOwner`
  / `canManage` are derived, so every downstream block follows automatically. Don't add
  `&& !preview` at individual call sites — the next `canManage` block added will forget it.
- **`canManageForReal` stays unsuppressed** and gates only `PreviewBanner`. For a visitor
  with no privileges the parameter changes nothing, so announcing a "preview" of the page
  they are already seeing normally would be a false claim.
- **Preview does NOT count as a view.** `[slug].tsx` skips both `trackEventInteraction(…,
  "view")` and the legacy `/api/analytics/track` call when the flag is set — a host checking
  their own page must not inflate the number they are checking. It also means `?ref=` is not
  stashed to sessionStorage during a preview. The route-level pageview in `AnalyticsContext`
  is untouched: previews open in a NEW TAB, and an initial load records the `/[slug]`
  pattern rather than this event's path.
- **A pending-approval event can be previewed by its owner.** `[slug].tsx` already exempts
  owner/admin from the "not yet approved" bounce, and an event awaiting review is exactly
  the one still worth checking. The Preview button appears on both branches of the
  post-creation modal for that reason.
- **Manage's Preview opens the LAST SAVED version.** Autosave on a published event writes a
  shadow draft (`event.draftRevision`) and leaves the live record alone, so unsaved edits are
  deliberately not in the preview. The tooltip says so when the form is dirty rather than the
  button quietly showing stale content.
- **Checkout still works inside a preview** — a host can put a real booking through. Left
  functional on purpose: blocking RSVP would make the preview lie about the single most
  important button on the page.

### Listing card preview

- **`src/components/events/ListingCardPreview.tsx`** — "In the events list", in the sidebar
  of BOTH the create and manage forms, under Event Media. Lives inside `<Formik>` and reads
  `useFormikContext`, same pattern as `AutosaveManager`, so the parent doesn't re-render per
  keystroke.
- It renders the real `EventListingCard` with the new **`previewAsGuest`** prop (no Manage
  button, no ticket counts, no PRIVATE badge, not clickable, no `/totals` fetch). Banners
  have no enforced upload aspect ratio and cards letterbox on black with `objectFit:
  contain`, so a portrait poster looks nothing in a listing like it does in the upload box.
- **`startsOn` is computed exactly as `api/events/create.ts` computes it** — time optional
  and defaulting to midnight, an active date poll replacing fixed dates altogether. A preview
  that dated the event differently from the saved record would be worse than no preview.

Files: `src/lib/event-preview.ts`, `src/components/events/PreviewBanner.tsx`,
`src/components/events/ListingCardPreview.tsx`, `src/components/HostedEvents.tsx`,
`src/components/events/EventListingCard.tsx`, `src/pages/[slug].tsx`,
`src/pages/console/events/create.tsx`, `src/pages/console/events/[eventId]/manage.tsx`.

## Hosts can create interests (2026-08-25)

`InterestsSelector` was read-only: a host whose event didn't fit any existing interest had no
way to tag it. It can now create both a main category and a sub-interest inline, via the two
Jetzy backend endpoints the mobile app already uses.

**This taxonomy is SHARED WITH THE MOBILE APP.** Anything created here appears in the app's
interest list for every user. There is no delete or rename from this UI.

- **Use `src/lib/jetzy-interests.ts`** — `interestsApiBase`, `normalizeInterestName`,
  `findDuplicateCategory`, `findDuplicateSub`, `fetchInterestCategories`, `createInterest`.
  Never call the backend or re-derive the base inline.
- **`api/interests/index.ts` no longer hardcodes `prod-api.jetzy.com`.** It resolved the read
  to prod while `NEXT_PUBLIC_EXTERNAL_API_BASE_URL` (which issues the very `accessToken` the
  call authenticates with, see `api/auth/[...nextauth].ts`) points at test. The two
  environments hold **different taxonomies** — prod leads with `travel`, test with
  `agentic ai` — so writing to one while reading the other would mean a created interest
  never appears: a silent failure that reads as a broken button.
  - Consequence: on staging/local the picker now shows test's taxonomy. Events tagged with
    prod sub-ids are **not** damaged — `InterestsSelector` only adds and removes on click and
    never prunes ids it cannot render, so `values.interests` survives a save untouched.
- **A 2xx from the create endpoints DOES NOT MEAN CREATED.** Both answer `201 "created
  successfully"` unconditionally and put already-existing names in `data.skipped[]`.
  `createInterest` returns `alreadyExisted` for exactly this; treating `res.ok` as an insert
  would report a creation that never happened. Verified live against test.
- **A created sub carries `_id`; the read endpoint returns the same thing as `id`.** So the
  UI **re-reads the taxonomy after a create and matches by normalised NAME** rather than
  threading an id through from the create response.
- **Names are normalised to lowercase** (`normalizeInterestName`) — the stored taxonomy is
  lowercase and the UI capitalises with CSS, so "Mobiles" would sit next to "mobiles" as a
  visually identical second entry.
- **Duplicates are rejected 409 with the existing name in the message**, so the host picks the
  one that is there instead of inventing a near-twin. Sub duplicates are scoped to the parent
  — "apple" under both "mobiles" and "food" is legitimate.
- **Both routes share ONE rate-limit bucket** (`interest-create:<ip>`, 10 per 10 min, via the
  existing `src/lib/rate-limit.ts`). Same taxonomy, same person; a per-route allowance would
  just double the total.
- **Permission: any authenticated host or admin**, by decision. The backend accepts a
  `role: "user"` token (verified), and a host who can't add the interest their event is about
  cannot tag it at all.
- **The create UI lives in the shared `InterestsSelector`**, so `create.tsx` and `manage.tsx`
  both get it with no change to either. It renders inside `<Formik>`: every control is
  `type="button"` and the inline input swallows Enter, or confirming an interest name would
  submit the whole event form.
- After creating a main category the UI expands it and opens the sub input — an event is
  tagged with sub-interests, never a bare category, so a new category alone is unusable.

Files: `src/lib/jetzy-interests.ts`, `src/pages/api/interests/{index,categories,sub-categories}.ts`,
`src/components/events/InterestsSelector.tsx`.

## `/premium`: the page we can email (2026-08-25)

`/subscribe` belongs to the mobile app. It bounces an unauthenticated visitor to `/login` on mount,
auto-logs in from a magic token, and sends every exit path to `jetzy.com/jetzy_event`. Emailing that
link to someone who has never signed in shows them a login form instead of an offer, which is
exactly what the CEO didn't want — so `/premium` is a second door, and `/subscribe` was not touched.

**Public.** `getServerSideProps` returns `{ props: {} }` with no guard and no redirect. The plan card
renders for a signed-out visitor because `/api/subscriptions/plan` takes no session, and
`PlanComparison` is entirely prop-driven.

**The offer line has two sources, and the difference matters.**

| | Source | Why |
|---|---|---|
| Logged out | `resolveTrialCode` + `trialDisclosure` in the browser | Pure, isomorphic, same table the server enforces — so the visitor sees what a code is worth without being asked who they are |
| Logged in | `POST /api/subscriptions/invite-code` | Only the server can apply the first-timer rule |

The logged-out line is a preview of the OFFER, not a promise about the account. That distinction is
the whole design problem: we show "2 months free" before we can possibly know whether this person
has had Premium before.

**Carrying intent through login.** "Go Premium" while signed out pushes
`/login?_cb=/premium?code=…&interval=…&go=1`. `_cb` already survives login, the signup form, and the
email-verification round trip, so a brand-new account still lands back with the code intact. On
return, `go=1` re-checks the code and opens Checkout without a second click.

**A refused code stops everything.** If the account isn't eligible, we do not fall through to a
full-price session: the reason is shown on the field, `go` is stripped from the URL so a refresh
can't retry it, and buying without the code requires pressing a separate button. Being one silent
click from paying $20/month for something you were shown as free is the failure this guards.

**Two mechanical traps.** `returnTo` must stay a bare path, because `checkout.ts` builds
`${baseUrl}${returnTo}?premium_session_id=…` and a query string there produces a second `?`; the
code therefore crosses the Stripe round trip in `sessionStorage`. And everything read from the URL
is attacker-craftable — `code` goes through `normalizeTrialCode`, `interval` is accepted only as
exactly `month` or `year`, and `_cb` is always built by us, never read from a param.

**No new endpoint, no signed token.** A campaign code is not a secret, and a token would add a
signing surface without changing what is enforced: eligibility is decided at `invite-code` and again
at `checkout`, server-side, both times.

`"premium"` is now in `RESERVED_SLUGS` — a real page at a top-level path beats `/[slug].tsx`, so an
event holding that slug would be permanently unreachable with nothing on the host's screen to
explain it. `subscribe`, `manage-membership` and `my-bookings` had the same gap and were added too.

### The invite field is prefilled (2026-08-25)

`/premium` fills the invite field with `DEFAULT_INVITE_CODE` from `invite-trial.ts` when neither the
URL nor the Stripe stash supplies one. The page is the campaign; asking the recipient to retype a
code printed in the same email costs conversions for nothing. One constant to change per campaign,
and `""` turns the prefill off.

Prefilling for *everyone* introduces a case that didn't exist before: a signed-in visitor who has
had Premium before now lands on a code they never typed, which the server correctly refuses. So the
page tracks whether the code is **ours or theirs** (`codeIsOurs`):

- **ours** (prefilled) and refused → clear the field silently; they simply buy at the normal price
- **theirs** (typed, or arriving on `?code=`) and refused → show the server's reason

Same principle as everywhere else in this flow: explain anything the buyer did, never accuse them of
something they didn't.

## Sharing a referral code as free Jetzy Premium (2026-08-26)

**Free Months of Jetzy Premium** on a referral code (set by an admin only, since 2026-10-06 — a
host can still share a code an admin gave months to) can be shared as a link:

```
https://events.jetzy.com/premium?code=JETZY-ME&event=6a83365808b397827ee83341
```

The recipient lands on `/premium` with the code filled in and the months already applied — no
event page, no ticket, no purchase.

**This is a new giveaway path, not a wiring change.** Until now those months only landed on a
ticket that already sells Premium: the host sold something, Jetzy took the ticket revenue, and the
membership rode along. A shared link has none of that, so `resolveReferralTrial`
(`src/lib/referral-trial.ts`) adds two rules on top of the ordinary validation:

1. `freeMembershipMonths > 0` — nothing to share otherwise;
2. **`maxUses` must be set.** A link can be forwarded, screenshotted or posted publicly, and an
   unlimited code behind a public URL is an unlimited supply of free memberships. Re-checked at
   redemption, not only when the host copies the link — so clearing the limit later kills the links
   already in circulation rather than opening the gate.

It is the single resolver behind both the preview and the charge, so what the link promises and
what Stripe does cannot drift apart.

**The event id is mandatory in the link.** Referral codes became unique per event on 2026-08-19, so
the same string can exist elsewhere with a different month count.

**Counting.** `usageCount` is one pool shared with the code's ticket discounts — every membership
claimed leaves one fewer use for everything else, which the share modal says in as many words. The
increment happens in the Stripe webhook, never at checkout (a session can be abandoned), and is
keyed to `recordMembershipPurchase` returning **true only on insert** — it upserts on
`stripeSubscriptionId`, so a redelivered webhook can't burn a second use.

**Client/server split.** `shareableReason` and `premiumShareLink` live in `src/lib/referral-share.ts`
because `referral-trial.ts` pulls in mongoose via `referral-validation.ts`, and webpack follows that
into the client bundle. Same rule as `invite-trial.ts` versus `signup-trial.ts`.

**One deliberate rough edge:** a code whose `maxUses` was cleared *after* being shared still previews
its months (the public validate route doesn't know about the share rule) and is then refused at
checkout with "it has no usage limit set". That is the kill switch working — the buyer is told
before any money moves, and "Continue without the code" is offered.

Standalone redemptions land on the **Jetzy Premium** tab of `/console/analytics/growth` with the
referral code against them, not the referral tab, which reads bookings.

## A second invite code: `1m-off` (2026-08-26)

`TRIAL_CODES` now carries `1m-off` — one free month — alongside `jetzy-me`'s two. Both are valid on
monthly and annual; the disclosure names the real amount and date either way ("1 month free, then
$200/year from 26 Sep"), which is what makes the annual case honest.

**Adding a row to that table opens every door at once**, which is worth knowing before adding a
third. The same code is then accepted at `/subscribe`, the Buy Jetzy Premium modal and `/premium` —
where a card is collected and the membership converts — *and* at `/signup` and `/jetzyqrsignup`,
where `grantSignupTrial` creates it with **no card**, so it ends at the trial rather than
converting. Accepted deliberately for `1m-off`. A code that should work only where a card is taken
would need a `doors` (or `signup: false`) field on `TrialOffer` first; nothing supports that split
today.

Reporting needs no change: the signup-trial report keys off `Object.keys(TRIAL_CODES)`, and
`membership_purchases` records `inviteCode` per sale, so `1m-off` appears on
`/console/analytics/growth` from its first redemption.

## Claiming Premium from a shared link with no account (2026-08-26)

Pressing **Go Premium** on a shared referral link used to throw the visitor at `/login`. For someone
who came from an email about a free membership and has no account, that is where the journey ended:
they were being asked to invent a password to accept a gift.

Now a dialog does it in place — email, 6-digit code, then straight to Stripe. This shipped for
shared links only; a day later it became the door everywhere (see the next section).

**Almost none of this is new machinery.** The 6-digit code (10 minute TTL, 5 attempts, 60s resend
cooldown) is the album gate's, and the sign-in is the magic-token path `verify-login-otp.ts` has
always used: the server mints `generateMagicToken({ email })` after spending the code, and
NextAuth's `authorize` **JIT-creates the `EventUsers` record** when the token names an address it
has never seen. So "create the account if they're new" required no code at all — it is what that
path already does.

| Endpoint | Job |
|---|---|
| `POST /api/premium/send-code` | Validate the share link, rate-limit, issue and email the code |
| `POST /api/premium/verify-code` | Spend the code, return a magic token |

**A shared link is validated before a single email goes out.** `resolveReferralTrial` runs first, so
the referral branch can't be used to send Jetzy-branded mail about an offer that isn't real — a
valid, unexhausted share link is the price of admission. Neither endpoint reveals whether an address
has an account.

**`purpose` on the verification store.** Rows were keyed `(eventId, email)`, so a premium code and an
album code for the same person on the same event overwrote each other — asking for the second
silently killed the first. `purpose` (`"album" | "premium"`, defaulting to `"album"`) is now part of
the key. Album queries match `{ $in: ["album", null] }`, so rows written before this keep working;
no backfill, and no new index required — `{eventId, email}` remains a usable prefix and `autoIndex`
is off.

**The Basic card comes off shared links** via `hideFreePlan` on `PlanComparison`. The recipient was
sent one specific offer; putting "Continue with Free" beside it invites them to decline something
they were given.

After the dialog signs them in, the page runs **the same continuation as the login return** — re-check
the code against the account we finally know about, then Stripe — rather than a second path that
could drift from it. A refusal (they've had Premium before) lands in the existing blocked state.

> Signing in by emailed code bypasses any password that address may have. `/auth/login-otp` already
> worked that way; this is a second door onto the same behaviour, not a new one.

## Email-code sign-in is the door to Premium everywhere (2026-08-27)

The dialog above worked, so the CEO asked for it on every surface that sells Premium: **`/premium`,
`/subscribe`, and the "Jetzy Premium" button's `PremiumPaywallModal`**. A signed-out buyer proves
their email with a 6-digit code and goes straight to Stripe. None of the three redirects to `/login`
any more.

The reasoning behind the original limit — somebody asked to invent a password does not come back —
was never specific to referrals.

**What changed**

| | Before | After |
|---|---|---|
| `/premium`, no shared link | `/login?_cb=…&go=1` | dialog |
| `/subscribe`, signed out | `router.replace("/login?_cb=…")` **on mount** | plan renders; dialog on Get Premium |
| Paywall modal, signed out | `/login?_cb=…&premiumSubscribe=1` | dialog |

Both old resume paths still work, for links already in the wild. Nothing sends anyone down them.

The button reads **"Get Premium"** (renamed from "Go Premium", 2026-08-27). It is one default on
`PlanComparison.premiumCtaLabel`, so every surface picked it up at once — earlier notes in this file
name the old label because that is what it said at the time.

**`event` and `code` are optional on both endpoints now.** Present = a host's shared link, and
`resolveReferralTrial` still gates the email. Absent = the ordinary price: there is no link to
validate, so the only gate is the per-IP rate limit. That is what an "email me a sign-in code" flow
is, and the code alone gets nobody anything except a session on their own address. Send them
together or not at all — `event` without `code` resolves nothing.

**The code row keys on `(null, email, "premium")` when there is no event.** `AlbumVerification.eventId`
became `required: false, default: null`, and `issueAlbumCode`/`consumeAlbumCode` take `string | null`.
Null is *stored*, not omitted, though `{ eventId: null }` matches a missing field too, so it reads
back either way. **No index and no backfill**: `autoIndex` is off, the existing
`{eventId, email, purpose}` index still serves, and every read sorts by `createdAt` desc rather than
assuming an index exists.

**Two follow-on fixes that are not optional:**

- `/subscribe` fetched its plan with `useMembershipPlan("premium", status === "authenticated")`.
  With the redirect gone, that gate would have shown a signed-out visitor a membership card with no
  price on it. `/api/subscriptions/plan` takes no session, so the gate is simply removed.
- The invite-code field on `/subscribe` and in the modal called `/api/subscriptions/invite-code`,
  which **requires a session** — signed out it 401s, and a perfectly good code reads as invalid.
  Both now resolve it in the browser from `TRIAL_CODES` (`resolveTrialCode` + `trialDisclosure`),
  exactly as `/premium` already did. That line is a **preview of the offer**, never a promise about
  an account nobody knows yet: the server re-checks the code once the session exists, and a refusal
  is reported then.

> Same caveat as before: signing in by emailed code bypasses any password that address may have.
> `/auth/login-otp` already worked that way.

## Navbar on the membership pages, and the dialog surviving checkout (2026-08-27)

**Signing out.** `/premium`, `/subscribe` and `/manage-membership` were bare pages with a logo and
no navigation, so there was no way off them and no way to sign out. That bites hardest on
`/manage-membership`, whose most common failure — "this account doesn't have an active membership"
— is usually *the wrong account*: memberships follow the checkout email, not the login. All three
now mount `misc/Navbar`.

Two props came with it:

| Prop | Why |
|---|---|
| `hideMembershipCta` | Drops "Buy Jetzy Premium" on the pages that already sell it. A dialog covering the plan you came to read is a bug, not a CTA. |
| `handlesPremiumReturn` | `/premium` and `/subscribe` confirm `?premium_session_id` themselves. Without this the navbar confirms it a second time — two requests, two toasts, two `router.replace` calls racing. |

`usePremiumSubscriptionReturn` also latches per session id in a **module-scope Set**, because more
than one mounted component can legitimately want to handle the return. First one in wins.

**Checkout from the navbar button used to end nowhere.** "Buy Jetzy Premium" opens
`PremiumPaywallModal`, whose `returnTo` is the current path — so a successful purchase dropped the
buyer back onto the public home page or an event listing, with a toast as the only evidence.

The dialog now reopens on its **member card**. The mechanism is one sessionStorage marker,
`jetzy_premium_modal_purchase`, written immediately before the redirect and consumed on return:

- deliberately specific — `/premium` and `/subscribe` don't write it, so their own handling is
  untouched even though the navbar mounts a dialog on those pages too
- any return **without** `premium_session_id` (an abandoned checkout comes back as
  `?premium_cancelled=1`) *clears* the marker instead of consuming it, so a stale one can't open the
  dialog on somebody else's purchase later. Safe to do unconditionally: the marker is written
  immediately before a full page navigation, so there is no render in between
- `justSubscribed` forces the member card on before the status query has refreshed, and enables the
  return hook — which the latch then de-duplicates against the navbar's

**The verification email dropped its offer line.** It read "Enter this code to confirm your email and
claim **1 month of Jetzy Premium free**" — an offer stated in an email sent *before* anything is
checked against the recipient's account, which checkout can still refuse. It now says only "Enter
this code to confirm your email". `send-code` still resolves the referral offer; that is a gate on
whether to send at all, not a source of copy.

## Four small corrections (2026-08-27)

**Album tiles cropped their photos.** `Tile` in `src/pages/[slug]/album/[albumId].tsx` rendered
`objectFit: "cover"` against hard-coded row heights (220px in a 2-up row, 420px full width), so a
portrait photo lost its top and bottom — the CEO's screenshot was a headless one. Now `contain` on
black, which is what the album's own lightbox has always done and what the event cards do. The
`JetzyLifeMark` needed no change: it is anchored to the tile box, not the image, for exactly this
reason.

**The annual option was listed, not sold.** Under the big monthly price the card said
"or $200/year — 50% Off", leaving the buyer to work out that twelve months at $20 would be $240. It
now reads **"$200/Year — Save Even More"** / **"50% Off + 2 Additional Months Free"**. The months are
derived by a shared `monthsFreeOnAnnual(monthly, annual)` helper — the same arithmetic the trial
panel already did inline, now in one place. Two call sites, deliberately different inputs: the
buying card reads the prices ON SALE, the member card reads the member's OWN rate, so a legacy
$10/month member isn't quoted a saving computed against today's $20. Falls back to the old plain
line whenever the figures aren't there, or when annual is already selected and the alternate is
monthly.

**My Events gained Public / Private chips.** With ~100 events an admin's first question is "which of
these can anyone actually find", and unlisted events were the noise. Privacy only — draft vs
published stays a badge. `privacy !== "private"` rather than `=== "public"`, because events created
before the field existed carry no value and would otherwise vanish from the Public tab. Server-side,
over the full set before pagination, like every other chip; a new key must go into `allowedFilters`
AND the `switch` or it silently falls through to `all`.

**The gap above tickets was the date-poll sidebar.** Reported as preview-only, but it never was. The
sidebar was a flex sibling of the event CARD, and the flex row is as tall as its tallest child — so a
long date list beside a short description left a band of empty space, and everything after the row
(admin panel, tickets, albums, discussion) reserved a right gutter with `lg:pr-[384px]` to stay
aligned. For a host the admin panel filled that space; `?preview=1` drops it, which is why the CEO
saw it there first. A logged-out visitor saw it too.

The fix moves the whole page into a left column and makes the sidebar that column's sibling. Two
things follow: every `lg:pr-[384px]` disappears, and `sticky top-8` finally works — a sticky element
only travels inside its own container, and its container used to end at the bottom of the card. The
non-poll layout is unchanged **by construction**: the new column wrapper is `display: contents`
there, so it contributes no box at all.

## The welcome email is the CEO's copy (2026-08-27)

`sendMembershipStarted` said "Your Jetzy Premium membership is active. Welcome aboard." and then the
terms. It now leads with **Welcome to Jetzy Premium!** and the CEO's paragraphs: the trial is
active, what Premium gets them, the launch price, the lock-in, risk-free, and
"Enjoy the world differently."

Three things it does NOT do:

- **It does not drop the terms box.** That yellow panel is the card-network disclosure and the only
  place the exact date and the exact amount appear together. Marketing copy sits around it.
- **It does not promise "risk-free" to a cardless trial.** A trial granted by a signup invite code
  has no payment method, so Stripe ends it rather than charging — "cancel before it ends and you
  won't be charged" describes a charge that was never coming. That sentence renders only when
  `!endsWithoutCard`.
- **It does not hardcode $20/month.** The rate comes from the subscription, so an annual member
  reads "$200/year", and the whole-dollar formatting matches the plan card.

Full Concierge keeps the plain welcome, on the same `label === DEFAULT_MEMBERSHIP_LABEL` gate as the
cancellation email.

## Two visibility bugs the dialog and navbar shared (2026-08-27)

**"Switch to $200/year" was missing from the reopened dialog.** `useMembershipPlan("premium", isOpen)`
— but `isOpen` belongs to the navbar and is false on a fresh page load, which is exactly the state a
dialog reopening itself after checkout is in. No prices meant no second interval, so `switchTarget`
was undefined and the switch button never rendered, for the member most likely to want it: someone
who had just subscribed monthly. Both queries now gate on
`isVisible = isOpen || justSubscribed || alreadyMember`.

**Members saw Login and Sign Up.** `useSession()` starts at `"loading"` on any page that doesn't pass
a session through `getServerSideProps`, and the navbar's `authenticated ? … : …` treated that as
signed out — so a member opening a shared `/premium` link got Login/Sign Up above a card already
showing their own trial. The navbar now renders **neither** half while loading, and `/premium` and
`/subscribe` resolve the session server-side and hand it to `SessionProvider`, so their first paint
is right rather than merely quick.

## The cancellation email is a win-back (2026-08-27)

Jetzy Premium's cancellation notice was a receipt: "your membership is set to end on X, you keep
access until then." The CEO replaced it with copy that also asks for the member back, reproduced as
written:

> Your Jetzy Premium membership has been canceled.
>
> You'll continue to enjoy Jetzy Premium benefits through the end of your *free trial* on
> **October 26, 2026**.
>
> After *your trial ends*, you'll lose access to Premium benefits and events, as well as our
> limited-time launch pricing of **$20/month — 50% off the regular price**.
>
> If you reactivate, your **$20/month** launch rate will be locked in for one full year from the
> date you sign up, as long as your membership remains active.
>
> **Want to keep your Premium benefits and lock in the 50% launch discount?**
> Reactivate your membership here: *[button]*

**`onTrial` picks the two italicised phrases.** During a trial `current_period_end` *is* the trial
end; describing it as a billing period implies a payment that never happened. Both webhook branches
read `subscription.status === "trialing"`.

**The rate comes off the subscription** (`cancellationRate`), never the product default — an annual
member must not be told they are losing a monthly price. Both `amount` and `interval` or neither:
the pricing sentences are dropped rather than half-written.

**Full Concierge keeps the old plain email.** It is sold on selectmember.jetzy.com's terms, and
quoting Jetzy Premium's launch price at a Concierge member would simply be false. The branch is on
`label === DEFAULT_MEMBERSHIP_LABEL`.

**Reactivate points at `/premium`**, not `/subscribe`: it is public, it does not redirect a
signed-out visitor to `/login`, and it signs people in with an emailed code — all of which matter
for somebody reading a cancellation notice who may not be signed in anywhere. With no
`NEXT_PUBLIC_URL` the whole win-back block is dropped rather than emitting a path an inbox can't
follow.

`LAUNCH_DISCOUNT_LABEL` ("50% off") is the same claim `FORMER_PRICES` makes on the
plan card. Nothing in Stripe backs it and nobody has been billed the "regular" price.

## "It looks like I'm being charged" — the trialing member card (2026-08-26)

Reported by the CEO with a screenshot: buy Premium with a free month, land back on the plan page,
and it shows a big **$20 /Month** with a date. Nothing said a trial was running, so the reasonable
reading was "I have been charged $20, and will be again".

The card had the information all along — `/api/subscriptions/current-plan` returns
`status: "trialing"`, and during a trial Stripe's `current_period_end` *is* the trial end — it just
never looked at it.

**What the member state now does while `status === "trialing"`:**

- headline is **"Free until 21 Sep 2026"**, not the price
- a panel states the terms in full, with the date
- the rate appears only as what happens *after*
- the plan switch stays available. It was briefly hidden here, which was wrong: with
  `trial_update_behavior: "continue_trial"` on the switch configuration, switching keeps the free
  period and changes only what is charged when it ends. Before that setting the same click would
  have ended the trial and billed immediately. The panel now says "switching to annual keeps your
  free trial", because that button raises exactly one question

**Two kinds of trial, and only one converts.** This is the part the request didn't account for:

| | End of trial | Copy |
|---|---|---|
| Card on file (bought at `/subscribe` or `/premium`) | Converts, charged | the CEO's copy below |
| No card (signup invite code) | **Ends**; never charged | "To keep it after that, add a card." |

Telling the second group they will be charged is simply untrue, so `current-plan` now returns
`trialEnd` and `hasPaymentMethod` (with the customer expanded, since Checkout stores the card on the
customer rather than the subscription). The cardless copy is kept deliberately short — no
explanation of why there is no card — and carries **"Add a card to keep it"**, which opens the
billing portal's payment-method page. Announcing that a membership will lapse while offering no way
to prevent it is worse than saying nothing.

### The converting-trial copy (CEO, 2026-08-27)

Reproduced verbatim; only the bracketed values are substituted.

> **Your free trial is active.**
>
> Enjoy Jetzy Premium free until *{trial end}*. Cancel anytime before your trial ends, and you won't
> be charged.
>
> After your free trial, your membership will continue at *US${amount}*/*{interval}*.
>
> Want to save even more? Switch to an annual subscription anytime without losing your free trial and
> get *{n}* months free—just *US${annual}*/year instead of *US${monthly × 12}*.

**Every figure in the last paragraph is derived, never written down.** The annual price comes from
the switch target, the compare-at from `monthly × 12`, and the months free from the difference
between them. A hardcoded "2 months free — $200 instead of $240" is a claim about Stripe's prices
that stops being true the moment either one moves. The paragraph renders only when the switch is
offered *and* every figure is known — a sentence with a gap in it is worse than no sentence.

`usd()` ("US$20") exists for this panel alone; every other price on the card goes through `money()`.

**The cardless copy is unchanged**, deliberately: "you won't be charged" and a continuing rate are
both false when Stripe simply ends the trial.

**Members no longer see the Jetzy Basic card at all.** The comparison exists to help someone decide;
a member has decided, and "$0 — Free, forever" sitting beside their active membership reads as an
offer to downgrade, which that button does not do. `PlanComparison` is shared, so `/subscribe`, the
paywall modal and `/premium` all pick this up. The mobile deep-link return is unaffected — it lives
on a button *inside* the Premium card, not the Basic one.


---

## Per-event analytics, rebuilt for people who don't read dashboards (2026-08-28)

Four tabs became two, three panels that could never show data were removed, and the checkout
funnel finally has something writing to it. Driven by the CEO not being able to read the page
(2026-08-28): *"what is mean by recent interaction, i dont what this for"*, *"what is mean by
named event, our ceo doesnot undertsand this"*, *"album is good"* — so the Albums tab is the
model the rest now follows.

### What was actually broken

Not just presentation. Three panels were structurally incapable of showing anything:

- **"Event Page Views" / the whole checkout funnel.** `trackEventInteraction` is only ever called
  with `"view"` (and `"share"`, 3 times ever). Production holds **9,045** interaction rows across
  exactly two types. `ticket_select` and `booking_start` were accepted by
  `track-event-interaction.ts` and read by `journey/funnel.ts`, `analytics/events.ts` and the CEO
  report — and written by nobody. Every funnel on the platform was a single bar.
- **"Page Dwell & Scroll Depth".** `journey/dwell.ts` scopes to an event with
  `pageMatch.page = { $regex: new RegExp(eventId) }`, but `PageView.page` records `/[slug]` or the
  resolved slug — **never an event id**. The table was empty on every event, always.
- **"Click Heatmap".** Coordinates over an unlabelled 600×400 canvas. Even populated it told a host
  nothing they could act on; the named targets beside it carried the same information legibly.

Plus a units bug: `journey/funnel.ts` counted view/ticket_select/booking_start as **distinct
sessions** and `booking_complete` as **`countDocuments`**. One person buying three times showed as
three completions against one view — a funnel that could exceed 100%.

And the Overview tab was **light-themed inside a dark console** (`bg="white"`, `color="#1C1E21"`),
including the page's own `<h1>`, which is why it read as unreadable rather than merely ugly.

### The writers (this is the part that matters)

`ticket_select` and `booking_start` are now written by `EventTicketsComponent.tsx`; a new
`checkout_submit` by `EventCheckoutModel.tsx`.

- **`ticket_select`** fires on the turning-ON edge only, from *both* `handleTicketSelection` (card
  click) and `handleQuantityChange` at quantity 0→1 (pressing `+` selects without ever going
  through the former, so tracking only one of them would miss everyone who buys that way).
  De-selecting is not a funnel step. A `useRef<Set>` reports each ticket at most once per mount so
  an undecided visitor toggling back and forth can't inflate the raw row count.
- **`booking_start`** fires inside `showCheckoutForm` after every early return has been passed, so
  it means *the modal is opening*, not *the button was pressed*.
- **`checkout_submit`** fires alongside the existing `sendGAEvent("Checkout Form Submitted")` —
  the one point where validation, the terms box, and the membership allowance have all passed and
  the order is going to either the free path or Stripe. The details→questions step returns before
  it, so it is once per order. **Without this stage there is a silent gap**: `booking_start` only
  says the modal opened, and everything between that and a booking row appearing (form filled,
  button pressed, Stripe or a validation rule refusing) was invisible.
- **All three are suppressed under `?preview=1`**, same rule as `[slug].tsx` skipping its view
  tracking: a host checking their own page must not move the numbers they are checking.
- All three are fire-and-forget with a `.catch(() => {})`. Analytics must never stand between a
  buyer and their ticket.

**Old traffic will never have these stages.** An event can legitimately show 4 views, three empty
middle steps, and 1 booking, because bookings are counted from booking records that go back to the
beginning while the middle stages start today. The funnel panel says so in a note, checked by
**stage name** rather than by slicing an index range so adding a stage later can't mis-target it.

### `src/lib/analytics-windows.ts` — shared, so the two reports can't drift

`buildWindows` / `countByWindow` / `distinctCountByWindow` / `sumByWindow` / `WINDOW_KEYS` /
`WINDOW_LABELS`, extracted from `ceo-report-summary.ts` (which now imports them; behaviour
byte-identical). 24h is a **rolling** window; 7/30/60 are **UTC calendar-day aligned**. Two
surfaces quoting "Last 7 days" with different boundaries is the fastest way to make a host
distrust both.

### `GET /api/analytics/event-windows?eventId=` — the CEO's shape, one event

Session-authenticated **admin OR owner** (the platform report is secret-header authenticated
because its caller is another backend; this one's caller is a browser). Returns the four windows
for: Page Views, Unique Visitors, Ticket Selections, Checkout Opened, Checkout Submitted, Bookings
Created, Bookings Confirmed, Tickets Booked, Revenue, Check-ins, Shares, Discussion Posts, Waiting
List Joins, Album Visitors.

**Deliberately not filtered by the page's date picker.** Fixed, comparable windows are the entire
point — the picker drives everything *below* the snapshot and nothing inside it.

Revenue is `booking.total` (ticket money). Membership sales ride on `payment.amount` and are **not**
included; the row is labelled "Ticket revenue — excludes membership sales" rather than left to be
misread.

### The page now

`/console/events/[eventId]/analytics` — **Overview** and **Albums**. Albums is untouched.

Overview, in order: **Performance snapshot** (the four windows, CSV export) → **Headline numbers**
(dark tiles, follow the date picker) → **From visit to booking** (the funnel) → **Most-clicked
buttons** + **Form drop-off** → **Where visitors came from** → **What they viewed it on**.

- **Journey tab merged in, tab dropped.** After removing the heatmap and the dead dwell table it
  held one panel; hiding one panel behind a tab is not organisation.
- **Named Events tab deleted.** The label was jargon and the rows were raw
  (`"<form> / focus"`, `"<form> / submit"`, one per line). The *data* was real, so it survives as
  two plain-language panels: `topTargets` from `journey/heat.ts` drives **Most-clicked buttons**
  (with rage clicks shown as "N frustrated"), and `formStats` pairs the focus/submit rows into one
  line per form with a completion rate. A host cannot read an abandonment rate off two rows several
  lines apart.
- **"Recent Interactions" deleted.** A paginated table of `VIEW / <blank timestamp> / <blank user
  id> / daa50bac…`. Session ids are not information for the person reading this page.
- **Both trend charts deleted.** They rendered an inverted y-axis (0 at top, 5 at bottom) and a
  flat line for a 9-view event.
- **`hideWhenEmpty`** on snapshot rows: check-ins, shares, waiting list, discussion posts and album
  visitors are hidden when zero in *every* window. An event with no albums and no door would
  otherwise show rows of zeroes that read as failure rather than as "never used here". The **CSV
  exports every row regardless** — a zero is information in a spreadsheet comparing two events.
- Snapshot rows are declared once in `SNAPSHOT_ROWS`, shared by the table and the CSV, so the two
  cannot disagree.

### `journey/funnel.ts` changes

Every stage is now a **distinct-people count**: the interaction stages by `sessionId`, the booking
stage by lower-cased `customerEmail` (`Bookings.customerEmail` has no `lowercase: true` — the same
trap `booking-identity.ts` documents). Also gained `dateFrom`/`dateTo` (it described all time while
every tile beside it was filtered) and `isDeleted: false`. Stage labels are plain English:
"Opened the event page / Picked a ticket / Opened checkout / Submitted checkout / Booked".

### Verified against production

`/api/analytics/events` numbers reproduced for `6a8f1f10c5ebf9d6e5a4f7f2` ("Final Album", staging):
9 page views, 4 unique visitors, 1 booking, 1 ticket, $0 — matching the page exactly. The three new
funnel stages read 0 there, correctly: nothing had been written yet when the check ran.

### Untouched on purpose

`api/analytics/events.ts` still returns `trends` and `recentInteractions`. **`manage.tsx:983` reads
`analytics?.trends?.views`** for its own sparkline, so removing the aggregation would have broken a
page that isn't part of this work. `ClickHeatmap.tsx` is still used by
`/console/analytics/journey` (the platform-wide page) and was not deleted.

## Free membership months with no code typed (2026-09-03)

Free months of Jetzy Premium or Full Concierge could only be obtained by TYPING something: a
host's referral code at event checkout, or an invite code from `TRIAL_CODES` at `/premium` /
`/subscribe`. The CEO wanted them given by default in both places. Two independent changes,
landing on the same `trialMonths` plumbing that already existed end to end — the only thing that
widened is where the number comes from.

### Part A — the host puts free months on a ticket

`eventTicketsSchema.membershipFreeMonths`, `{ type: Number, required: false }`, **no default**.
`undefined` means none, which is what every ticket saved before today means, so nothing about a
live ticket changed and there is no migration. Range 0-12: the same ceiling as
`ReferralCodes.freeMembershipMonths`, because the two are alternative sources of one gift and a
host who can give twelve through a code should not be able to give more — or fewer — by typing it
on the ticket. **Preserve-on-omit in `lib/event-tickets.ts`**, exactly like `membershipInterval`:
an autosave built from a stale form must not quietly withdraw a gift a live ticket advertises.

Three new exports in `lib/premium-bundle.ts` — `ticketMembershipFreeMonths`,
`selectionMembershipFreeMonths`, `resolveFreeMonthsForKey`. Never read the field directly.

**Best offer wins; they never stack.** `max(ticketMonths, referralMonths)`. A referral code
carrying zero months cannot take the host's gift away, and a host running a campaign on a ticket
that already gives a month does not end up giving three. `resolveFreeMonthsForKey` is the ONE
place that rule lives, and `api/checkout` and `EventCheckoutModel` both call it — so the sentence
the buyer reads and the trial their subscription is created with are the same number by
construction, not by two implementations happening to agree.

**The ticket's months apply to every membership it sells; a referral code's stay Premium-only.**
The host ticked those boxes on that ticket knowing what it sold. A code is not that decision.
Full Concierge is SelectMember's product on their terms, and a host giving away free months of it
bills nothing to them and nothing to us — flagged, and accepted.

The months are read from the **stored** ticket in `api/checkout`, never from the request body,
for the same reason the interval is: otherwise a crafted POST awards itself a free year.

Host control lives in `TicketMembershipToggles` and has to be wired at all four surfaces that
already carry `membershipInterval` — `console/events/create.tsx`, `TicketEditorModal`,
manage.tsx's **two** hydration seeds, and HostedEvents' conditional-spread save. Missing one does
not fail; it silently resets the field on the next save through that screen.

### A free ticket that also gives free months is a `mode: "setup"` session

This is the fourth Checkout Session shape in the codebase and the only genuinely new mechanic.

Nothing is charged — but a card still has to be collected. `startMembershipSubscription` sets
`trial_settings.end_behavior.missing_payment_method: "cancel"` whenever it has no payment method,
so a subscription created with no card is **cancelled by Stripe** when the free months run out
rather than renewing. The host gave away the first period, not the membership. "After the month
it will be charged" is only true if a card exists by then.

A `$0` payment-mode session cannot do it: Stripe creates no PaymentIntent behind one and marks it
`no_payment_required`, which `checkout-fulfillment.ts` discards as `"not-payable"` — a completed
checkout with no booking, no email and no log. Setup mode is the shape that collects a card
without taking money. It accepts no `line_items`, so the $0 ticket cannot be shown on the Stripe
page at all; `custom_text.submit` is what tells the buyer why they are entering card details.

`api/checkout`'s `freeOrder` short-circuit therefore splits in two:

- nothing chargeable **and** at least one trialled membership line → setup session;
- nothing chargeable and no membership lines at all (the buyer already holds everything) →
  `freeOrder: true`, unchanged.

**`api/checkout/free-events.ts` no longer creates any membership.** `stillOwed` is now simply
`bundlePlan.toCharge`: anything still to be created — free months or not — is bounced back with
`needsCheckout` so a card is collected. The old cardless-gift path (`trialLines`,
`grantedRecurring`, the `payment.memberships` write) is **deleted rather than left dead**. Its
referral increment is gated on `discountsDidWork` alone, since no gift is handed out here to
count. This does change existing behaviour for a referral gift on a $0 ticket — those buyers now
enter a card — and that is the point: previously their membership quietly expired.

`checkout-fulfillment.ts` gained three things: `setup_intent` in the expand list, a
`savedPaymentMethodId` that falls back from the PaymentIntent to the SetupIntent, and
`booking.payment.paymentMethodId` (new schema field) written on setup sessions only. `approve.ts`
reads it — a $0 approval order has no PaymentIntent to take a card off, and without it an
approved booking would create exactly the cardless subscription this path exists to avoid.

One bug caught while writing it: the booking status line was
`isPaidNow || isSettledWithoutCharge ? CONFIRMED : PENDING`. A setup session satisfies
`isSettledWithoutCharge`, so an approval-gated free ticket would have confirmed itself and walked
the guest straight past the host's door. It is now `&& !requiresApproval`.

`EventCheckoutModel` routes on `dueToday === 0 && chargedKeys.length === 0` — the honest question
is "does anything still have to be set up", not "is there money". The two one-hop fallbacks
(`needsCheckout` / `freeOrder`) are untouched and still cover a stale `heldByEmail`.

### Part B — a standing free month on `/subscribe` and the paywall modal

`DEFAULT_TRIAL_MONTHS = 1` and `DEFAULT_TRIAL_OFFER` / `defaultTrialOffer(interval)` in
`lib/invite-trial.ts`. Both intervals — the card names the real amount and date either way, so
"1 month free, then $200/year from 3 Oct" is as honest on annual as on monthly, and an offer that
vanished when the buyer switched plans would read as the page breaking.

**Deliberately not a `TRIAL_CODES` row.** Those are campaign codes: redeemed by name, reported on
by name, and refused LOUDLY, because somebody typed them and is waiting to hear whether they
worked. This one is nobody's code — it is the ordinary terms of starting a membership — so it is
applied silently and its refusal is silent too. The first-timer rule (`hasEverHadMembership`) is
the same as for a code; a returning ex-member simply sees the ordinary price with no message,
because a red error against a field they never touched reads as a broken page rather than as an
offer that did not apply.

**`/premium` no longer prefills a code** (2026-09-04). It held `jetzy-me` — two months — for as
long as it was the only door with an offer behind it; now that every first-time member gets a free
month with no code typed, it runs on the same standing offer as `/subscribe` and the paywall
modal, so all three promise the same thing. `jetzy-me` is NOT retired: it stays in `TRIAL_CODES`
and still grants its two months to anyone who types it or arrives on `?code=jetzy-me`, which is
what keeps the links already sitting in inboxes working. Setting `DEFAULT_INVITE_CODE` again is
how a campaign goes back on the page. A typed code that is worth more still wins; the two never
stack.

The plan card's CTA follows from this rather than being written down: it reads
`Start {N}-month free trial` with N taken from the offer actually resolved — 1 by default, 2 for
someone arriving on the `jetzy-me` link, whatever a host's referral link carries — and falls back
to `premiumCtaLabel` ("Get Premium") for a returning member who gets no trial at all. One card
serves four offers, so a hardcoded "1-month" would be wrong on three of them, in the direction
that promises what the buyer does not get.

Server: `api/subscriptions/checkout.ts` gained a third arm on the existing if/else chain.
`trialCodeApplied` stays unset — there is no code to report — and `metadata.defaultTrialMonths`
records it instead, so `/console/analytics/growth` can tell "started with a free month because
that is what we offer" from "redeemed a campaign code". `api/subscriptions/invite-code.ts` now
answers an **empty** code with the standing offer through the same
`{valid, months, label, code: "", chargesFrom}` shape, adding `quiet: true` on refusal so the
callers know not to paint it red.

Client: the identical empty-code early return in `premium.tsx`, `subscribe.tsx` and
`PremiumPaywallModal.tsx` is replaced by the offer — resolved locally while signed out (a
PREVIEW; the server re-checks the first-timer rule at checkout) and from `invite-code` while
signed in. Only a TYPED code may fail loudly. `PlanComparison` needed no change at all: its
`trial` prop already drives the `$0` headline, the struck-through real rate, the badge and the
"Then $20/Month from &lt;date&gt;" line.

**`membership-subscriptions.ts` `source` now falls back to `"ticket"`**, not to "gift whenever
there are trial months". Free months are an ordinary part of a ticket sale now — a host can put
them on the ticket so every buyer gets them — and reporting all of those as giveaways would have
said the whole product was being handed out. The campaign behind any trial stays attributable
through `referralCode` / `inviteCode` on the same row.

### Part C — Concierge: 14 days free for first-time members, and free DAYS (2026-12-18)

The CEO moved Jetzy Select Concierge to a 14-day free trial on selectmember.jetzy.com. Here
Concierge is sold only on tickets, so a ticket selling Concierge now gives **14 days free to a
buyer who has never had Concierge**, when the host set no free period. Hosts can also pick
"14 days" on a ticket. Premium, referral codes (still Premium-only), upgraders (monthly → yearly:
they pay) and existing members are unchanged.

**A free period is months OR days.** `src/lib/free-period.ts` (pure): `FreePeriod {months?, days?}`,
`normalizeFreePeriod` (months win if both), `hasFreePeriod`, `freePeriodEndsAt` (calendar months
with the end-of-month clamp = `dayjs().add(n, "month")`; days = +N), `freePeriodLabel` ("14 days" /
"1 month"), `largerFreePeriod` (by end date), `freePeriodFromRow` / `freePeriodRowFields` (read /
write `trialMonths` | `trialDays` on lines and rows). Constants `CONCIERGE_DEFAULT_FREE_DAYS = 14`,
`TICKET_FREE_DAY_OPTIONS = [14]`, `MAX_FREE_DAYS = 90`.

**The rule** is `resolveFreePeriodForKey(key, ticketPeriod, referralMonths, { conciergeFirstTime })`
in `lib/premium-bundle.ts` (`resolveFreeMonthsForKey` stays for the referral text only). Larger
offer wins, never stacks. `ticketMembershipFreePeriod(ticket)` reads the ticket.

**First time** is decided on the server from the checkout email: `hasEverHadMembershipByEmail`
(`lib/premium.ts`) searches every Stripe customer with that email (the account is shared with
SelectMember) for any past Concierge subscription. Stripe down = first time (fails open).
`api/checkout` computes it only when Concierge is still owed and is not an upgrade;
`/api/premium/check-email` returns it as `conciergeFirstTime` so the checkout modal says exactly
what checkout charges. The ticket card, before the email is known, says "14 days free for new
members".

**Ticket field `membershipFreeDays`** (no default, 0–90, preserve-on-omit in `event-tickets.ts`;
a positive value for one unit writes the other as 0). Zod in create / update / tickets routes,
copied by clone, stripped from bids. Host control: `TicketMembershipToggles` "Free period" select
(None / 14 days / 1–12 months), wired through `TicketEditorModal`, manage's two seeds and
`HostedEvents`.

**Plumbing:** every `trialMonths` became "months or days": checkout lines + session metadata,
`checkout-fulfillment` (rows, purchase records, welcome email), `approve.ts`, booking rows
(`payment.memberships[].trialDays`), `membership_purchases.trialDays`, `startMembershipSubscription`
(`trial_end` = now + days), `send-grid` wording, `booking-membership-display`, `ticket-pricing`
`dueToday`, the membership report ("Free Days" CSV column; growth page "(N days)"). An approval
hold covers the ticket only; the Stripe page says "Full Concierge Membership starts free for
14 days".

Tested 2026-12-18 (Stripe test mode): new email → hold $10 ticket only, approve → subscription
trialing exactly 14 days at $595/yr with card, booking + purchase `trialDays: 14`; returning email
→ $605 held, no trial. Mobile contract: `TICKET_SCHEMA.md` Rev 13 §6a.1, `BOOKING_FLOW.md` Rev 4.

---

## The plan card commits to one price, and a typo can't take the offer away (2026-09-12)

Seven reported faults on `PlanComparison`, fixed in the component and in all three of its doors
(`premium.tsx`, `subscribe.tsx`, `PremiumPaywallModal.tsx`) — each owns its own copy of the
invite-code effect and its own checkout mutation, so any of these landing in only one of them
means the doors disagree about what the same buyer is offered.

**The card no longer paints `$20` and then `$0`.** New `trialPending` prop, ORed into the existing
`planLoading` spinner guard on the price block. The price query resolved while `trial` was still
`null`, so `trialApplied` was false for at least one painted frame — and for a signed-in buyer for
the 600ms debounce plus a round trip. Callers latch `trialResolved` after the FIRST resolution only:
re-gating per keystroke would hide the price behind a spinner while somebody types, which
`inviteChecking` already reports under the field. The debounce is now `code ? 600 : 0` — the empty
field is the common case and there is nothing to wait for.

**A refused code costs the buyer the code, never the offer, and never the button.** `standingTrial`
(a ref, per caller) holds what this buyer gets with NO code; every effect run falls back to it
instead of to `null`, and so does every refusal. Signed out it is `defaultTrialOffer`; signed in it
is whatever `invite-code` last returned for an empty field, re-asked once on a refusal. Before
this, one mistyped character read as the price going up, and the purchase then stalled: the CTA
lost its trial wording and checkout refused the dead code, so verifying an email appeared to do
nothing.

**`usableCode` is the refused STRING, not a valid/invalid flag.** `inviteCode.trim() !== refusedCode`.
A flag still reads false for the first render after the buyer fixes the code, and silently dropping
a GOOD code is the more expensive mistake — they lose months they were promised. `usableCode` is
what reaches Stripe and what `applicationRequiredForPurchase` is asked about; counting a typo as
"has an invite code" would walk it past the questionnaire.

**The green line under the invite field is gone until a code is typed.** It is `inviteAccepted`,
and it confirms a CODE; with none entered there is nothing to confirm. The `$0` headline, the badge
and the "Then …" line all read `trial`, so the standing free month is untouched — this is a
disclosure that moved, not an offer that was withdrawn.

**"Then $20/Month from &lt;date&gt;." is now the yellow disclosure panel** every other membership
term on this site uses, not `text-gray-300`. Same sentence — it is the card-network disclosure.

**The annual pitch is a button.** New `onChoosePremiumAtInterval?: (interval)`; omit it and the
block stays plain text. It calls `onIntervalChange` AND the new handler, because the toggle has to
agree with what Stripe is about to charge. **The interval is passed, never read from
`selectedInterval`** — that is caller state and has not updated when the request is built, so every
caller's checkout takes an `intervalOverride`, and a `pendingInterval` ref carries it across the
email-verification detour.

**Jetzy Basic goes to `/signup` for a signed-out visitor** (`ROUTES.create`), on all three doors.
It is an account, not a state of not having one. Signed in each door keeps what it did: home, the
app deep link, close.

**An abandoned checkout reopens the dialog on the PLAN card.** `PremiumPaywallModal` used to throw
`PURCHASE_MARKER` away on anything that wasn't `premium_session_id`, which is exactly the
`?premium_cancelled=1` return — so somebody who stepped into Stripe and changed their mind landed
back with no card in sight. It now consumes the marker, restores `{code, interval}` from the new
`PURCHASE_CONTEXT` key, and `router.replace`s the param away so a refresh doesn't reopen it.
`showMemberCard` deliberately does NOT include it (nothing was bought) and
`usePremiumSubscriptionReturn` is untouched (a cancel is not a purchase and must not confirm a
session or fire a toast). The no-param branch still clears the marker — that is the guard against a
stale one opening the dialog on an unrelated later arrival.

## Profile completion, synced with the mobile app (2026-09-15)

**Why.** `/signup` collected date of birth and location into local `EventUsers` only — the Jetzy backend, and so the mobile app, never saw them. Mobile asks for photo, name, DOB and gender through `/v1/accounts` when missing. The portal now asks for the same fields (plus location) from every signed-in user and writes them where mobile reads them.

| | Endpoint | Notes |
|---|---|---|
| Read | `GET /v1/accounts` | `dob` ISO; `location` `{country,city,region}` and/or `{longitude,latitude}`; `image` defaults to `/default-avatars/…` |
| Save | `PUT /v1/accounts` | partial: `firstName` (full name), `lastName:""`, `dob` `MM/dd/yyyy`, `gender` (`Male`/`Female`/`Non-binary`), `image`, `location {country,city}` — exactly the keys mobile sends |
| Coordinates | `POST /v1/onboarding/sync_location` | `{location:{type:"Point",coordinates:[lng,lat]}}`, same as mobile. Verified on test: the backend MERGES both into `location {country, city, longitude, latitude}`, so order doesn't matter |
| Photo | `POST /uploader/multiple` via `uploadFile(file,{folder:"photos"})` | then url on the PUT |

**Placeholder names (2026-12-04).** The email-code sign-up asks no name, so the backend stores the email's local part as `firstName` (NextAuth stubs "User", QR rows "Traveler"). `isPlaceholderName` / `realFullName` in `jetzy-profile.ts` treat a lone first name equal to the email's local part (case-insensitive), "User" or "Traveler" as NO name, so the profile form asks for it. **Whatever the person SAVES is their name** (decided 2026-12-04) — even one matching the placeholder ("Sarah" for sarah@gmail.com); nothing is refused but an empty field. To stop the gate reopening, `PUT /api/profile` records the choice in the raw collection `profile-name-confirmations` (`{ email lower-cased, name, confirmedAt }`, one row per email, no model/index) via `recordNameConfirmation`; `confirmedNameFor` is read by `fetchBackendProfile` (only when the stored name looks like a placeholder) and passed to `localProfileFromDoc`, and `realFullName(..., confirmedName)` then counts the stored name as real. The name is still saved whole into `firstName` with `lastName: ""`, as the mobile app does — never split.
**Profile pop-up errors sit UNDER THE FIELD** (2026-12-04) — `ProfileCompletionModal` keeps `fieldErrors` per field (photo / name / date of birth / gender / country / city): red outline + message, ALL of a step's problems at once, the first scrolled into view and focused, each cleared the moment that field is fixed. Save / network failures (`formError`) show in the pinned footer above the button. It used to be one line at the bottom of the scrolling body, out of sight on a phone.

**Files.**
- `src/lib/jetzy-profile.ts` — pure rules: `profileMissingFields`, `isDefaultAvatar`, `hasLocation`, `toBackendDob`, `dobParts`, `placeToProfileLocation`, `isUngatedPath`.
- `src/lib/jetzy-profile-server.ts` — backend calls + `EventUsers` mirror + `flushPendingProfile`.
- `src/pages/api/profile/index.ts` — `GET` → `{complete, missing, profile, source}`; `PUT` validated with zod.
- `src/components/profile/ProfileCompletionModal.tsx` — two steps (photo/name/DOB → gender/location), non-dismissible, logout link.
  - Location is **Country + City**, like the app's "Update Location" sheet (2026-09-22): a country `<select>` (`src/lib/countries.ts` — ISO codes named by `Intl.DisplayNames`, English to match the backend) then a Google Places `(cities)` search restricted to that country via `componentRestrictions`. Places is kept because the picked city carries the coordinates `sync_location` needs. Changing country clears the city. A stored country name we can't match leaves the picker unset but the saved location stands; coordinates-only (mobile synced, no names) still passes untouched.
- `src/components/profile/ProfileGate.tsx` — mounted in `_app.tsx`; react-query keyed by user id.
- `src/pages/auth/verify-signup.tsx` — after password + sign-in, shows the modal before following `_cb`.
- `EventUsers` gained `gender`, `locationCity`, `locationRegion`, `locationCountry`, `profileSyncPending` (no default).

**No token.** Save goes to `EventUsers` with `profileSyncPending: true`; NextAuth `authorize` (credentials + firebase) pushes it on the next login with a token. `Users` docs are never written (it is the backend's collection).

**Fails open** on any read failure. **Ungated paths:** `/login`, `/signup`, `/auth/*`, `/post-signup`, `/terms`, `/privacy`, `/manage-membership`, `/jetzyqrsignup`.

### City pick always sticks + pinned buttons (2026-11-18)
- **A tapped city used to get lost.** On a phone the tap also drops the keyboard: the input blurs, the viewport resizes, and the `click` arrived after the 150ms blur-close, so the list was gone. `ProfileCityInput` now sets `pointerInListRef` on the list's `pointerdown` and the blur won't close while it is set (`mousedown` preventDefault keeps desktop focus; a document `pointerdown` outside closes the list). The list scrolls into view on OPEN only — it used to re-scroll on every predictions batch, moving under the finger.
- **Optimistic city.** A tap sets `{ city: prediction.main }` at once, then upgrades it with Google's details (coordinates, region) — `pickIdRef` drops a late answer after the person typed or picked again. A failed lookup KEEPS the name-only city (it used to clear it, so a real pick read as "Please pick your city"). Complete is disabled and reads "Getting your city…" while the lookup runs (`onResolvingChange`), so it can't save without the coordinates.
- "Pick your city" shows under the City field and focuses it.
- **Layout:** fixed header (title + steps) / scrolling body / PINNED footer — Next, or Back + Complete (48px, "Saving…"), plus "Signed in as <email> · Log out" (logout-safety rule unchanged). Footer hidden while the photo cropper is open.

### Premium: profile asked AFTER payment (2026-09-22)
- **CEO:** on the standalone Premium purchase the profile is asked right after a confirmed payment, not before. `/premium` and `/subscribe` are now in `isUngatedPath`; `usePostPurchaseProfile()` (`src/components/profile/PostPurchaseProfile.tsx`) runs on the confirmed `?premium_session_id` return on `/premium`, `/subscribe` (then `goToApp`, so the app return waits for the form) and in `PremiumPaywallModal` (the navbar "Buy Jetzy Premium" door). Opens only when something is missing; fails open like the gate.
- **`useHoldProfileGate(active)`** (`ProfileGate.tsx`) stands the page gate down while the Premium pop-up or its post-purchase form is on screen — the pop-up opens on gated pages, and without the hold the gate would block a buyer who signed in mid-purchase and stack a second form after payment.
- **Premium email-code sign-in now gets a real backend token for existing accounts.** `send-code` checks `users` (`hasJetzyAccount`); if found it sends the BACKEND's login code (`src/lib/backend-login-code.ts`, same endpoints as `/auth/login-otp`) and answers `via: "jetzy"`; `verify-code` with `via: "jetzy"` verifies with the backend and puts the accessToken in the magic token. New addresses, or a backend send failure (not 429), keep our own code (`via: "portal"`). Before this an existing account signed in with no token, so its profile could be neither read nor saved. Also used by `/manage-membership` (same dialog).
- **Application (approval) return, 2026-09-22.** The card-setup trip returns with `?application_session_id`, which the Premium POP-UP never handled — from the navbar button the buyer came back to a bare page, got the page's own profile gate, and never saw "under review". `PremiumPaywallModal` now sets `APPLICATION_MARKER` before either card-setup redirect it causes (`resumeCardSetup`, and `PremiumApplicationQuestions` via new `onBeforeRedirect`), and on return the first mounted dialog to consume it confirms (`/api/premium/applications/confirm`, idempotent), reopens with `justApplied` on `PremiumApplicationReview`, and runs `usePostPurchaseProfile().prompt(undefined, { intro: APPLICATION_INTRO })` over it. `/premium` and `/subscribe` prompt the same after their existing application confirm (`/subscribe` does NOT return to the app — nothing is active yet). No-approval purchases already end on the member card / app return after the form.

## One email-code sign-in: the backend login code (2026-09-22)
- **Backend 9e10f0fc (test.jetzy.com):** `POST /v1/accounts/login-code/send` emails ANY address (optional `purpose`: `login|album|premium` changes subject/heading only; identical response whether or not the account exists). `POST /v1/accounts/login-code/verify` CREATES the account on a correct code when none exists (`AuthLib.createUser()` — referral credit, settings, trial, JetPoints; no password), takes optional `firstName`/`lastName`/`refCode`/`source`, returns `{ accessToken, isNewUser, user }`. Tokens never expire. **Prod (`prod-api`) must get it BEFORE the web prod deploy** — the old prod `send` silently skips unknown emails.
- **`src/lib/backend-login-code.ts`** is the only client of those endpoints: `sendBackendLoginCode(email, purpose)` (→ `ok | rateLimited | unavailable | refused`), `verifyBackendLoginCode(email, code, { firstName, lastName, refCode, source })`, `verifyFailureMessage`. `hasJetzyAccount` was removed.
- **All three doors use it for every address:** Premium (`api/premium/send-code` + `verify-code`, `source: web_premium`), the album gate (`albums/send-code` with body `for: "access"` + `guest-access` with `via: "jetzy"`, `source: web_album`), and `/auth/login-otp` (`purpose: login`, `source: web_login`). Each answers `via: "jetzy"`; the client hands it back on verify.
- **Our own code store is the OUTAGE fallback only** — used when `send` is `unavailable` (network/5xx), never on a 429. The album photo-request email change (`RequestUnwatermarkedDialog`) keeps our code on purpose — it proves an address, it is not a login.
- **Album sign-in now gives EVERY verified visitor a real session** (new or existing), with the accessToken in the magic token — tagging and other Jetzy-API features no longer bounce to `/login`, and the profile gate works. `createOrUpdateUser` is no longer called on the backend path, so no new password-less stubs. On the fallback path the old rule holds (session only for a brand-new account).
- **NextAuth** skips the password `authorize` + JIT `/accounts/create` whenever the magic token carries an accessToken. The fixed `123456` fallback still exists for the OTHER magic links (thank-you, discussion emails), which carry no token — retiring it is a follow-up. **The album-published email no longer carries a magic link at all** (2026-11-20): plain album link + `?email=` prefill for the gate; signed in as that email → straight in, signed in as a different email → the gate still asks for the link's email + code (plain dialog, no message naming the two addresses) and switches the session. **SendGrid click tracking stays ON by decision** — email links read `url4649.jetzy.com/ls/click…` and redirect to events.jetzy.com; the team uses SendGrid's click counts. **Album promo cards on mobile show each event once**, spread evenly (`promoEventBySlot` in `[slug]/album/[albumId].tsx`); they used to cycle (see `ALBUM_API.md` §5.1). Links already sent still work — magic tokens have no expiry; revoking them needs an expiry check in `verifyMagicToken` (refuse tokens without `exp`) or a `NEXTAUTH_SECRET` rotation.
- **Backend follow-ups (2026-09-22):** 9e10f0fc pushed to prod-v2 (176a79c7) — confirm the App Runner deploy is live before the web prod deploy. `Users.signupSource` (`web_login|web_album|web_premium`, written only when login-code CREATES the account) is on staging (d30179e4), prod pending our check. `AuthLib.createUser()` sends an in-app welcome only, NO email — so the album welcome email is NOT a duplicate; keep it. Existing album stub accounts are not backfilled (not needed).
- **`settings.profile.isCompleted` / `hasPicture` are dead flags** — set false once when Settings is created and never written by anything (not PUT /accounts, not sync_location), for every account. The backend's real calculator (`ProfileCompletionService`: name/image/interests/location/gender) only feeds a one-time notification and a reminder cron, and is not in GET /accounts. **Never read those two flags.** The web computes completeness itself (`profileMissingFields`). The mobile app decides its "complete your profile" screen from the USER FIELDS (image, firstName, dob, gender), not these flags (mobile team, 2026-09-22) — so a profile completed on web satisfies the app, and no backend fix is needed.
- **Post-payment polish (2026-09-23).** `usePostPurchaseProfile` exposes a **"Finishing up…" overlay** while the profile check is in flight, and every door starts that check BESIDE the confirm request rather than after it — the member / "under review" card used to show for about a second before the form covered it. The profile form's **city suggestions are our own list, drawn inside the dialog** (`usePlacesAutocompleteService`, deep-imported; predictions + `getDetails` under one session token) — Google's `.pac-container` is attached to `<body>` and landed off-screen or over the dialog edge in a centred modal. Coordinates still come from `placeToProfileLocation(details)`. `EventLocationField` and the event forms keep `usePlacesWidget` — unchanged.

## Email + phone + code sign-in: signup, QR, and an option on /login (2026-12-02, CEO)
- **The form:** email + **optional phone (CEO, 2026-12-04: blank = no phone sent to the backend; a typed number must still be valid, client AND `verify-login-otp`)** + **"I agree to the Terms & Conditions" (required, 2026-12-03)** → "Send code" → 6-digit code → "Verify & continue" (Resend after 30s, Change email), Google/Apple underneath (no phone, no checkbox there — same as the old /signup). Same flow as the hotel site; new and existing people alike.
- **Terms consent is enforced and recorded server-side.** `verify-login-otp` requires `acceptedTerms: true` (400 `TERMS_ERROR` otherwise) and `recordTermsConsent` writes `acceptedTerms` / `acceptedTermsAt` — the LATEST acceptance, same as `createOrUpdateUser` at checkout — on the backend `users` doc (by id, else by email) and any `EventUsers` row; Best-effort: a failed write never blocks sign-in. **Except `/jetzyqrsignup`, which shows NO box** (decided 2026-12-03): `EmailCodeSignIn requireTerms={false}` sends no `acceptedTerms`, and the route accepts a missing one ONLY when `qr` is in the body — nothing is recorded then (QR row gets no `acceptedTerms`).
- **`/login` OPENS on the code form; the old password form is one link away** (decided 2026-12-02). "Sign in with your password" (or **`?mode=password`**) shows the old page unchanged — email + password, Forgot password, Google/Apple — whose "Sign in with a code" and "Create Account" switch back (`codeMode`, seeded from the query at SSR so nothing flashes). Heading: "Sign in or create an account" / "Sign in to your account". `/signup` and `/auth/login-otp` are server redirects to `/login?mode=code` (keeping `_cb` / `email`); those routes stay because `ROUTES.create` has six callers. No password SIGNUP any more; password LOGIN remains.
- **The magic token carries the email AS STORED** (`storedEmail`: backend user by id, else either collection case-insensitively). NextAuth `authorize` matches email exactly, so a lowercased `anna@x.com` against a stored `Anna@x.com` used to miss and JIT a duplicate `EventUsers` stub.
- **`isNewUser` = backend `isNewUser` AND no prior `EventUsers` row.** Someone with a portal-only account (old /signup, ticket buyer) gets a backend account on first code sign-in but is not a new person: no welcome email, no QR row, "Welcome back".
- **`AccountStatusPopup` renders through Headless UI's `Portal`** — inside the discussion Dialog / QR card a `transform` traps `position: fixed`, and a react-dom portal would count as an outside click and close the Dialog. Headless UI 1.7 treats its own nested Portal as part of the Dialog.
- **Use `src/components/auth/EmailCodeSignIn.tsx`** (`theme: "dark" | "light"`, `extraFields`, `beforeSend`, `qr`, `ssoAttribution`, `onSignedIn`). Used by `/login`, `/jetzyqrsignup` (light) and the discussion `LoginModal`. Never build a second form. The blocked / bounced popup is `src/components/auth/AccountStatusPopup.tsx` (`accountStatusFromError`) — those checks run in NextAuth `authorize`, so they appear AFTER a correct code.
- **`src/lib/email-code-auth.ts`** (pure, client-safe): phone helpers, `PHONE_ERROR`, `TERMS_ERROR`, `RESEND_COOLDOWN_SECONDS`, `AUTH_EVENTS`. The form and the route both import it.
- **Phone = country picker + `libphonenumber-js` (2026-12-03), pinned `1.13.16`, default (min) metadata.** `checkPhone(raw, country)` → E.164 or not ok; `checkE164` on the server; `listPhoneCountries` (245, `Intl.DisplayNames` names), `guessPhoneCountry` (browser locale region, else US), `isPhoneCountry`. Picker = a native `<select>` under a compact "PK +92 ▾" label. A number typed/autofilled WITH `+` moves the picker to its country **as soon as the calling code is complete** (`+91` → India, `+92` → Pakistan) via `countryFromTypedPhone` (`AsYouType`), not once the whole number is valid (QA, 2026-12-03). A shared code (`+1`, `+44`, `+7`) keeps the picked country if it uses that code, else the code's main country (US / GB / RU), and narrows once enough digits arrive. **Letters, extensions, a second `+` or a `+` mid-number are REFUSED, never cleaned** — the old 10–15-digit rule saved `212-555-0100 ext 5` as `21255501005` and read `++212…` as Morocco. The form sends E.164 and the route refuses anything else, so the backend only ever stores `+<country><number>`. Ticket checkout keeps its own older phone check (untouched).
- **Routes `api/auth/send-login-otp.ts` + `verify-login-otp.ts`** — rewritten onto `backend-login-code.ts` (they used to call the backend with raw `fetch`, with no rate limit and no fallback). send: `purpose: "login"`, `isRateLimited("auth-code:<ip>", 10/min)` (the stand-in for the missing CAPTCHA), our code store (`CodePurpose` `"login"`) on outage only. verify: `{ email, code, phone, via, qr? }` → `verifyBackendLoginCode(…, { phone, source: "event_portal" })` → magic token WITH `accessToken` → `{ magicToken, isNewUser }`. The backend saves `phone` only when the account has none. On the fallback path the phone is not saved and `isNewUser` = no `Users`/`EventUsers` row by email.
- **`isNewUser` → `sendWelcomeEmail`** (awaited; the backend's `createUser()` sends no email). Its "use Forgot Password" line is about the MOBILE APP's login and was deliberately left alone.
- **QR reports keep counting because verify writes the row.** `/jetzyqrsignup` sends `qr: { signupSessionId }`; on `isNewUser` the route creates an `EventUsers` row with `signupSource: "jetzyqrsignup"` (never over an existing row). **The QR page's location field was REMOVED (2026-12-03)** — `qr.location`/coords are optional on the route and no longer sent, so the QR report's location column, "with location" count and Top locations stop growing for new signups (legacy inference by location only applies to rows with no `signupSource`, so new rows are unaffected). The session itself binds to the backend's `users` doc (NextAuth looks in `Users` first), so that row is a REPORTING record. An existing member who scans is signed in and not counted (it used to be a 409 "already a member").
- **Google/Apple from the form send no `isSignup`** — an existing account signs in rather than being refused. QR passes `signupSource`/`signupSessionId` so a NEW SSO account is still tagged.
- **No invite code on any form any more** (decided 2026-12-02). So `grantSignupTrial` / the backend `refCode` are no longer reached from the UI; the growth page's signup-code tab says so. `jetzy-me` / `1m-off` still work at Premium checkout.
- **Analytics** — GA4 via `sendGAEvent("event", name, params)`, names identical to the hotel site: `auth_code_view` → `auth_code_email_submitted` → `auth_code_sent` → `auth_code_entered` → `auth_code_verified {isNewUser}` → `auth_signed_in {method}`; failures `auth_code_send_failed` / `auth_code_verify_failed` / `auth_session_failed` (`{status}` only); Google `auth_google_clicked` / `_failed` / `_abandoned`. NEVER email, phone or code. Forms carry `data-form="auth_details"` / `"auth_code"` for the in-house WebForm tracker.
- **The discussion `LoginModal` is code-only** (no password there) **and now keeps the person on the page** after sign-in (`router.replace(asPath)`); it used to send them to home / the console. `ForgotPasswordModal` is unreachable (file left). **On the EVENT page it now opens in place (QA, 2026-12-03)** — the Feed (`DiscussionBoard`: New post, open a post, Comments) and the Chat's "Login Required" button (`HostedEvents`, lazy `next/dynamic`) used to `router.push('/login?_cb=…')`, which came back at the TOP of the event page with no toast. The single-post page (`DiscussionPostView`) still has some `/login?_cb` pushes — those return to that same post page.
- **Still live:** `/auth/forgot-password` + `/auth/reset-password` (linked from `/login`'s password form). **Left for links already in inboxes, linked from nowhere:** `/auth/verify-signup`, `start-signup`, `complete-signup`, `resend-verification`, `verify-token`, `api/create.ts`, `api/welcome-email.ts`. Retire those in a later pass.
- **ONE password rule: `src/lib/password-rules.ts`** (2026-12-03): 8+ characters, a small letter, a capital letter, a number, a special character (ANY symbol; the old list missed `?` `/` `'`…) and no spaces. The reset-link page (`/auth/reset-password`) only checked length, so people saved passwords the login form then refused. It now shows a live `PasswordChecklist` (`src/components/auth/`) and blocks; `api/auth/reset-password` + `complete-signup` refuse a weak one server-side. Every new-password yup schema uses `strongPassword()` in `authValidtor.ts`. **The LOGIN form only asks for a password** (no rules) — older passwords must still sign in; bcrypt decides.
- **Open:** confirm the prod backend accepts `source: "event_portal"` and `phone` on verify; existing users type their phone on every login (ignored when they have one); `verifyMagicToken` still accepts unsigned 3-part JWTs and every sign-in now goes through magic tokens.

## Feature: Per-ticket capacity

Capacity used to be one number for the whole event and, in practice, was not enforced at all.

**What was broken**
- `api/checkout/free-events.ts` had **no capacity check whatsoever**. Every free ticket, every RSVP and every order a referral code discounted to $0 is routed there, so all of them bypassed the limit. This was the main symptom.
- The three places that did check were written `if (eventTracker)`. `EventTracker` rows are only created by `api/events/create.ts` and `clone.ts`, so any event written by the mobile app, an import or a direct DB insert had no tracker and was **silently unlimited forever** — and changing its capacity did nothing.
- The counter drifts: `api/bookings/delete.ts` decremented with a bare `$inc: -n` that could go negative, which *inflates* the availability every reader computes from it, and the non-atomic `bookedTickets += n; save()` loses concurrent writes.
- Two sources of truth: `checkout/index.ts` read `event.capacity` for the limit but `tracker.bookedTickets` for the usage, while `approve.ts` read `tracker.eventCapacity`.
- There was no way to express "50 VIP, 200 General", and nothing anywhere showed a guest how many spots were left or that a ticket had sold out.

**The model now**
- `eventTicketsSchema.quantity` — Number, **no default**. `undefined` = unlimited, `0` = closed, `n` = n exist. Opposite convention to `event.capacity`, where `0` means unlimited.
- Remaining is **counted from the bookings** (`src/lib/ticket-availability.ts`), not read from a counter. `EventTracker` is still written everywhere it was, as a mirror the mobile app and admin portal read.
- `event.capacity` keeps working as an **overall ceiling** on top of the per-ticket limits, so no live event became unlimited. Its input was removed from all three host forms; the schema field and the tracker resync are untouched.

**Files**
- `src/lib/ticket-quantity.ts` — pure/isomorphic: `ticketQuantityLimit`, `remainingForTicket`, `isSoldOut`, `remainingMessage`, `notEnoughLeftMessage`, `LOW_STOCK_THRESHOLD`. The event page imports these, so it must never reach mongoose.
- `src/lib/ticket-availability.ts` — server only: `getEventAvailability`, `checkSelection`, `verifyAvailability`. One `$facet` aggregation.
- `src/pages/api/events/[eventId]/availability.ts` — public, counts only, `Cache-Control: no-store`.
- Enforcement: `api/checkout/index.ts`, `api/checkout/free-events.ts` (new), `api/bookings/approve.ts`, `api/waiting-list/approve.ts`.
- Host input: `TicketEditorModal.tsx` (also Create's dialog since 2026-10-15), `TicketData` in `TicketCard.tsx`, manage's two mappers, `HostedEvents.tsx`'s seed + PATCH. Server: three zod copies + `resolveTickets`.
- Guest UI: `EventTicketsComponent.tsx` — stepper cap, "Sold out" / "Only N left" badges, blocked selection.

**Rules that must not be broken**
- Never `default: 0` on `quantity`. It reads as sold out and takes every live event offline on the next save.
- Count with `isDeleted: { $ne: true }`, never `isDeleted: false` — shared-collection rows may carry no such field, and dropping them oversells.
- Classify dead statuses by exclusion (`$nin`), never allow-list live ones — `checked_in` is live in production.
- `PENDING` does not hold a spot. `approve.ts` is where the limit bites, and it excludes the booking being approved.
- Fulfilment deliberately does **not** re-check. The card is already charged and there are no refunds. The check-then-act race at session creation is accepted, as it already is for `PREMIUM_TICKET_LIMIT_PER_EVENT`.
- The wire format is three-valued: absent = unchanged, `null` = clear to unlimited, number = set. An emptied form field sends `null`.
- A limit below what is already sold **saves** — the venue shrank and the host is correcting the record. It closes the ticket; it cancels nobody.

Mobile contract: `TICKET_SCHEMA.md` §10 (Revision 4).

## Feature: Booking notifications routed to the host

Before this, a new booking emailed the buyer and the hardcoded `tech@jetzyapp.com`, and nothing else. Approval requests on a host-created event went to Jetzy's admin inbox rather than to the host who has to act on them. `sendOrganizerSaleNotification` had existed in `send-grid.ts` with the right shape and **zero call sites**.

- `src/lib/booking-notify.ts` — `resolveBookingAudience`, `notifyApprovalRequest`, `notifyApprovalApproved`, `notifyTicketSold`. Mirrors `event-approval-notify.ts`.
- **Admin-owned event → unchanged.** **Non-admin-owned event → the owner alone**, Jetzy's copy dropped. Anything unresolvable falls back to the admin inbox.
- `sendAdminApprovalNotice` gained `audience` + `to` rather than a host-facing twin; `host` uses `mailFrom()` and `replyTo` the guest.
- Call sites: `checkout-fulfillment.ts` (both branches), `checkout/free-events.ts` (both branches), `bookings/approve.ts`, `waiting-list/approve.ts`.
- Never put notify logic inside `sendTicketConfirmation` — five hardcoded per-event templates early-return from it.
- **`bookings/cancel.ts` is a deliberate exception** and keeps its Jetzy inbox copy on every event, host-owned or not. A cancellation is where the no-refund rule bites and support has to have seen it; a sale is the host's business. The resulting asymmetry — Jetzy sees cancellations on host events but not the sales — is intended.

## Feature: Host/admin edits a free booking's quantity

`POST /api/bookings/update-tickets` — the only endpoint that mutates a booking's contents after creation.

- **Free bookings only** (`bookingMoneyState === "free"`). Paid editing is deferred pending the CEO; the console offers no Edit button for one.
- Only the quantities of tickets already on the booking; the submitted set must be an exact permutation of the stored set.
- Capacity re-checked on increase only, with this booking excluded from the count. Check-in count is a floor.
- Money fields are never recomputed — no money moved, and rewriting `subTotal` on a 100%-discounted order would change what the growth report says that code achieved.
- `src/lib/event-tracker-sync.ts` (`adjustBookedTickets`, `bookingConsumedCapacity`) applies the delta, clamped. `bookings/delete.ts` now routes through it, which clamps its previously-unclamped `$inc`.
- Audit: `ticketsEditedAt`, `ticketsEditedBy`, `ticketsEditHistory` on the booking (no defaults).
- UI: ~~`EditBookingTicketsDialog.tsx`~~ deleted 2026-10-14 — the shared `EditBookingDialog` edits confirmed bookings now (see below).
- Since 2026-10-14: also takes `customerName` (any live booking), refuses PENDING (→ `update-request.ts`), refuses an increase on a booking that sold a membership, and syncs the `CheckIn` doc (`customerName`, `totalTickets`, `isFullyCheckedIn`).

## Feature: Edit a pending request from the Approvals interface (2026-10-13)

CEO ask: change the number of tickets a request is for, and the name on it, without leaving the approval screen. An **Edit** icon sits beside Approve / Reject on every pending row, on the Approvals tab and the Guests tab alike (both mount `ApprovalActions` + `ApprovalDialogs`).

**The no-refund rule decides what a quantity edit may do.**

| Request | Quantity | How it is stored |
|---|---|---|
| Free, no membership (`mode: "free"`) | up or down | `booking.tickets` is changed |
| Card hold (`authorized` / `failed`), with or without a membership (`mode: "reduce"`) | **down only** | `booking.tickets` untouched; lower number in `adjustedTickets` |
| Free ticket that sells a membership (`mode: "reduce"`) | **down only** | same — plan, applied at approval |
| Multi-type hold or multi-type membership request, mid-capture, lapsed hold, priced with no payment record | locked | — |

**Membership requests became reduce-only on 2026-10-14** (they were locked). A membership is sold once per ORDER, so fewer tickets leaves it exactly as sold. On a hold, `approve.ts` captures with `approvalCaptureCents`: membership in full (less any the guest already owns), ticket part scaled. Never UP on a membership request, even a $0 one — that would step past the per-person membership-ticket limit (`PREMIUM_TICKET_LIMIT_PER_EVENT`) with nothing paid. The approval email adds "Your <membership> membership is not affected" (`partialApproval.membershipLabels`). `/console/bookings/[eventId]` now also projects `payment.memberships.amount` / `.trialMonths` and `payment.premiumAmount` for the editor's charge preview.

- **Why a hold can't go up:** Stripe cannot capture more than was authorized, so an added ticket can't be charged without the guest paying again — and once captured, money is never returned. A guest who wants more books again.
- **Why a hold's `tickets` is never rewritten:** the failure direction. A path that ignores `adjustedTickets` approves the request as the guest made it and charges the full hold for the full tickets — consistent. Had the edit rewritten `tickets`, a path that forgot would capture the full hold for fewer tickets, with no refund to fix it. Reject, guest cancel and hold expiry all read the booking unchanged and needed no edits.
- **The reduction becomes real at approval**, through `approve.ts`'s partial path: `amount_to_capture` from `approvalCaptureCents` (ticket part scaled, any membership in full), the rest of the hold released (not a refund — never taken), `subTotal`/`discountAmount`/`total` scaled, `ticketsEditHistory` written, guest told.
- **Until approval it can be put back up** to what was asked for; equal-to-requested `$unset`s the plan.
- **`src/lib/booking-request-edit.ts`** (pure, client-safe) is the one home of the rules: `requestEditMode`, `plannedTickets` (THE reader of `adjustedTickets`), `isRequestAdjusted`, `holdPlanRefusal`, `freeTicketEditRefusal`, `normalizeGuestName`, `REQUEST_LOCK_MESSAGE`. The dialog and `update-request.ts` both import it. `freeTicketEditRefusal` was extracted from `update-tickets.ts`, which now imports it.
- **`plannedTickets` ignores a plan that isn't a valid reduction** (wrong ticket id, above the hold, booking not pending) and returns the request as made. `approve.ts` reads through it too, so the server approves exactly what the console is showing.
- **`approve.ts` applies the plan even when the caller sends no `tickets`** — an approval from a tab that loaded before the edit still seats what was decided. A caller may go lower than the plan (capacity ran short), never above it (400).
- **Edit-vs-approve race:** `update-request.ts` writes with `{ status: PENDING, "payment.status": { $ne: "capturing" } }`; `approve.ts` re-reads the plan off the latched document and, if it moved, rolls the latch back and refuses before charging.
- **`partialCaptureCents`** (`booking-approval.ts`) is the capture expression, used by `approve.ts` and by both dialogs' "card will be charged" figure — shown and taken cannot differ.
- **Email:** `sendTicketConfirmation`'s `partialApproval` gained `reason: "adjusted"`; without it the note says "the event only had room for N", untrue when the host chose the number.
- **Name edit is the booking only** — never the guest's account, never the email (identity and memberships follow the email). Whitespace collapsed, control characters refused, 120 code points. No email on edit; the approval confirmation greets the new name.
- **Scope (since 2026-10-14): every live booking**, pending or confirmed — see the rule table below.
- Schema: `adjustedTickets`, `adjustedTicketsAt`, `adjustedTicketsBy`, `customerNameEditHistory` — arrays `default: undefined`. Restart the dev server after pulling.

**One Edit booking everywhere (2026-10-14)** — one `EditBookingDialog`, one hook `useBookingEdit` (`src/components/console/approvals/`; renamed from `EditRequestDialog` / `useRequestEdit`). Rule: `bookingEditMode`. Save → `update-request` (pending) or `update-tickets` (confirmed).

| Booking | Name | Quantity | Applies |
|---|---|---|---|
| Pending, free | ✅ | up / down | now (still a request) |
| Pending, hold and/or membership | ✅ | down only | at approval (plan) |
| Confirmed, free | ✅ | up / down (capacity, check-in floor) | now |
| Confirmed, free + membership | ✅ | down only | now |
| Confirmed, paid (captured / released / unknown) | ✅ | 🔒 `paid_confirmed` | — |
| Cancelled / rejected / expired, lapsed hold | — | — | no Edit |

| Screen | Control |
|---|---|
| Approvals tab (Manage Event, `/console/bookings/[eventId]`, event page) | pencil beside Approve / Reject (pending) |
| Manage Event → Guests tab | pencil on pending rows; **Edit** button + phone-menu "Edit booking" on confirmed rows (the row's primary booking) |
| `/console/bookings/[eventId]` → Bookings tab | **Edit** on every live row |
| Event page → host panel → Bookings | **Edit name or tickets** on every live booking |

- Every one of them shows the PLANNED quantity with "asked for N" (`plannedTickets` / `isRequestAdjusted`), including the Guests tab's ticket text and its CSV.
- A confirmed name change is not re-emailed; the QR code uses the booking reference, so it keeps working.
- `/console/bookings/[eventId]` `getServerSideProps` projects a fixed field list and was extended: `adjustedTickets` (serialized; excluded from `exportable`), `payment.memberships.key`/`.status`, `payment.premiumStatus`. The table's `eventTickets` prop now carries `price` / `memberships` / `includesPremium`.
- Not changed: the guest's own `/my-bookings` still shows what they requested (true until approval), and `/api/events/[eventId]/totals` still counts requested tickets in its pending figure.

### Fixed in the same change: partial approval + failed capture + retry overcharged

`approve.ts` wrote the reduced `tickets` and scaled totals onto the in-memory booking **before** the capture. Every capture-failure branch ends in `booking.save()`, which persisted them: the booking came back PENDING with fewer tickets and the **full** hold, and the "Retry charge" that followed was an ordinary approval (stored quantity already matched) that captured the whole hold. The reduction is now a closure (`applyReduction`) run only after the capture succeeds, or immediately when there is no hold; the capacity check takes the reduced selection directly (`seatTickets`). **Bookings already left in that state by the old code are not detected** — `payment.status: "failed"` with a `ticketsEditHistory` entry whose `from` is larger than the current `tickets`.

# Feature: Blast sender identity + delivery detail

## Blasts carry the host's identity (IMPLEMENTED 2026-09-23)
- **Blasting was ALREADY open to non-admin owners** — the Blasts tab has no admin gate and `send-blast.ts` accepts admin-or-owner. Nothing was ungated. What changed is who the mail says it is FROM.
- **The host's address CANNOT go in `from`.** SendGrid rejects an unverified sender outright, and a host address sent through our account fails SPF/DMARC alignment. Identity rides on the **display name** (`"Anna Khan via Jetzy"`) and **`replyTo`** — the same shape `sendSupportRequestNotice` and `sendEventReviewAdminNotice` already use. Don't "fix" this by putting the host in `from`.
- **`mailFrom` is now exported and takes an optional `name`.** That is a SCOPED exception to the one-sender-name rule, for blasts only — every transactional email still uses `SENDER_NAME`. Use **`blastSenderName(hostName)`**, never a raw name. The ADDRESS never moves.
- `send-blast.ts` used to pass `from` as a **bare address string**, which is why blasts rendered as "contact" — it bypassed `send-grid.ts` entirely. It goes through `mailFrom()` now.
- **Admin-owned event, no `ownerId`, or an owner we can't resolve → plain "Jetzy", no `replyTo`** — exactly today's behaviour. `resolveEventOwner` never throws. A blast must not fail because the host couldn't be identified.
- **Use `src/lib/event-owner.ts` (`resolveEventOwner`)** — the ONE owner lookup. It had grown three copies (`booking-notify.ts`, `bookings/cancel.ts`, and nearly a third here). It goes through `findUserRecord`, which searches **both** `Users` and `EventUsers`; `Users.findById` alone misses every owner who signed up through this portal. `resolveBookingAudience` now delegates to it.
- **The footer changed on host events.** It told the guest to contact `contact@jetzyapp.com` about a question only the host could answer. It now says replying reaches the host, and names them. Admin events keep the old footer.

## Blast delivery detail — who didn't get it, and why (IMPLEMENTED 2026-09-23)
- **`Blasts.recipients[]`** records one row per addressee: `email`, `name`, `status`, `reason`, `respondedAt`. Plus `sentFromName` / `sentReplyTo` for audit. **No defaults on any of them** — absent means a blast sent before this existed, which is not the same as one sent as "Jetzy" to nobody.
- **Use `src/lib/blast-delivery.ts`** — pure/client-safe (the console imports the labels), so it must never touch mongoose. `describeDeliveryFailure` turns a raw SMTP string (`"550 5.1.1 ... does not exist"`) into a sentence a host can act on; the raw text is stored and still shown underneath, because support needs it.
- **TWO failure moments, and they are not the same thing.** `failed` = SendGrid refused at send time, known immediately. `bounced`/`blocked`/`spam_report` = accepted, then refused by the receiving server, arriving **minutes to hours later** over the event webhook. So a row legitimately reads "Delivered" and changes afterwards — that is accurate, not a glitch, and it is why `status` is not frozen at send time.
- **`sendgrid-webhook.ts` attributes a bounce back to the blast** (`recordBlastBounce`). It updates only the **most recent** blast to that address — retro-marking five past blasts would rewrite history that was true when they were sent. Matched **case-insensitively**: `Bookings.customerEmail` has no `lowercase: true`, so a row can hold `Anna@Example.com` while SendGrid reports `anna@example.com`. Best-effort, and the handler still always returns 200 or SendGrid retries forever.
- `status` has **no enum** — the webhook is an external source and an unrecognised value must be storable, not rejected mid-write.
- **The blast record is now written even when every send failed.** It was `if (succeeded > 0)`, which threw the record away exactly when the host most needed it.
- **`recipients` is excluded from the blast LIST query** (`.select("-recipients")`) and served by a new `GET /api/events/[eventId]/blasts/[blastId]`. A 2,000-guest blast is a 2,000-entry array and the history renders five rows of counts.
- **Copy must not claim suppression that doesn't exist.** The spam-report line states the consequence, not that we removed the address — there is no opt-out list yet (see below).

## Blast "To" field — extra typed addresses (IMPLEMENTED 2026-11-23)
- **Both blast composers (quick box + Advanced) have a "To" field**: addresses separated by commas that receive the REAL blast on top of the chosen audience. CEO ask. **Admins AND hosts**, by decision.
- **Use `src/lib/email-list.ts`** (`parseEmailList`, `isTypedEmail`, `BLAST_EXTRA_MAX` 50, `BLAST_EXTRA_SENDS_PER_HOUR` 10, `ATTENDEE_MAIL_MAX` 2000) — pure, shared by `EmailListInput` (`src/components/console/EmailListInput.tsx`, `emailListHasProblem`) and the routes. Splits on `, ; newline space`, judges every token alone (so a pasted line break plus `Bcc:` is just an invalid token), lowercases, de-dupes. An invalid token is REPORTED, never dropped — Send is disabled and the route 400s naming it.
- `send-blast.ts` merges typed addresses into `findPeople` BEFORE its de-dupe (a guest also typed gets one email, with their booking record). The "No people found" 404 no longer fires when typed addresses exist — a blast can go to typed people only.
- **Host guard:** `isRateLimited("blast-extra:<userId>", 10, 1h)` on blasts carrying typed addresses, after the owner check, never on a test send. Admins exempt. Hosts can now mail people who never touched the event from Jetzy's ONE sending domain — the cap + limit are what bound that.
- **`Blasts.extraRecipients: [String]`**, NO DEFAULT (`default: undefined`), written only when non-empty. `doResend` carries it forward (and now `greetByName` too — a resend used to re-greet a blast sent without the greeting). History row shows "+ N typed addresses".
- **Import from Excel / CSV fills the "To" field (2026-12-14).** Both blast composers render `GuestImportPanel` (no `eventId` — its "already invited" check is about invitations) under `EmailListInput`; ticked rows are appended with `appendEmailsToList` (`email-list.ts`: keeps the typed text, skips addresses already there). Emails only — names are not used. Same cap: over `BLAST_EXTRA_MAX` (50) the field turns red and Send stays disabled; the server cap is unchanged.

## Admin "Email Attendees" page (IMPLEMENTED 2026-11-23)
- **`/console/admin/email-attendees`** (`adminOnly`, "Email Attendees" in the admin Manage menu). CEO ask: tell people from past events about a NEW event. Pick source events (several, merged) → groups **Booked / Pending approval / Invited** (all ticked by default) → everyone found is ticked → add more by typing (`EmailListInput`) or Excel/CSV (`GuestImportPanel`, `eventId` now optional = no "already invited" check) → optionally link the NEW event (prefills subject + body from its name/date/location/summary, all editable; re-picking re-prefills only while the text is still the last prefill, compared as plain text since Quill normalises HTML) → Preview & test → confirm dialog naming the count → send.
- **Server: `src/lib/attendee-mail-server.ts`** (`requireAdminSession`, `collectAttendees`, `parseGroups`, `parseEventIds`). Booked = live booking by EXCLUSION (not pending/cancelled/rejected/failed/refunded, so `checked_in` counts); pending = `pending`; invited = any invitation, both shapes, via `fetchEventInvitations`. `isDeleted: { $ne: true }`. Merged by `guestEmailKey`; a booking's name beats an invitation's. Verified on staging: 80 + 6 + 3 across two events → 85 unique.
- **APIs `src/pages/api/admin/attendee-mail/`**, all admin-only + method-guarded: `events.ts` (picker, 50 newest, past included), `recipients.ts`, `send.ts`, `index.ts` (last 20 sends with outcomes). `send.ts` re-validates the page's list (every address, de-dupe, cap 2000, `blastAttachmentRefusal`), sends `buildBlastHtml` (same layout as a blast, button → the promoted event) as "Jetzy" in **chunks of 50 with `allSettled`**, `testTo` = one copy via `normalizeTestAddress` + the shared `blast-test:` limit, no record.
- **Recorded in `admin-attendee-mailings` (`src/models/admin/attendee-mailings.ts`), NEVER `Blasts`** — a blast belongs to one event and shows on its Blasts tab as the host's; these are Jetzy's and span events. No index script (tiny collection, read latest 20).
- `BlastPreviewModal` gained optional `onSendTest(testTo)` — absent = `/api/send-blast` exactly as before.
- **Every blast-style body goes through `emailBodyHtml` (`src/lib/email-body.ts`, pure) — inside `buildBlastHtml`, so event blasts, Email Attendees, test sends and the Preview all match** (2026-11-23). Quill output was interpolated raw, so: a typed/pasted url was plain text (Quill never auto-links) → now linked via `splitLocationLinks`; bare emails → `mailto:`; a link-button href with no scheme (`www.x.com`, stored as written = relative = dead in an email) → `https://`; `javascript:`/`data:` hrefs dropped; a pasted `data:` picture is REMOVED (Gmail shows a broken box, and it rides in every copy) and `EmailBodyNotice` warns under all four editors; images get `max-width:100%`; `<p>` gets `margin:0` and headings/quotes/lists get inline styles so spacing matches the editor (only where the tag has no style of its own). The stored message stays as typed. This intentionally ends "template output byte-identical to the old inline version". Never interpolate editor HTML raw again.
- **Linking an event is OPTIONAL on Email Attendees.** `promotedEventId` absent → no button, no lookup, nothing stored about an event; `buildBlastHtml`'s `eventLink` is optional and an empty one drops the "View Event Details" block (event blasts always pass one). The page's section 4 is "Link an event (optional)" with a Remove button; Send/Preview no longer need it.
- **Drafts, Discard, Use again, details (2026-11-23).** Same collection, **`status: "draft"`, NO default — ABSENT = SENT** (every row before drafts is a sent email; list queries use `$ne: "draft"`). Draft-only fields: `extraPeople` (typed/imported), `excludedEmails` (unticks), `createdBy/updatedBy(+Email)`; `subject`/`message` are required only when not a draft; `sentAt` has no default. Drafts are SHARED across admins. `POST …/drafts` creates, `PUT …/[id]` saves over a DRAFT, `DELETE …/[id]` deletes a DRAFT — both **409 on a sent email: history is never edited or deleted**. `parseDraftBody` (`attendee-mail-server.ts`) lets a draft be incomplete but never malformed. `send.ts` takes `draftId` and deletes that draft only after the sent row was recorded AND something went out. `GET …?status=sent|draft` lists without `recipients`/`message`; `GET …/[id]` returns the full record + `sourceEvents` / `promotedEvent` resolved via `toEventOption` (the one picker mapping, `EVENT_OPTION_FIELDS` its select). Page: "Unsaved changes" = `composerSnapshot` ≠ saved one (message compared as PLAIN TEXT — Quill re-normalises HTML); `beforeunload` while dirty; Open / Use again / Start a new email ask before replacing unsaved work; **Use again loads a COPY** (events, groups, linked event, subject, message, files, greeting + the typed/imported people from its recipients; everyone else re-fetched and ticked) — the sent row is untouched. Details modal = `src/components/console/AttendeeMailingDetail.tsx` (summary, the email rendered through `buildBlastHtml` in a `sandbox=""` iframe, recipients with search / Sent / Not sent filter, `describeDeliveryFailure`, CSV export, Use again).
- **QA fixes (2026-11-23):** both event pickers exclude DRAFT events (`events.ts`: `status: { $ne: "draft" }` — `$ne`, since pre-field events carry no status). **Invited = every invitation, both shapes, every answer, via `fetchEventInvitations`** (`src/lib/event-invitations.ts`) — `eventinvitations` also holds the backend's `{ event, recipient }` rows from "Invite Jetzy users", which `EventInvitation.find({ eventId })` misses entirely. Each invitee's label carries the answer + channel ("Picnic · Invited (accepted) · in app") via `AttendeeSource.inviteStatus` / `inviteVia`. Verified on staging: old query 115, now 118 for one event.
- **QA round 2 (2026-11-23):** subject and message are prefilled/cleared SEPARATELY (`prefilledSubject` / `prefilledText`), Remove clears only text still exactly as the event filled it, and a warning (also in the Send confirm) names any OTHER event the text still mentions (`textEvents`); the link picker is single-choice (radio) — the email has ONE button, by design. Select all / none act on the rows SHOWN while searching. Added/imported people sit at the TOP of the list; picked-event chips and the linked-event card render BELOW their lists (they used to shift the list under the cursor). Add names why it is disabled and reports "N added · M already on the list". Names: `cleanPersonName` (no letter/digit → none, so ". ." shows the address) and a booking's name always wins — bookings are read for names whatever groups are ticked, so a name no longer changes with the filters. Groups are stored/shown only when events were picked. Shared fixes: `BlastAttachmentPicker` adds file by file (an image past the cap goes as a download link, only an unfit file is skipped — it used to drop the whole batch; event blasts too); `GuestImportPanel` names each failure (wrong type / empty / damaged .xlsx — checked by the zip signature; .xls is not checked, HTML-.xls exports are legit) and reads the first sheet WITH data, saying which when there are several; `RichTextEditor` gives a scheme-less link `https://` at save (`normalizeHref`), labels the toolbar for screen readers, and pulls Quill's link popup back from a negative left. Not done, by decision: "Select non-users" (not in our requirement); unsubscribe link (waiting on the SendGrid group); staging uploads hitting prod storage (app-wide, `upload.service.ts` hard-codes prod — needs a test uploader from backend).
- **Custom From (2026-11-25)** — "From" name + email on the page (blank = the usual sender as "Jetzy"); `replyTo` = the From email. **Use `src/lib/mail-sender.ts`** (`normalizeFromName`, `normalizeFromEmail`, `isUnverifiedSenderError`, `unverifiedSenderMessage`) — shared by the field, `parseDraftBody` and `send.ts`. SendGrid refuses an unverified From (403) for EVERY recipient and our API key can't list verified senders, so `send.ts` sends the FIRST address alone and stops with the reason (nothing recorded) if SendGrid refuses the sender; the test send reports it too. Stored as `fromEmail` / `fromName` (no default; drafts store `""`). Shown in the confirm dialog, the Preview's From line and the sent-email details. Event blasts are unchanged.
- **Unsubscribe link: DONE 2026-11-25** — see "Email footer + Unsubscribe". **Not done:** bounces/unsubscribes are not attributed back to a mailing by the SendGrid webhook.

## Email footer + Unsubscribe (IMPLEMENTED 2026-11-25)
- **Every email ends with THE footer** — `src/lib/email-footer.ts` (pure): "Jetzy | Connecting people through experiences." / "Questions? Contact us at tech@jetzyapp.com" / "205 E 42nd Street, 16th Floor, New York, NY 10017, United States" / **Unsubscribe (promotional only)**. Design supplied by the team; the old "&copy; Jetzy Events, Inc." / contact lines were REMOVED from every template.
- **`send-grid.ts` sends ONLY through `sendMail(msg)`**, never `sgMail.send` — it adds the footer to `html` (before `</body>`) and `text`. Idempotent (`EMAIL_FOOTER_MARKER`). A new template must NOT hand-write a footer. Other senders: `withFooterHtml` / `withFooterText` (`forgot-password.ts`, `email-service.ts`, `manual-email-send.ts`), `emailFooterHtml` (`blast-template.ts`, `send-invites.ts`).
- **Unsubscribe = SendGrid group `SENDGRID_UNSUBSCRIBE_GROUP_ID` (25964, "Event updates & announcements"; staging + prod share the account).** `src/lib/email-unsubscribe.ts` (server only): `unsubscribeGroupId()`, `promoMailOptions()` → `{ asm: { groupId, groupsToDisplay } }`. **Unset = off** (no `asm`, no link — the `<%asm_group_unsubscribe_raw_url%>` tag without `asm` would print literally, and a wrong id makes SendGrid refuse the send). Needs the env var in Vercel per environment + a redeploy.
- **PROMOTIONAL ONLY: event blasts (`send-blast.ts`), admin Email Attendees (`attendee-mail/send.ts`), guest email invites (`send-invites.ts`)** — test sends included. **Never on transactional mail**: a group unsubscribe makes SendGrid silently DROP every later message carrying that group, so on a ticket confirmation / login code / password reset it would cut someone off from their own tickets and account. Settings → Tracking → Subscription Tracking must stay OFF for the same reason.
- `buildBlastHtml({ unsubscribe, footerContact? })` — `footerContact` now replaces only the CONTACT line (absent = tech@jetzyapp.com; a host-owned blast passes "reply reaches the host"). `year` param removed.
- `Blasts.unsubscribeGroupId` / `admin-attendee-mailings.unsubscribeGroupId` (Number, NO DEFAULT) record that the email carried the link; `AttendeeMailingDetail` renders it only then. Previews show the link inert (`previewUnsubscribeLinks` → `#`).
- **New recipient status `unsubscribed`** (`blast-delivery.ts`, gray, permanent). `sendgrid-webhook.ts` sets it on the most recent blast for `group_unsubscribe`, and for `dropped` whose reason mentions "unsubscrib" (was mislabelled "blocked"). Email Attendees rows still get no webhook attribution.
- Dead code untouched: `sendEventInvitation` / `sendBlastEmail` (no callers) still carry their own footer with a fake "Unsubscribe" linking to the event page.
- `support.ts` `emailFooterContactHtml` is gone — `emailFooterContactLine()` in `email-footer.ts`.

## Event chat members — JetzyChat (IMPLEMENTED 2026-11-25, OFF until env set)
- **The event-page chat is JetzyChat (iframe) and keeps its OWN member list** — `POST /v2/interests/:id/join` (still called by `JetzyChatIntegration`) does NOT affect it. A guest used to join only by opening the chat (China: 10 members).
- **Use `src/lib/event-chat-members.ts`** (server only): `syncBookingToEventChat`, `removeBookingFromEventChat`, `collectEventChatMembers`, `addMembersToEventChat`, `removeMembersFromEventChat`, `chatMemberForEmail`, `chatHostMember`. Contract (JetzyChat, 2026-11-25): `POST <JETZYCHAT_MEMBERS_URL>` `{ eventId, eventName, members: [{ email, jetzyUserId?, name?, image?, isAdmin? }] }` and `POST <URL>/remove` `{ eventId, members: [{ email, jetzyUserId? }] }`, `Authorization: Bearer <JETZYCHAT_MEMBERS_SECRET>`, both idempotent.
- **OFF until BOTH `JETZYCHAT_MEMBERS_URL` and `JETZYCHAT_MEMBERS_SECRET` are set** — product must confirm first (members with the app start getting chat pushes). Unset = no call, no error.
- **Identity: the MAIN Jetzy account's stored email + `users._id` as `jetzyUserId`, NEVER a portal (`eventusers`) id** — JetzyChat matches id first, then email ignoring case; a portal id that differs makes them create a second account. No `users` row → email + name only.
- **The host is sent as `isAdmin: true` on EVERY add** (idempotent, keeps them admin) — `resolveEventOwner`.
- **Added on CONFIRMED only**, next to every `addEventMember`: `free-events.ts` (confirmed branch), `checkout-fulfillment.ts` (immediate branch), `bookings/approve.ts`, `waiting-list/approve.ts`. A pending request is NOT in the chat.
- **Removed on cancel** (`bookings/cancel.ts`) — unless the person holds ANOTHER live booking on the event (`liveCheckInBookingsFilter`, case-insensitive email) or is the host. `reject.ts` / hold expiry need nothing: pending requests were never added.
- **Hosts (JetzyChat, 2026-11-26): staging `https://jetzy-web-chat.vercel.app`, prod `https://jetzy-web-chat-prod.vercel.app` — prod moved to `https://chat.jetzy.com` (2026-12-10; both allowed in `src/middleware.ts` CORS until the old one is retired; `NEXT_PUBLIC_JETZYCHAT_URL` must be the exact origin, NO trailing slash — `JetzyChatIntegration` compares `event.origin` to it with `===` and drops the chat's messages otherwise)** (`jetzychat.vercel.app` does not exist — it is only the code fallback for the embed). `JETZYCHAT_MEMBERS_URL` = `<host>/api/event-chat/members`; `NEXT_PUBLIC_JETZYCHAT_URL` = `<host>`. Different secret per environment. Responses `{ chatId, results: [{ email, status }] }`; 413 = chat over 1,500 members. Their contract: `EVENT_CHAT_MEMBERS_API.md` (theirs).
- **Cleanup of members who never booked: `--prune`** on the backfill script — add FIRST, then `GET <URL>?eventId=` (`listEventChatMembers`), then `/remove` everyone not a chat admin, not the host, not a Jetzy platform admin (`Users`/`EventUsers` role), and with no live booking (email case-insensitive; a member with `email: null` matched by `userId` against the bookers' Jetzy ids, else removed by `jetzyUserId` alone). Never prunes after a failed add. JetzyChat has deliberately NO "sync" call — removal is always an explicit list. Plan: prod China only, `--dry-run --prune` first; staging is tested with real bookings, no script.
- **The backfill runs ONCE per event (JetzyChat, 2026-11-26).** The host (chat admin) can remove people inside the chat; the removal sticks (they read only, "an admin removed you"), and an ADD call brings a removed person back. So a second full run would undo the host's removals. Each real run is recorded in `event-chat-backfills` (`{ eventId, slug, ranAt, added, removed, prune, forced }`, raw collection, no model); a second run is refused unless `--force`. After it, only the per-booking calls run — a NEW confirmed booking re-adding a removed guest is intended.
- Per-booking calls time out at 4s and never throw — a chat outage must not fail a checkout. Bulk calls chunk 100, 8s.
- **Existing bookings: `npx tsx scripts/sync-event-chat-members.ts --event <id|slug> [--prune] [--dry-run]`** — SCRIPT ONLY by decision, run per event after product confirms; always `--dry-run` first. Staging dry run: Chicago Party II → 55 members, all with a Jetzy id.
- **Posting is gated; reading is not** (2026-11-25, Chat only — the Feed below stays open to anyone signed in). May SEND: a CONFIRMED (live) booking matched by `buildBookerMatchClauses`, the event host (`ownerId`), admins. Pending requests and invitees read only. **Use `src/lib/event-chat-access.ts`** (`chatPostAllowed`, `signChatAccess`) via `GET /api/events/:eventId/chat-access` → `{ canPost, reason, enforced, chatAccess?, exp? }`. The embed gets `canPost=1|0` + **`chatAccess`** = an HS256 JWT `{ eventId, email, canPost, iat, exp }` (12h) signed with `JETZYCHAT_MEMBERS_SECRET` — JetzyChat must verify it and refuse a send without `canPost: true` (the url alone is editable). No secret → no token, no read-only notice, nothing enforced. Not booked → an orange "Only guests with a ticket can send messages" bar + Get tickets (`#event-tickets`) above the chat. The iframe waits for the check so it loads once; a failed check loads it as before.
- **The `chatAccess` token carries `jetzyUserId`** (2026-11-27) — the viewer's MAIN Jetzy account (`users._id`, via `chatMemberForEmail`), omitted when they have none. JetzyChat signs the viewer into the chat under that id: the Jetzy app looks members up by app id, and the portal id made booked guests read "not a member" in the app. JetzyChat trusts it ONLY from the signed token. Add calls already send it; their `/members` add moves an existing portal-id entry onto the app id.
- **Re-send one booking: `npx tsx scripts/sync-event-chat-members.ts --booking <bookingRef> [--dry-run]`** — the same add call a confirmed booking makes (host admin + guest). Not a backfill: no once-per-event record, no `--force`.
- **Chat notifications deliberately unchanged** (`chat-message-notify.ts` / `chat-tag-notify.ts`): JetzyChat calls our notify once per member per message, so a full room means one email per booked guest per message. Revisit before enabling on big events.

## Discussion chat analytics (IMPLEMENTED 2026-11-26)
- **Use `src/lib/discussion-events.ts`** — `discussion_link_visit` (page opened with `?view=discussion`, `metadata.via` `qr` | `link`), `chat_open` (opened on purpose, once per page visit, trigger `click` | `link`), `chat_link_shared` (Share Chat), `chat_qr_opened` (chat QR). Written from `HostedEvents.tsx` through the existing `trackEventInteraction`; added to `validTypes` AND the `EventInteraction` enum (missing from the enum = silently dropped, the `checkout_submit` bug). Never under `?preview=1`.
- **The chat QR now encodes `?view=discussion&via=qr`** so scans are told apart from shared links. QRs already printed carry no `via` and count as `link`.
- **The auto-expand when the chat has messages (`onHasMessages`) is deliberately NOT a `chat_open`** — it fires for every signed-in visitor of a chat with messages.
- Counted in `api/analytics/event-windows.ts` (sessions, except shares = rows): "Discussion Link Visits", "Discussion QR Visits", "Chat Opened", "Chat Link Shared" (= copies + QR opens) → Performance snapshot rows on the event's Analytics, `hideWhenEmpty`, in the CSV. History starts at deploy. Messages sent inside the chat are JetzyChat's and not counted.

## Custom questions per ticket (IMPLEMENTED 2026-11-26)
- **`event.questions[].ticketIds`** (ticket `_id` strings, NO default — `customQuestionSchema` `default: undefined`). **Absent/empty = asked for EVERY ticket** (all existing questions). A list → asked (and required) only when ANY selected ticket is on it. All its tickets deleted → asked for NOTHING, never widened; the host's row says so.
- **Use `src/lib/question-ticket-scope.ts`** (pure) — `questionsForSelection`, `questionAppliesToSelection`, `answersForQuestions`, `liveQuestionTicketIds`, `resolveQuestionTicketIds`. Thin wrappers over `referral-ticket-scope.ts`: the same rule as a referral code's `ticketIds`. Never re-derive.
- Host: Manage Event → Custom Questions → "Ask this for: All tickets / Specific tickets" (checkbox per ticket). "All tickets" is stored as NO `ticketIds`. `update-questions.ts` resolves each list against the event's tickets (400 on a new list matching none; an unchanged stale list is kept so saving other questions still works).
- Buyer: `EventCheckoutModel` uses `visibleQuestions` for the step, the button label, the required check and the render, and sends only answers to visible questions. Server: `api/checkout/index.ts` + `free-events.ts` require only `questionsForSelection(event.questions, ticket ids)` and drop other answers before storing / Stripe metadata.
- `clone.ts` re-points scoped questions at the clone's ticket ids BY POSITION (new `_id`s). Guest detail modal lists only questions asked for that booking's tickets, plus any it answered. Premium applications share `ICustomQuestion` and never set the field.
- Mobile contract: `BOOKING_FLOW.md` §5.1 step 7 + changelog.

## Bid tickets — "name your price" (IMPLEMENTED 2026-11-26, v2 2026-11-27)
- **v2 (CEO, 2026-11-27): bidding is an OPTION ON A NORMAL TICKET, not a kind of ticket.** The host turns on "Let guests bid on this ticket" under the price and sets ONE **suggested bid** — no minimum, no maximum (v1's `bidMin`/`bidMax` are no longer written or read; stored rows keep them, ignored). The guest sees the NORMAL price and, under it, "Or name your price · suggested $X"; choosing it shows the bid box. A **bid ALWAYS goes to approval** (card held for the bid, charged on approve, released on reject, ~7-day expiry) whatever the ticket's approval setting; buying at the normal price follows the ticket's own setting. Every bid shows `BID_APPROVAL_NOTICE` ("Bids need host approval — bids that are too low may not be approved.") on the card and in the checkout modal.
- **Use `src/lib/ticket-bid.ts`** (pure) — `isBidTicket` (the TICKET takes bids), **`isBidOrderRow`** (the ORDER ROW is a bid — the only thing that decides a bid), `bidRange` (`{ min: 0.50, max: 999,999.99, suggested }` — Stripe's bounds), `bidSuggestedProblem`, `validateBidAmount`, `clampBid`, `bookingUnitPrice`, `ticketBidFields` (`{ pricingMode, bidSuggested }`), `BID_APPROVAL_NOTICE`, `BID_MIN_FLOOR`, `BID_MAX`, `BID_STEP`. Never re-derive.
- **Ticket fields `pricingMode: "bid"` + `bidSuggested`**, NO defaults (absent = takes no bids). **`price` is the NORMAL price** (v1 mirrored the suggested price — existing v1 tickets keep that as their normal price, and keep the `requireApproval: true` v1 forced, which the host can now switch off). On every write (`resolveTickets`, `create.ts`) a ticket that takes bids sells **no membership**; approval is NOT forced on the ticket. Zod `superRefine` with `bidSuggestedProblem` in create/update/tickets (`bidMin`/`bidMax` still accepted, ignored). Preserve-on-omit; `pricingMode: "fixed"` turns bidding off. `clone.ts` copies via `ticketBidFields`.
- **Host UI** — `TicketEditorModal`: Price always shown; switch "Let guests bid on this ticket" + "Suggested bid (USD)"; approval switch unlocked (it governs normal purchases); Membership section hidden while bids are on.
- **Guest UI** — `EventTicketsComponent`: normal price on the card; the "Or name your price" / "Pay the normal price instead" link toggles `bidMode` (single ticket; a card click always means the normal price and clears it). Bid mode (opens ABOVE the description): "Name your price" + "Suggested $X", −/+ in **$5** steps (`BID_BUTTON_STEP`), and the typed amount box — **no slider** (removed 2026-11-28, CEO: the box is enough); over $999,999.99 (Stripe's largest charge, `BID_MAX`) shows `BID_TOO_HIGH_MESSAGE` like a too-low bid, never cut down quietly (`draftProblem`); the notice, no quantity stepper, CTA "Place bid"; the redux row carries `pricingMode: "bid"`, `bidAmount`, `price = bid`, `quantity: 1` and **`requireApproval: true`** (the modal's approval copy reads the row's flag). Out of bid mode the ticket is an ordinary ticket.
- **Server — `api/checkout/index.ts`**: every ticket must match a STORED ticket by id AND `priceId`, `requireApproval` re-read from the stored ticket. **A bid = `isBidOrderRow(row)`**; the stored ticket must take bids (else 400); alone, quantity 1, no referral, `validateBidAmount` → `price_data { unit_amount: bid, product: <stored price's product> }`, approval forced, metadata `bidAmount`. A normal row on a ticket that takes bids is an ordinary order. `free-events.ts` and `waiting-list/add.ts` refuse BID ROWS only.
- **Booking `bidAmount`** (Number, no default) written by `checkout-fulfillment.ts` — only on bid orders. **Readers use `bookingUnitPrice`**: `approve.ts` email rows, `BookingDetailModal`, `cancel.ts` email rows; `describePriceChange` returns null for a bid. Approve / reject / expiry unchanged.
- **Approvals tab**: "Bid $X" under the ticket; "Sort: Soonest expiring / Highest bid" when any pending request is a bid.
- **Sealed**: public `totals`/`availability` are counts; `participants` returns names/emails only — no amount leaves to a non-host.
- **Edit on every ticket card (CEO, 2026-11-27)** — `EventTicketsComponent` `onEditTicket` → `HostedEvents.openTicketEditor(ticketId)`: admin OR host (`canManage`, so not under `?preview=1`). Opens `TicketEditorModal` on that ticket WITHOUT entering the inline tickets section; its Save goes straight to the tickets PATCH (`patchTickets`, shared with the inline editor's Save; list from `seedDraftTickets`) and reloads props. The dialog stays open on failure.
- **The ADMIN INBOX is emailed about EVERY bid (CEO, 2026-11-27)** — `notifyApprovalRequest({ bid })` from `checkout-fulfillment.ts`, with `resolveBidNotice(booking, event)` (`booking-notify.ts`). Admin-owned event → one notice to the admin inbox; host-owned → the host's notice as before AND an admin-inbox copy (the one exception to "host events drop the Jetzy copy"). Same `sendAdminApprovalNotice` template with a `bid` param: subject `[New Bid] $X — Name — Event`, or **`[Bid Raised] $A → $B`** when the same guest (email, case-insensitive) already has a PENDING bid on that ticket at a lower amount — a guest raises a bid by placing another, and the earlier one stays its own request + hold, which the email says. Lines: Bid, Suggested bid, Normal price, Previous bid. Non-bid approval notices are unchanged.
- **BID ONLY (2026-11-27)** — bids on and no normal price (`price` empty / 0, stored as "0.00"): **`isBidOnlyTicket`**. The card shows **"Bid"** where the price sits (+ "Suggested $X" under it when `bidSuggested` is set), no separate Bid button, tapping the card opens/closes the bid box (`chooseBid(id, false)` deselects it), no "Pay the normal price" link, Approval pill always. **Every endpoint refuses a normal order on it with `BID_ONLY_REFUSAL`** — `api/checkout` (stored-ticket loop), `free-events.ts` (before `resolveOrder`; this was the loophole — a $0 normal order booked it free) and `waiting-list/add.ts` (an approved entry would be free). Editor: orange "Bid only: guests can only place a bid."; the inline tickets list reads "Bid only · suggested $X".
- **Suggested bid is OPTIONAL + can be hidden (2026-11-28)** — `bidSuggested` optional (editor "— optional", no pre-fill; blank saves as `null`, which CLEARS: three-valued wire like `quantity`, honoured by `resolveTickets`, the HostedEvents PATCH and manage's `mapDraftTicket`). New `bidShowSuggested` (Boolean, NO default, absent = show, preserve-on-omit) — editor switch "Show suggested price to guests", only once a suggestion is entered; admins and hosts. **A hidden suggestion never reaches a guest**: use `bidSuggestedVisible` for any label, `bidStartAmount` (visible suggestion → normal price → null = EMPTY box) for where the bid starts, `bidSliderReference` (price / visible suggestion; null → $1–$100) for the slider. `bidSuggestedValue` = stored value regardless of visibility (admin emails, the host's inline list "(hidden)"). Empty bid: placeholder "Enter your bid", "—" in the price spot, `+` starts at $5, `showCheckoutForm` stops with "Enter your bid". **A typed bid under $0.50 is an ERROR, never raised quietly** (`draftTooLow`): red outline + `BID_TOO_LOW_MESSAGE` ("Bids start at $0.50 — please enter $0.50 or more.", also what `validateBidAmount` returns — never mention Stripe), Place bid blocked. A valid typed amount updates the bid on every keystroke (`typeBid`), so the card price and the total follow.
- **Hidden suggestion is stripped SERVER-SIDE too (2026-12-17)** — before this the UI hid it but the raw `bidSuggested` still shipped in the event page props (`[slug].tsx` `eventData`) and the public APIs, readable in View Source / DevTools. Now `withGuestSafeTickets(event)` / `guestSafeTicket(t)` (`src/lib/ticket-bid.ts`, pure) drop `bidSuggested` from every ticket with `bidShowSuggested === false` for anyone who is not `canManageEvent` (owner, co-host, admin): `[slug].tsx` props, `GET /api/events/[eventId]`, `/api/events` (public listing), `/api/events/list` — per event — and always in `/api/bookings/mine`. Any NEW route that returns `tickets` to a guest must go through `withGuestSafeTickets`. `/api/events`, `/api/events/list` and `/api/events/[eventId]` are now GET-only (405).
- **Bid limits (2026-11-28)** — **minimum bid $2** (`BID_MIN_FLOOR = 2`, Stripe's own floor is $0.50; a suggested bid must clear it too, and a stored suggestion under $2 now reads as none). **At most 5 bids per person per TICKET** (`BID_LIMIT_PER_TICKET`), every bid counting whatever its outcome — `countBidsOnTicket` (`src/lib/bid-limit.ts`, server only: `Bookings` by eventId + `tickets.ticketId` + case-insensitive `customerEmail` + `bidAmount` set, no status filter, never throws → 0) checked in `api/checkout`'s bid branch against the checkout email; refusal `BID_LIMIT_MESSAGE`. Same accepted race as `PREMIUM_TICKET_LIMIT_PER_EVENT`. **Every bid refusal returns `data.bidRefused: true`**; `CreateCheckoutSessionThunk` RESOLVES it (like `needsVerification`) and `EventCheckoutModel` shows "Couldn't place your bid" + the server's sentence instead of the generic "something went wrong" toast. Bid box adds "Up to 5 bids per person on this ticket."
- **Mobile**: `TICKET_SCHEMA.md` Revision 8 §15 + `BOOKING_FLOW.md` changelog — the app may now sell a ticket that takes bids at its normal `price`; it just shouldn't offer bidding until it supports it. Restart the dev server after this change.

## Blast gaps still open (NOT addressed 2026-09-23)
Deliberately out of scope; all pre-existing, none introduced by the identity work.
- ~~No unsubscribe link anywhere on a blast~~ — **DONE 2026-11-25**, SendGrid ASM group, see "Email footer + Unsubscribe".
- **`emailBounced` is recorded on the user and never read before sending**, so a dead address is re-mailed on every blast. All hosts share ONE sending domain, so one host's stale list degrades delivery for ticket confirmations and password resets too.
- **No rate limit on `send-blast.ts`** at all, while `src/lib/rate-limit.ts` is the house pattern.
- **`subject` / `message` are interpolated into the HTML unescaped.** Still true at send time; the preview modal sandboxes its iframe because of it.
- **One SendGrid call per recipient, all concurrent, no chunking** — a 2,000-guest event opens 2,000 simultaneous connections in one serverless invocation.
- **`targetType: "all"` ignores `status`** and mails cancelled, failed and refunded bookings; neither branch filters `isDeleted`.
- ~~`send-invites.ts` has the same bare-string `from`, no `replyTo`, and uses `Promise.all`~~ — `from` and `allSettled` fixed 2026-10-16 (guest import); still no `replyTo`.

# Feature: Blast attachments + preview

## Images on a blast, and a preview before it goes (IMPLEMENTED 2026-10-02)

**Why.** The CEO needed a map image sent to one event's guests. `/api/send-blast` could not carry a file,
so it went out through a one-off script — which left it **absent from the Blasts history**, its bounces
unattributed, and nobody able to see the email before guests did.

- **Use `src/lib/blast-template.ts`** — `buildBlastHtml`, `personalizeBlastHtml`, `blastFallbackName`. The
  template used to be two inline literals in `send-blast.ts`, so the only way to see a blast was to receive
  one. It is **pure and client-safe** (no mongoose, no sendgrid, no server-only `process.env` reads) because
  the preview imports it into the browser bundle; the base url and `footerContact` are passed IN. The API and
  the preview modal both call it, so what the host is shown and what the guest receives cannot drift.
  **Verified byte-identical** to the old output for both `emailType`s and all three personalization paths.
- **Use `src/lib/blast-attachments.ts`** (pure: constants, `blastAttachmentRefusal`, `blastImageContentId`,
  `formatBytes`) and **`blast-attachments-server.ts`** (`fetchBlastAttachments`). Same pure/server split, same
  reason, as `invite-trial.ts` vs `signup-trial.ts`.
- **IMAGES ONLY. Video is excluded by decision, not omission.** `send-blast.ts` issues one SendGrid call per
  recipient with **no chunking**, so every megabyte attached is multiplied by the guest list. Ceilings:
  **5 images, 5MB each, 10MB total** — base64 inflates ~33% and SendGrid hard-limits a message at 30MB.
  These are the **first file-size checks in this codebase**: `uploadFile` has never had any, and
  `MediaUploadSection` relies on the `accept` attribute, which is a file-picker filter that drag-and-drop
  walks straight past. The refusal is shared by the picker and the API so the two cannot disagree.
- **Attachments are fetched ONCE**, before the recipient loop, and the same base64 array is handed to every
  send. The size is **re-measured from what arrives**, never trusted from the request body.
- **An unfetchable image is SKIPPED, not fatal.** Refusing to send a written blast because one picture 404'd
  is a worse outcome for the host than an email that goes out with two images instead of three; the skip is
  reported back in `skippedAttachments` so they are told.
- **`disposition: "inline"` + `cid:`, not a remote `<img src>`.** Gmail blocks remote images until the reader
  clicks "Display images below", and the whole point of attaching a map is that it is seen without that step.
  The same bytes still ride as a real attachment, so the file is downloadable too.
- **`Blasts.attachments` has NO DEFAULT** and is written only when non-empty — absent means a blast sent before
  attachments existed, which is not the same as one deliberately sent with none. Same rule as `sentFromName`.
  **Restart the dev server after editing `blast.ts`** — the cached compiled model silently drops new fields.
- **`doResend` carries the stored attachments forward.** Without it a resend silently drops the pictures and
  the confirmation gives the host no way to tell.
- **The preview renders into a SANDBOXED iframe (`sandbox=""`), never `dangerouslySetInnerHTML`.** `subject`
  and `message` are interpolated unescaped (pre-existing, and hosts rely on it for small markup), so inline
  rendering would execute host-typed script inside the console's own origin with an admin session present.
- **The preview swaps `cid:` for the CDN url** — the one reference a browser can render — and says on screen
  that the greeting shows the host's own name and that the footer is added at send time. Approximations are
  stated, never faked silently.
- **`testTo` sends ONE email, to an address the host TYPES, and writes NO `Blasts` record.** A rehearsal
  nobody else saw does not belong in a history of what guests received, and writing one would inflate every
  count on the tab.
- **The address was originally locked to the session email; that was relaxed 2026-10-05.** The person
  operating the console is often not the person who has to approve the email, and forwarding a test by hand
  changes the headers and the rendering, which defeats the point of it. **What replaces the equality check:**
  a session is still required, the caller must still be admin-or-owner (a stranger cannot reach the route at
  all — the difference between this and the unauthenticated `premium/send-code`), and a per-ACCOUNT rate
  limit via `isRateLimited` keyed `blast-test:${userId}` — **10 per 10 minutes**. Keyed on the account, not
  the IP, so hosts in one office don't eat each other's allowance.
- **Use `src/lib/blast-test-send.ts`** (`normalizeTestAddress`, pure/client-safe) — the field and the route
  run the identical check, the route being the authority. It trims the ends, then **refuses** rather than
  repairs: control characters (`\r`/`\n`/`\0` — the header-injection shape; an address that arrived mangled
  is one the host should look at), inner whitespace, and `,`/`;` (they tried to enter several, and silently
  mailing the first would let them believe both were tested). Format via `zod.string().email()`, matching
  `premium/send-code.ts`. Lowercased for sending — this codebase is repeatedly bitten by mixed-case
  addresses (`Bookings.customerEmail` has no `lowercase: true`). **One address per test, by decision.**
- **`subject` and `message` are trimmed at the ENDS only** (`blastSubject` / `blastMessage`). A pasted subject
- **The Edit dialog carries the picker too** (2026-10-07). It showed subject + message only, so a host edited, was asked "Send again?", and resent images they could not see or change. `openEdit` seeds `b.attachments || []` (no default on the field), the PATCH route accepts `attachments` and **re-checks it with the same `blastAttachmentRefusal`** the send path uses, and `doResend` sends the EDITED set — `blast.attachments` is the pre-edit list, so removing an image and resending would have sent it anyway. Omitted = unchanged; `[]` = the host removed them all. Editing a sent blast rewrites what the history says was sent — already true of subject/message, and attachments now follow the same rule rather than a different one.
- **Two modes per file: `attach` or `link`** (2026-10-07). **Use `attachmentMode(file)`** from `blast-attachments.ts` — **absent reads as `attach`**, because every blast sent before this carried real attachments. Never read `.mode` raw.
- **attach** = downloaded, base64’d and put in EVERY message (images only, 5 max, 5MB each, 10MB total — unchanged, and those numbers exist because `send-blast.ts` sends one message per recipient with no chunking). **link** = nothing carried; the email holds an anchor to the S3 url `uploadFile` already produced. 10 links, 50MB each.
- **The two budgets are SEPARATE.** A 40MB linked PDF must not eat the 10MB that exists to keep messages small, so `blastAttachmentRefusal` judges the attach caps only against attach-mode entries.
- **`fetchBlastAttachments` filters to attach-mode BEFORE it fetches.** A linked file is never downloaded, never base64’d, never in a message — that is the whole point of the mode.
- **Links are anchors, never `<img src>`.** A remote image is blocked by Gmail until the reader clicks “Display images below”; a link never is. This is also why small images still attach rather than linking — the picnic map has to show without a click.
- **The cid index counts ATTACHED files only**, matching `fetchBlastAttachments`. Indexing the whole list points `blast-image-2` at the wrong file the moment one entry is a link — the preview had to be fixed for this too.
- **`BLAST_BLOCKED_EXTENSIONS` is matched on the EXTENSION, not the MIME type**, and applies in BOTH modes. The browser’s reported type is whatever the OS guessed; the extension is what the recipient’s machine acts on. Covers `.exe`/`.bat`/`.sh`/`.js`, and `.html`/`.svg` (they render as script when opened from a link).
- **A linked file is PUBLIC and PERMANENT** — unsigned S3, no login, same as every event image. An attachment only exists in the recipients’ inboxes, so moving a file to Link changes who can reach it. The picker says so.
- **The auto greeting is a toggle** (2026-10-07). `buildBlastHtml({ greetByName })`, **default true** — every blast before the toggle greeted, and `Blasts.greetByName` has NO DEFAULT, so absent reads as `!== false`. The host turns it off when their own message already opens with a greeting; otherwise the guest reads “Hi Sarah,” then “Hi everyone!” one line later. Off omits the whole `<p>`, not an empty one.
- **The links block is headed “Download” / “Downloads”, not “Attached file”** — nothing in it is attached, and a guest reading “attached” looks for a paperclip that is not there.
- **A successful send names the number** (“Sent to 9 people.”). It said “Blast sent successfully”, and the Advanced modal showed a title with **no description at all**, so a host learned nothing about reach.
- **Status is MULTI-SELECT** (2026-10-08). **Use `src/lib/blast-status.ts`** (`parseBlastStatuses`, `serializeBlastStatuses`, `blastStatusIsAll`, `nextBlastStatusSelection`, `describeBlastStatuses`) — never read `status` raw. One selection has THREE shapes: an array from the checkboxes, a bare string from every pre-multi caller, and a comma-joined string once stored.
- **"Event Availability" was WITHDRAWN from the composer** (2026-10-09). The Email Type dropdown is gone — one layout left means nothing to choose. `emailType: "custom"` is still sent and still stored, so the wire format and the blast record are unchanged.
- **The template branch, the schema enum and `BlastEmailType` all STAY.** Records in the database carry `emailType: "availability"`; dropping the enum value would fail validation on any future write to one of those rows, and **resend reads `blast.emailType` off the stored record** — keeping the branch means an old availability blast resends as the email it originally was, not silently as a different one.
- **BEFORE RESTORING THE OPTION, FIX `send-blast.ts`'s `bookingRef` substitution.** It reads `targetType === 'bookings' && 'bookingRef' in person`, keying on what was SELECTED rather than on what the recipient HAS. An absent `bookingRef` makes `personalizeBlastHtml` strip the entire Cancel Booking block — correct for an invitation, wrong for a booking under Target = All, where the guest was told the event is full and asked to cancel with no button to do it with. The fix is `person?.bookingRef || undefined`; it was deliberately NOT applied, since changing live send behaviour for a withdrawn layout is motion without purpose.
- **`Blasts.status` stays a `String`, no migration.** A single selection serialises to the bare string it always was, so existing records, the mobile app and the admin portal are undisturbed. The query is `{ $in: [...] }` unless the selection contains `all`.
- **"All" is exclusive and is the fallback** — ticking it clears the rest, ticking a status clears it, and unticking everything returns to All. A blast addressed to nobody is a 404 the host cannot act on.
- **The body is the SAME `RichTextEditor` as the event description**, in all three composers (quick box, Advanced modal, Edit dialog). One of them staying a textarea would flatten formatting written in another.
- **The message wrapper had to become a `<div>`.** It was `<p style=…>${message}</p>`, and Quill emits block elements (`<p>`, `<ul>`, `<h1>`, `<blockquote>`) which a `<p>` cannot legally contain — every client auto-closes it, losing the font-size/colour/line-height from the second block onward. Both template bodies.
- **`message.trim()` is NOT an emptiness check for HTML** — Quill's empty state is `<p><br></p>`, which is truthy. All three guards use `stripHtml(message).trim()`, and the history row renders `stripHtml(b.message)` or it would show raw tags.
- **The toolbar deliberately has no align/indent buttons.** Quill writes alignment as `class="ql-align-center"`, which no email client resolves without a stylesheet. Adding one means solving that first — today nothing emits those classes, so no class-to-inline transform is needed.
- The toolbar's image button inserts a **remote `<img>`**, which Gmail blocks until the reader allows images — unlike the `cid:` attachments. Not a blocker; it is simply the one formatting feature that may not display.
- **Images appear in the body AND in Gmail’s attachment strip, and that is unavoidable.** `disposition: "inline"` is what makes a `cid:` image render in the body; Gmail then also lists it as a file. Not a bug, and there is no way to have one without the other.
- **The uploader validates the folder and NOTHING else** (probed): a PDF, an mp4, a CSV, a bare `.exe` and a 60MB blob were all accepted. Every limit is ours; there is no backend check to fall back on.
  routinely carries a trailing newline, which lands in the `<h1>` AND in the SendGrid `subject` header. Inner
  whitespace is left exactly as typed — hosts separate paragraphs with blank lines and collapsing them would
  silently rewrite their copy.
- **The "No people found" 404 is skipped for a test send** — the point is to rehearse BEFORE anyone has
  booked, which is exactly when that query legitimately returns nothing.
- **Known limit:** the pending-admin-approval gate still runs before the test branch, so a host cannot test-send
  on an unapproved event. The preview modal itself still renders, and such an event cannot be blasted anyway.
- Both composers carry it — the inline "Send to all" box and the Advanced options modal. Send is disabled
  while an upload is in flight (urls the server could not yet fetch).
- New: `src/components/console/BlastAttachmentPicker.tsx` (deliberately **not** `MediaUploadSection`, which is
  built around the event's images/videos split and `mediaOrder`) and `BlastPreviewModal.tsx`.
# Uploads

## The uploader takes only TWO folders (recorded 2026-10-07)
- **`uploadFile(file, { folder })` accepts `"posts"` and `"photos"`. Nothing else.** The allowlist is enforced SERVER-SIDE at `prod-api.jetzy.com/api/v1/uploader/multiple` and we cannot read it; anything outside comes back `{"message":"Invalid Folder","status":false,"code":500}` — a hard 500 in front of whoever was uploading.
- **`UploadOptions.folder` was `string`**, so an invented name compiled cleanly and failed only in production. It is **`UploadFolder` now** (`src/services/upload.service.ts`), so a bad folder is a `tsc` error. That is the actual fix — the two bugs below were each one word.
- **`"blasts"` broke blast attachments outright** (QA, 2026-10-07): no host could attach an image at all. **`"events"` in `RichTextEditor.tsx` was broken too, silently** — its catch swallows the error, so inserting an inline image into an event description did nothing and said nothing. Pre-existing, found by the same probe, fixed in the same pass.
- **Verified empirically, one upload per candidate** — not read from backend source. `posts` ✅, `photos` ✅, `blasts` ❌, `events` ❌, `attachments` ❌. **Adding a folder means probing for it first, never guessing.**
- The folder is only an S3 key prefix (`.../posts/2026/10/06/<id>`); nothing reads it back, so moving a feature between valid folders needs no migration.
- `src/lib/edgestore.ts` (legacy shim, still used by the discussion composer) posts to the same endpoint and is under the same rule.
# Feature: Partial approval + approvals capacity visibility

## Approvals: seats left, ticket names, and partial approval (IMPLEMENTED 2026-09-24)

**The problem.** Ticket capacity 3, approval required. Two guests each request 2. Both submit —
**a PENDING request holds no seat**, by design, so a host can collect more requests than they
have seats. The host approves the first 2, then the second is refused with "1 left". The refusal
is CORRECT (2 people don't fit in 1 chair); the failure was that the host's only remaining button
was Reject — losing a guest who'd have taken the one free seat, and leaving a card hold idle
until it expired. Nothing in the tab warned them either.

- **Use `src/lib/booking-approval.ts`** — pure/client-safe, imported by BOTH `api/bookings/approve.ts`
  and `ApprovalRequests.tsx` so the button offered and the rule enforced cannot disagree.
  `approvalFit`, `partialApprovalRefusal`, `buildPartialSelection`, `bookingTicketCount`,
  `bookingTicketTypeCount`. Only the TYPE comes from `ticket-availability` (server only).
- **`approvalFit` composes BOTH limits** — the ticket's own remaining and the event-wide ceiling,
  smaller wins, same rule as the guest-facing stepper. Rows on unlimited tickets are added back
  into `seatable` after the per-ticket pass, or a mixed booking under-reports. **No availability
  loaded reads as unlimited** — the server re-checks before anything is seated, so the worst case
  is a refusal the host can act on, never an oversell.

### Partial approval
- **`POST /api/bookings/approve` takes an optional `tickets: [{ticketId, quantity}]`** — a REDUCED
  selection. Absent = approve as requested (every ordinary approval). It may only ever SHRINK:
  same ticket id set, each row `<=` stored, total `>= 1` and `<` the original.
- **The server allows any VALID reduction, not only one capacity forces.** Gating on "must not
  fit" server-side would be a race — another approval could free a seat between the host seeing
  the button and pressing it, and the request would fail for a reason they can't act on. The UI
  decides when to OFFER; the server decides what is legal.
- **One hard refusal, about money, not policy** (`partialApprovalRefusal`):
  - **More than one ticket type.** A booking stores NO per-ticket price, so partial capture scales
    the held amount proportionally — exact under any discount, but only when every ticket costs
    the same. Single-select checkout guarantees one type; a mobile-posted order does not, so this
    fails closed.
  - ~~The ticket sells a membership~~ — no longer refused (2026-10-14): a membership is sold once per
    order, and `approvalCaptureCents` charges it in full while scaling only the ticket part.
- **Capture math:** `amount_to_capture = round(ticketPortion × approved / requested × 100)`, where
  `ticketPortion = payment.amount − releasedAmount`. It COMPOSES with the existing membership
  release — both reasons to capture less apply at once. **Not a refund:** capturing under the
  authorization makes Stripe release the difference at no cost.
- **`subTotal`, `discountAmount` and `total` are scaled by the same ratio.** Leaving `subTotal` at
  the 2-ticket figure while `total` reflects 1 would put a receipt in front of the guest whose
  lines don't add up. (Contrast the host-side quantity edit, which deliberately does NOT rewrite
  money — there no money moved; here a smaller amount is actually captured.)
- Audit reuses `ticketsEditedAt` / `ticketsEditedBy` / `ticketsEditHistory` from the booking-edit
  feature — one history shape, not two.
- **The guest is told.** `sendTicketConfirmation` takes `partialApproval: { requested, confirmed }`
  and renders an amber block: asked for 2, room for 1, not charged for the other, hold released.
  **Known limit:** the five hardcoded per-event templates early-return before that block, so on
  those events a partial approval sends the hardcoded body with no note.

### UI — `src/components/console/ApprovalRequests.tsx`
- **"Spots left" strip** above the pending table, from the existing public
  `GET /api/events/[eventId]/availability` — the same endpoint the event page uses, so host and
  guest can never see different numbers. **Rendered only for tickets that carry a limit**, so an
  unlimited event shows nothing new. It also states, once, that requests don't hold a spot.
- **`["event-availability", eventId]` must be invalidated in `act()`** alongside the bookings
  query, or the counts and badges show the state from before the approval.
- **Ticket NAMES on pending rows and in the processed list.** `ticketBreakdown` already existed
  but was dialog-only; the Tickets column showed a bare integer, so a host running VIP and General
  couldn't tell what they were approving. Processed had no ticket information at all.
- **A "Needs 2, 1 left" badge** on any row that doesn't fit.
- **In the dialog, the plain Approve is NOT rendered when the request doesn't fit** — it could
  only be refused. Either "Approve 1 of 2", or the reason it can't be split with Reject as the
  only route.

### Deliberately NOT done
- **No guest accept/decline round trip.** The host's decision is final and the email says so. A
  partial approval can split a couple; the dialog makes it an explicit, one-off host action rather
  than anything automatic.
- Partial approval is never offered when the request fits.
- **The city list flips ABOVE the field when the keyboard leaves no room** (2026-09-23): the field sits near the bottom of the dialog, so on a phone the list was drawn behind the on-screen keyboard. Measured from **`window.visualViewport.height`** (the only one that shrinks for the keyboard — `innerHeight` does not on iOS), re-measured on its `resize`/`scroll` and 300ms after focus, since the keyboard appears after focus. The list is also scrolled into view whenever it opens.

# Feature: Guests tab approvals, time dialog, banner media (2026-09-29)

## Guests tab does approvals, and says who was invited (IMPLEMENTED 2026-09-29)

**Two different `GuestsList` components exist and only one was touched.** The console one
(`manage.tsx`, Guests tab) merges invitations and bookings; the event-page accordion
(`HostedEvents.tsx`) reads `api/events/guests.ts`, which is `status: 'accepted'` only and
cannot see a booking at all. This work is the console one.

- **Use `src/lib/guest-rows.ts` (`buildGuestRows`)** — one row per PERSON. Never re-derive the
  join inline. `eventinvitations` and `bookings` share **no key but the email string**, and
  `Bookings.customerEmail` has no `lowercase: true`, so both sides are lowercased or the same
  person renders as two guests — one "invited", one "booked". That was the bug.
- **A row holds ALL of a person's bookings, not one.** The old `bookingByEmail` kept a single
  booking per address ("prefer a non-cancelled one"), so somebody with a confirmed booking AND
  a pending request showed only one of them — unusable once the row carries an Approve button.
  `primaryBooking` drives the descriptive columns; `pendingBookings` drives the actions.
- **Deleted bookings are excluded.** `/api/get-bookings` does not filter `isDeleted`, unlike
  `bookings/mine`. They were previously listed as guests and counted into ticket stats.
- **Duplicate invitations resolve by PRECEDENCE, not recency** (`accepted > declined >
  pending`, newest breaks ties). There is no unique index on `(eventId, email)` and
  `send-invites.ts` creates unconditionally, so re-inviting writes a second `pending` row;
  newest-wins would reset an accepted invite to "Invited" and tell the host their guest never
  replied. `duplicateInvitationCount` surfaces the rest rather than hiding them.
- **"Accepted — no ticket" is its own state.** `guests/invite/accept.tsx` flips an invitation
  to `accepted` and creates NO booking; the cell used to fall back to "Purchased", reporting a
  sale that never happened.
- **Approval machinery is SHARED, never copied** — `src/components/console/approvals/`:
  `useBookingApprovals` (the `["event-availability"]` query, `fitFor`, `priorConfirmedFor`,
  and `act()` with all three cache invalidations), `ApprovalDialogs` (approve + reject, incl.
  partial approval and the money itemisation), `ApprovalActions` (the button pair and its
  expired/retry rules), `expiringSoonBookings`. `ApprovalRequests.tsx` went 782 -> ~390 lines
  and now contains no `axios.post("/api/bookings/...")` and no `AlertDialog`. **Both tabs mount
  the same modules**, so the button offered and the rule enforced cannot disagree.
- `bookings` is passed INTO the hook rather than fetched by it, so both mounts keep sharing the
  one `["event-bookings", eventId]` cache entry and nothing fetches twice.
- **Row actions are gated on `row.pendingBookings.length > 0`, deliberately NOT on
  `eventHasAnyApprovalTicket`.** A host who switches a ticket's `requireApproval` off still has
  live card holds to resolve; gating on the current flag would strand them with no button.
- **Delete is no longer a second way to decline.** It is hidden on a row with a pending
  booking (Reject is the route) and reads **"Remove invite"** when there is no booking at all.
- `handleDeleteGuest` now also invalidates `["event-availability", eventId]` — deleting a
  confirmed booking frees a seat, and the Approvals counts were going stale.
- Chips **All / Needs approval / Booked / Invited only / Cancelled**, counted over the
  UNFILTERED set, composing with the search box and the ticket-type Select. Search now also
  matches `bookingRef`.
- **CSV is ONE LINE PER BOOKING** (plus one per invitation-only person), with Guest Type,
  Booking Ref, Payment Status and Hold Expires. The table is one line per person because that
  is who the host is looking at; two card holds on one address are two amounts, not one.
- **`/api/guests-list.ts` had NO AUTH AT ALL** — any eventId returned every invited person's
  name and email. Now admin-or-owner. **Its response must stay a BARE ARRAY**: the consumer
  reads `res.data || []`, so moving it to `sendResponse`'s `{data}` wrapper would silently
  empty the tab with no type error.

### Still open (not addressed)
- `HostedEvents.tsx` sends invites with `eventLink: shareUrl`, bypassing
  `/events/[eventId]/guests/invite`, so those invitations can never reach `accepted` — and
  `api/events/guests.ts` filters to `accepted`, leaving the event-page Guests accordion
  permanently empty for them. The console Guests tab is unaffected (it reads all statuses).
- `invite-jetzy-user.ts` writes no `EventInvitation` row, so Jetzy-app invitees are invisible
  to every Guests surface.
- `guests/invite/accept.tsx`, `decline.tsx` and `guests/find-by-email.tsx` are still
  unauthenticated.

## Time picker is a dialog (IMPLEMENTED 2026-09-29)

- **All nine call sites go through one component**, `src/components/form/TimePicker.tsx`
  (create + manage + `HostedEvents` inline editor, each with start / end / date-poll option).
  The props contract is unchanged, so the swap touched no call site.
- Was flatpickr `noCalendar`. Two real faults: the instance was **destroyed and rebuilt on
  every parent render** (every call site passes an inline arrow to `onChange`, which was in the
  effect's dep array), and its stylesheet is imported globally with no dark-theme override, so
  it rendered light against a dark form. Now hour / minute / AM-PM snap columns plus quick
  picks, seeded from the committed value on open and scrolled into view.
- **`onChange("")` must stay reachable — that is the Clear button.** The empty string is
  load-bearing: it persists `hasStartTime: false`, i.e. a date-only event, honoured across
  ~12 display surfaces and the guest emails. A dialog whose only exit is Done would silently
  give every date-only event a midnight start.
- **Chakra `Modal`, not a hand-rolled portal.** Three call sites open it from inside an already
  open Chakra Modal (the date-poll option editors); Chakra stacks nested focus locks, a bare
  portal would be locked out by the parent.
- Minutes step by 5, and the column carries the stored minute as an extra entry when it isn't
  on a boundary — legacy and mobile-written times are not all multiples of five.
- `flatpickr` is still used by `DatePicker.tsx` and its CSS import in `_app.tsx` stays.

## Banner media: cap of 5, sound, and click-to-open (IMPLEMENTED 2026-09-29)

- **Use `src/lib/event-media-limit.ts`** (`allowedMediaCount`, `mediaLimitRefusal`).
  `EVENT_MEDIA_LIMIT = 5`, photos and videos counted **together** — separately would allow five
  of each, and the banner shows one list.
- **The cap is NON-ADMIN ONLY** (decision, 2026-09-29). Admins are uncapped; `allowedMediaCount`
  returns `null` for them.
- **Grandfathered against what is already stored.** `allowedMediaCount(isAdmin, storedCount)`
  floors the allowance at the stored count, so an event that predates the cap can be kept or
  trimmed but never grown. A flat `> 5` rejection in `update.ts` would have made every
  over-limit event unsavable — a host could not fix a title typo without deleting photos.
- Enforced in `create.ts`, `[eventId]/update.ts` and `[eventId]/details.ts` as well as in
  `media-upload-section.tsx`; the form cap is the affordance, not the rule. The `multiple` file
  input is truncated to the free slots via a `DataTransfer` (FileList is not constructible)
  rather than letting the page's upload loop put files on the CDN that the save will refuse.
- `HostedEvents` uses `hasAdminRole`, not the preview-suppressed `isAdmin` — the cap is about
  privilege, not about what the host is currently looking at.
- **Banner video still starts MUTED and there is now a sound button.** Chrome and Safari refuse
  to begin an unmuted video and render a stalled player, so `muted` is not a preference — the
  button is the user gesture that makes audio legal.
- **Only one video may carry audio at a time.** `infinite: true` makes react-slick clone
  slides, so the same file can be mounted two or three times; unmuting through a React prop
  would play the soundtrack over itself. `applyBannerAudio` mutes every banner video then
  unmutes the one inside `.slick-current`.
- **The slide handlers are scoped to `bannerRef` now.** They were
  `document.querySelectorAll('video')`, which paused album tiles, discussion videos and
  anything else on the page. `settings` moved inside the component so the handlers can see state.
- **Use `src/components/events/MediaLightbox.tsx`** for click-to-open. Video there is **not**
  muted and does not loop: it is only ever reached by a click, and that click is the gesture
  the autoplay policy requires — this is where "video with music" is true.
- **An image opens the viewer from anywhere on it; a video cannot** — its own `controls` own
  those clicks, so the Expand button beside the sound button is its way in.
- **Fullscreen is the first use of the Fullscreen API in this repo.** It falls back to
  `webkitRequestFullscreen`, then to `video.webkitEnterFullscreen()` — iPhone Safari refuses
  element fullscreen entirely and only ever fullscreens a `<video>`, so without that last
  branch the button would be dead on the device most likely to want it.
- **Escape in fullscreen belongs to the browser.** The viewer does not close on that press, or
  one keystroke would dump the viewer back to the page.
- The album lightbox in `[slug]/album/[albumId].tsx` is untouched and still has no fullscreen
  control; `MediaLightbox` is the newer pattern.


## Letterbox bars are a blurred fill of the photo, not black (IMPLEMENTED 2026-09-29)

Event banners have **no enforced upload aspect ratio**, so every frame renders the whole image
with `object-contain` and pads the rest. Those pads were flat black — on a portrait photo in a
landscape frame, two large dead slabs. CEO (2026-09-29): match what mobile does.

- **Use `src/components/events/MediaBackdrop.tsx`.** Ported from the mobile widget: deep
  ambient layer (cover, scale 1.14, heavy blur), mid bridge layer (cover, scale 1.06, lighter
  blur, 50% opacity), black tint at 8%, caller's sharp media on top. Never re-derive it inline.
- **It must be the FIRST child of the frame.** It is `position: absolute` with **no z-index**,
  so DOM order alone keeps it under the sharp media and under the overlays. Do **not** give the
  sharp media a `z-index` to "fix" stacking — `PremiumEventBadge variant="ribbon"` is
  `z-[3]` and renders BEFORE the media, so a `z-10` on the media would hide the ribbon.
- **A frame whose media is in normal flow needs `position: relative` on that media** — a static
  element paints below every positioned one, so otherwise the blurred fill covers the photo.
  Only `console/events/index.tsx` (My Events thumbnail) is like this; every other surface
  already had `absolute inset-0`.
- **The frame needs `overflow: hidden`.** The layers are scaled past the frame deliberately, so
  the blur doesn't fade out at the frame's own edge. `PromotedEvents.tsx` had `relative` but no
  `overflow` and had to gain it.
- **The backdrop clips itself** (`overflow-hidden` + `borderRadius: \inherit\` on its own
  wrapper). Safari lets a filtered child escape a rounded `overflow: hidden` ancestor, which
  shows as blur bleeding past the card corners.
- **Same URL as the sharp copy — one network fetch, served from cache.** No `next/image`
  anywhere on event media (Chakra `Image` compiles to a plain `<img>`), so there is no
  optimizer transform to pay for twice. `alt=\` plus `aria-hidden` on the wrapper keeps it
  out of the accessibility tree.
- **A video's backdrop is its FIRST FRAME, not a second playing copy** (decision, 2026-09-29) —
  the `#t=0.1` poster trick the cards already use. It stays still while the video plays;
  decoding the file twice on every card to blur it is not worth the motion.
- **Blur strength is per-surface and layer count is per-surface.** Banner gets the full two
  layers at 26px (mobile's sigma); cards get ONE layer (18px listing/bookings, 16px promoted,
  12px My Events) — the bridge layer is invisible at 110px and a listing page renders a dozen
  frames, every blurred layer being real paint cost.
- **Fit stayed `contain`, not `scale-down`.** Mobile prefers `BoxFit.scaleDown` so small images
  aren't upscaled, and its prompt allows either; `contain` was kept so no existing event's
  banner changes size. Switching is a one-word change per call site if the CEO wants it.
- Five surfaces: `HostedEvents.tsx` `renderMedia` (detail banner), `EventListingCard.tsx`
  (which also covers `CardGroup` and `ListingCardPreview`), `BookingCard.tsx`,
  `console/events/index.tsx`, `PromotedEvents.tsx`.
- **Deliberately NOT applied**: album grid tiles and both lightboxes (a full-bleed viewer on
  near-black is a different screen, and nobody complained about it), the host media-upload grid
  and album covers (already `cover`, no bars), and the discussion video players (they paint
  their bars via the element's own `backgroundColor` with no wrapper).
- **The city field must never crash the page (2026-09-29).** `react-google-autocomplete`'s `usePlacesAutocompleteService` builds its services behind `if (!google)` — a BARE identifier — so with the Maps script absent or blocked it threw `ReferenceError: google is not defined` inside an effect and Next blanked the profile form. Replaced by **`src/hooks/useCityAutocomplete.ts`**: one cached loader, every `google` access behind `typeof`, a 10s timeout, and failures reported as `status: "unavailable"` instead of thrown. Unavailable = the field accepts a **typed** city (saved with the country, no coordinates — `sync_location` is skipped) and the hint says so. **`ProfileErrorBoundary`** now wraps the form in both `ProfileGate` and `PostPurchaseProfile`: the gate is non-dismissible, so any future throw would otherwise leave a blank page with no way out. `usePlacesWidget` (event forms) guards properly and is untouched — don't swap it to the service hook.

## `eventinvitations` holds TWO shapes, and we only ever read one (FIXED 2026-09-30)

**The symptom:** a host invited people through "Invite Jetzy users", the invite arrived, and
the portal's guest lists showed nobody. Reported against TechNova Summit 2026 on staging, which
had 2 invitations and displayed 0.

**The cause.** The collection is SHARED with the Jetzy backend and the two writers store
different documents:

| Writer | Fields |
|---|---|
| ours, `send-invites.ts` | `eventId`, `email`, `name`, `status`, `invitedAt` |
| theirs, `POST /v2/events/:id/members/invite` | `event`, `recipient`, `inviteCode`, `channel`, `isUser`, `status`, `createdAt` |

Note **`event` vs `eventId`** and **`recipient` (a user id) vs `email`**. On staging **307 of 409
rows are theirs**. Both read paths queried `{ eventId }` and read `.email`, so every app-user
invite was invisible — and had been since the feature shipped. Our `invite-jetzy-user.ts`
writes no row of its own; it proxies, and the BACKEND lands the record.

- **Use `src/lib/event-invitations.ts` (`fetchEventInvitations`)** — reads both shapes, resolves
  `recipient` against `Users` AND `EventUsers`, normalises to one field set with a `source` of
  `"email" | "app"`. Never query this collection inline again: two endpoints each carrying half
  a definition is exactly what caused this.
- **RAW DRIVER for that query, deliberately.** `event` is not on our schema, and a Mongoose
  query strips unknown paths whenever `strictQuery` is on — reducing the filter to
  `$or: [{eventId}, {}]`, which returns **every invitation in the collection, for every event**.
  Mongoose 8 defaults it off; a silent catastrophic failure riding on a global default is not
  something to leave standing.
- **`status` is not our enum.** The backend writes `cancelled` (28 rows on staging), which our
  schema does not list. Typed and rendered as itself; `InvitationStatus` gained it, and
  `INVITATION_RANK` ranks it. An unrecognised value from an external writer must be readable.
- **`/api/events/guests.ts` also dropped its `status: 'accepted'` filter.** An app invite sits
  at `pending`, and an invite emailed from the event page links to the EVENT rather than the
  accept page so it can never reach `accepted` at all. Between the two, the panel showed nothing
  on most events. It now returns every invitation with its status. Measured on staging: Chicago
  Party II showed **1** guest and actually has **12 invitations, 3 accepted** — two genuinely
  accepted guests were invisible.
- The event-page panel renders name + email + a status chip + a "via app" badge, and its header
  reads "Guests (N)  M accepted" — one number covering both would have to pick a meaning.
- **Invited-only now sorts ABOVE booked** in `guest-rows.ts`. The list this replaced was built
  invitations-first; ranking them below every booking pushed them off page 1 on any busy event.

**Still not fixed, deliberately:** `HostedEvents.tsx` sends invites with `eventLink: shareUrl`,
bypassing `/events/[eventId]/guests/invite`, so those invitations can never become `accepted`.
Changing where that link points is a product decision, not a bug fix — the invitations are at
least visible now.

## Event title: 150 characters, spaces free (IMPLEMENTED 2026-09-30)

The CEO reported the title field was "restricted to too few words" and asked for at least 30 words.
Two separate defects, not one:

- **Spaces spent the budget.** The cap was a native `maxLength={100}`, so every space between words
  cost a character. A sentence-style title lost roughly a sixth of the field to the spacebar, which
  is why the field felt far shorter than the number promised.
- **100 characters is ~20 English words, not 30.** Measured on realistic titles, 30 words is ~138
  non-space characters.

The rule is now **150 characters that are not whitespace**. Freeing spaces alone would still have
fitted only ~20 words; raising the number alone would have let a single-word title run 150 characters
wide and overflow every card and preview. Together a 30-word title fits and the widest possible title
is exactly as wide as before.

- **Use `src/lib/event-title.ts`** — `EVENT_TITLE_LIMIT` (150), `EVENT_TITLE_RAW_LIMIT` (500),
  `EVENT_TITLE_LIMIT_HINT`, `eventTitleLength`, `eventTitleCounter`, `isEventTitleOverLimit`,
  `clampEventTitle`. Pure/isomorphic. Never re-derive the count inline: the limit previously lived as
  **6 literal lines across 3 files** with no shared constant, and the copies had already drifted —
  `HostedEvents` seeded its draft through `stripHtml` while the two Formik forms counted `values.name`
  raw, so one event could show different numbers on different screens.
- **`maxLength` can no longer express the rule**, so on all three surfaces it is set to
  `EVENT_TITLE_RAW_LIMIT` as a raw backstop only and `clampEventTitle` in `onChange` enforces the cap.
  Three surfaces carry it: `console/events/create.tsx`, `console/events/[eventId]/manage.tsx`,
  `components/HostedEvents.tsx` (the inline on-page editor).
- **Counting is by CODE POINT, not `.length`.** An emoji is `.length === 2`, so a UTF-16 budget charges
  it double and `slice()` can halve a surrogate pair and leave a tofu box in the saved title.
- **Trailing whitespace is never eaten.** A host at `150/150` pressing space is between words;
  swallowing that keystroke reads as a broken keyboard. Trimming happens at save
  (`buildEventPayload` now trims `name`, as it already did `slug`), never at keystroke.
- **Over-limit titles are never truncated on load.** A legacy or mobile-authored title opens intact,
  the counter reads e.g. `173/150` in orange, and it ratchets down — keepable and shortenable, never
  growable. Clamping the seeds (`manage.tsx` `initialValues`, `HostedEvents`' `startEventEdit`) would
  truncate on page load, and on manage the first autosave would persist that within two seconds.
- **`details.ts` widened 300 → 500.** It is the only server cap on `name` and the endpoint the inline
  editor posts to; 150 non-space characters with double spacing can exceed 300, which would 400 a
  title the form just accepted. `create.ts` / `update.ts` are deliberately left with **no** max — one
  there would make every longer title written by the mobile app or admin portal unsavable, the same
  grandfathering trap as `event-media-limit.ts`.
- **No `stripHtml` in the counter, unlike the description counters.** The description IS HTML; the
  title is a plain input. `/<[^>]*>/g` would eat a legitimate `"Me <3 you > you"`, and `stripHtml`
  also trims, which would make the count stutter mid-word — the exact behaviour this change exists to
  make legible. Consequence: title and description now charge emoji differently. Deliberate.
- The hint `(Max 150 chars, spaces don't count)` renders beside the label on both console forms and
  under the field in the inline editor (which has no label), mirroring `BenefitsField`'s
  `(Max 23 chars)`. Without it, the counter not moving on the spacebar reads as a bug — a new
  confusion of the same species as the one that started this.
- Still uncapped and uncounted: `src/pages/console/events/create.old.tsx` legacy name input.

## Event field limits: one number per field, and an error that names it (IMPLEMENTED 2026-10-01)

A host could not save an event. The toast read **"Failed to update event. / String must contain at
most 23 character(s)"** — a sentence with no subject.

`benefits` is stored as ONE comma-separated string (`"free food,free drinks"`), but the API schema
had `benefits: zod.string().max(23)`. The 23 is **per chip** — the chips render over the banner
artwork and longer ones wrap over it — so applied to the joined value, a second benefit made the
event permanently unsaveable through Manage Event. The inline editor's own route allowed 2000 with
no per-chip rule, which is how the value got there in the first place.

### `src/lib/event-field-limits.ts` — the caps, in one place

Pure: no mongoose, no React, no Chakra, so an API route and a Chakra component can both import it
(same split, same reason, as `invite-trial.ts` vs `signup-trial.ts`). Holds `MAX_BENEFIT_LENGTH`
(**moved here** out of `BenefitsField.tsx`, which re-exports it — an API route must not import a
Chakra component), `BENEFITS_RAW_LIMIT`, `EVENT_DESC_LIMIT` (20000), `EVENT_LOCATION_LIMIT` (500),
`EVENT_VENUE_NAME_LIMIT` (300), `EVENT_ENTRANCE_LIMIT` (200), `EVENT_TIMEZONE_LIMIT`,
`DATE_POLL_QUESTION_LIMIT` (300), `DATE_POLL_OPTION_LABEL_LIMIT` (200), plus `countChars`,
`benefitChips`, `benefitChipsWithinLimit` and `EVENT_FIELD_MESSAGES`.

- **Never write a limit as a literal again.** Three copies of the benefits cap had already drifted
  into two different meanings.
- **`MAX_BENEFIT_COUNT` is 6** (added 2026-10-01). The chips sit on the banner, so a dozen bury the
  artwork the host just uploaded — a layout limit, like the 23. Enforced as a SECOND `.refine`
  beside the length one on all three routes, never folded into one predicate: "one of your benefits
  is too long" and "you have too many benefits" are different problems with different fixes, and
  zod reports both at once when both are true. At the limit both host controls **replace** the
  input with "You've added the maximum of 6" rather than disabling it — an Add button that doesn't
  respond reads as broken — and `addBenefit` guards the count too, or the Enter key walks past it.
  An event arriving with more than 6 still renders every chip and can be trimmed; seeds are never
  silently truncated. With the count capped, the 2000 raw backstop is unreachable through the UI
  (6 x 23 + 5 commas = 143), so its message says "too long to store", not "too many".
- **`countChars` counts CODE POINTS** (`[...s].length`), so an emoji costs 1 rather than the 2
  UTF-16 units `.length` reports. `event-title.ts` and `checkout/index.ts` already counted this way.

### The same trap was systemic: one field, a different rule per write path

`details.ts` capped seven fields that `create.ts` and `update.ts` did not cap at all, so an edit
made on one screen could be refused by the other. All three now read the same constants and emit
the same sentence for `desc`, `location`, `venueName`, `entrance`, `timezone`, `datePoll.question`,
`datePoll.options[].label`, and `datePoll.options[].id`/`date` (`min(1)`); `capacity` is
`int().min(0)` on all three (only `details.ts` rejected fractions).

- **`images` is deliberately NOT aligned.** `create.ts`/`update.ts` take `{id, file}` objects,
  `details.ts` takes url strings — different payload contracts, not drift.
- **The date-poll label input had no `maxLength` on any of the three forms.** It was the identical
  shape to the benefits bug: `HostedEvents` re-sends every stored option on any inline Options
  save, so one long label blocked unrelated inline edits. Capped on all three now, from the
  constant.
- **Staging audit before shipping: 354 events, none violated any new rule.** Re-run against
  production before deploy — `create`/`update` genuinely tightened.

### An error that names the field

The field name was always on the wire (`path: ["benefits"]`) and was thrown away twice.

- **`FIELD_LABELS` in `src/lib/form-errors.ts`**, beside the existing `COLLECTION_LABELS`.
  `describeIssue` now prefixes a top-level field — but **only when the message doesn't already name
  it**, or "Capacity: Capacity can't be negative" is worse than either half. Array rows still read
  "Ticket 3: …".
- **`configs/api/index.ts` stopped discarding `path`** — it mapped issues with a bare
  `issue?.message`. It uses `describeIssue` now, which fixes all eight redux-mediated toasts at
  once.
- **`zodIssuesToMessage` shares `describeIssue`** so the server's top-level `message` and the
  client's toast cannot describe one failure in two ways.
- **`/details`, `/tickets` and `tickets/[ticketId]/update` put the formatted sentence in the
  TOP-LEVEL `message`.** `HostedEvents.tsx` and `manage.tsx` call them with bare axios and read only
  that — `data[]` never reaches their catch, so every failure there read "Invalid event data".
  `tickets/[ticketId]/update` was serving zod's whole JSON blob.
- **`UpdateEventThunk` now uses `rejectWithValue`**, like `CreateEventThunk` always did. Without it
  RTK's `miniSerializeError` keeps only name/message/stack/code, so `data[]` was deleted before any
  toast saw it — same server response, two different toasts. Its reducer (and fetch/delete/ticket
  siblings) read `action.payload || action.error`.

### Counting, aligned

- Benefits count code points, so an emoji no longer silently eats two of the 23.
- **`desc` is 20000 on all three routes.** The three screens count it identically — `create.tsx`
  used a bare tag-strip while the other two used `stripHtml`, which also decodes entities and
  trims, so the same text read differently on Create than on Manage.
- **The counter under the editor reads `/20,000`, not `/500`** (2026-10-09). The "/500" was a
  literal kept "as guidance" and enforced nowhere, so a host stopped writing at a limit that did
  not exist. Always `eventDescCounter(stripHtml(desc))` + `isEventDescOverLimit(desc)` from
  `event-field-limits.ts`. They measure different things on purpose: the counter shows VISIBLE
  characters (what a host can check), the over-limit test measures the STORED HTML in UTF-16
  units (what zod's `.max()` refuses). So heavy formatting can turn the counter red while the
  number is still under 20,000 — `EVENT_FIELD_MESSAGES.descOverWithFormatting` renders beside it
  to say why. No client submit guard was added; the routes already return `descTooLong`.
- **The title's 500 raw backstop is billed in code points** in `details.ts`, matching
  `clampEventTitle`. It was `.max(500)` (UTF-16 units), so a title the clamp accepted could still
  400 — which is exactly what `event-title.ts`'s docstring promises can never happen.

## `clone.ts` and `draft-revision.ts` were unguarded (FIXED 2026-10-01)

Found in the same audit, fixed with it.

- **`clone.ts` had NO `req.method` check**, so it answered a GET. NextAuth's session cookie is
  `SameSite=Lax`, which a top-level navigation carries — the bare URL was a working "create an
  event" link that a signed-in admin fired by clicking it. Same lesson as `delete.ts`. **POST only**
  now. It also took the id straight into `findById` (CastError 500 on a malformed one → 400 now) and
  did not exclude deleted events (`isDeleted: { $ne: true }`, never `false` — rows from the mobile
  app may carry no such field).
- **`clone.ts` silently dropped `entrance`, `mediaOrder` and `premiumEvent`.** Arrival instructions
  were lost, the banner reverted to the legacy images-then-videos order, and the curation badge was
  dropped. `mediaOrder` moves as a UNIT with `images`/`videos` — the first two cannot express order
  between them. `premiumEvent` is `?? false`, like `create.ts`. (It still runs no zod, which is
  fine: it reads nothing from the body.)
- **`draft-revision.ts` accepted any method** — only DELETE was distinguished, so GET/PUT/PATCH all
  fell into the save branch. **POST or DELETE** now.
- **A shadow draft is deliberately NOT validated field by field** — half-typed values are the point,
  and `draftRevision` is shared with the mobile app. What is checked: the payload parses to a JSON
  **object** (it is read back as the seed for the manage form) and is under 512KB. It is stored as
  `Mixed` on the event document, which has a hard 16MB ceiling — an unbounded write here could make
  the event itself unreadable.


## Manage Event on a phone (IMPLEMENTED 2026-10-06)

Below `md` (768px) `/console/events/[eventId]/manage` has its own layout. **Everything from `md` up is pixel-identical to before** — verified by before/after screenshot diffs at 1280px and 820px (Overview, Guests, Approvals) with fonts normalised. Every change is a responsive prop or a `display={{ base, md }}` toggle; no handler, field, autosave or guard logic changed.

- **Shell.** The sticky header is one row (back · one-line title · autosave chip · ⋯ menu with Preview / Analytics / Clone / Delete) plus **`ManageSectionSwitcher`** — a full-width button that opens a bottom-sheet `Drawer` listing every section. It replaces the tab bar (`TabList` is `display: none` below `md`). Badges are "needs you" counts only: pending approvals from the live `["event-bookings", id]` query, pending photo requests from the shared `albumPhotoRequestsQueryKey` cache entry (`fetchAlbumPhotoRequests` is exported from `AlbumPhotoRequests.tsx` for this).
- **`buildManageSections(hasApprovalTickets)`** (`src/components/console/manage/manageSections.ts`) is the ONE ordered list. The desktop `TabList` maps over it too, so the sheet and the tabs can't disagree about indices. The `TabPanels` must keep the same order; Approvals stays conditional and before Photo Requests.
- **Save bar.** `ManageMobileActionBar` is `position: fixed` at the bottom on the Overview tab only (Preview + Update Event/Unpublish, same handlers, safe-area padding). The Overview panel has `pb=104px` on phones to clear it. Keep it mounted outside any transformed ancestor.
- **Approve Event** leaves the header on phones and becomes a green "Awaiting your review" banner above the tabs (same `AlertDialog`).
- **Overview = collapsible sections (`MobileSection`).** Basics (open), Date & time, Location, Description, Tickets, Media, Options, Interests & benefits, Thank-you email — each with a one-line summary when closed (`scheduleSummary` / `textSummary` / `countSummary` in manage.tsx). Stats + quick actions move to a strip at the top (`ManageMobileSummary`); the sidebar cards are hidden on phones. The bottom duplicate Status card is hidden on phones.
  - **How it works without touching desktop:** below `md` both columns and the Basic Information / Event Options cards are `display: contents`, so every `MobileSection` becomes a direct child of the outer flex column and `order` arranges them (Tickets + Media up, settings down). From `md` up `MobileSection`'s own wrappers are `display: contents` instead, so it generates no box at all.
  - **Collapsing HIDES, never unmounts.** DatePicker/TimePicker are uncontrolled, Places binds to `placesRef`, Quill owns its DOM. Never render a Formik field twice for the phone layout; duplicate only non-field UI (buttons, stats, menus).
  - **Responsive shorthand beats longhand.** `p={{ base, md }}` emits a media-query `padding` that overrides a plain `pl` at `md`. That broke the ticket-card drag handle once; use `pt/pr/pb` beside a fixed `pl`.
- **16px inputs on phones** (`fieldBase` is `text-base md:text-sm`, Chakra inputs `fontSize={{ base: "16px", md: "14px" }}`) — iOS Safari zooms on focus below 16px.
- **Date & time:** the Start/End marker rail is hidden on phones (its fixed-height markers fell out of line when the fields wrapped); each row is labelled instead and date+time stay on one line.
- **Data tabs → cards below `md`.** Guests (`guestCells(row, mobile)` builds every cell once — the table row and the card both render from it), Approvals (`ticketLines` / `outcomeBadge` / notices shared), Responses, Photo Requests (`thumb` / `statusBadge` / `toggleButton` shared). Guests filters scroll as one chip row; pagination is "Prev · Page X of Y · Next" on phones. Tab panels drop their double inset on phones (`p-0 md:p-3`). `ApprovalRequests` and `AlbumPhotoRequests` are shared components, so their phone cards also appear wherever else they are mounted.
- **Dialogs are full-screen on phones** (`size={{ base: "full", md: <old> }}`): Send Blast, blast edit, custom question, guest detail, Invite Guests, daily views, date-poll option, and the shared `TicketEditorModal` (create + event page too). Small confirms stay centred.

## Event page benefits on a phone, processed-request paging, admin-only free months (IMPLEMENTED 2026-10-06)

### Benefits chips leave the banner below `md`
- `HostedEvents.tsx` stacked the Premium tag and every benefit chip in ONE top-left column over
  the banner. A phone's banner is `h-52` (208px); the tag plus `MAX_BENEFIT_COUNT` (6) chips
  stack to ~300px, so they covered the artwork and ran down over the title.
- Below `md` the benefits render as a **wrapping row of small chips UNDER the banner**
  (`md:hidden`). From `md` up the overlay column is unchanged. `md`, not `sm`, because that is
  the breakpoint where the banner itself grows to 335px.
- The **Premium tag stays on the banner at every width** — it is one chip. The overlay wrapper
  is `flex` when the event is premium and `hidden md:flex` otherwise, so an event with benefits
  but no tag leaves no empty absolutely-positioned box on a phone.
- Both renderings read one `benefitList = benefitChips(shownBenefits)` — the same split the API
  validates with. Don't re-split inline.

### Processed approval requests are paged
- `ApprovalRequests.tsx` — the processed list (console tab AND the owner panel on the event
  page, same component) rendered every row; 47 of them pushed the page out under the pending
  queue. Now `PROCESSED_PER_PAGE = 10` with the shared `misc/Pagination`.
- **Client-side**: both lists come from the one `/api/get-bookings` query, so there is nothing
  to fetch. One pager serves the phone cards and the desktop table — they slice the same
  `processedRows`. The page number is **clamped** against the current length rather than
  trusted, since a refetch can shrink the list under an open page.
- The **pending** list is deliberately NOT paged: it is the work queue, sorted
  soonest-expiring-first, and a hold about to lapse must not sit on page 2.

### Free Months of Jetzy Premium on a referral code is ADMIN-ONLY
- Was host-settable. Hosts read the field as something they had to fill in; it gives a
  membership away and is an admin decision.
- **UI** (`ReferralCodesManager.tsx`, role from `useSession`): the field is not rendered for a
  non-admin, and the client **omits the key** rather than sending 0 — on an edit, omitted means
  unchanged, so a host changing a discount cannot clear months an admin set.
- **Server is the rule, the UI is the convenience**: `referral-codes/index.ts` writes 0 for a
  non-admin whatever was sent; `[codeId].ts` skips the key unless admin. **Ignored, not 403** —
  a stale tab or older client must still be able to create its code.
- **A host still SEES months an admin put on their code** — that is what their buyers get. The
  Free Premium column/row shows for a non-admin only when some code carries months
  (`showFreePremium`), and Share is offered to a non-admin only on a code that has them
  (`canOfferShare`). Without that, Share on a host's code could only ever answer "add free
  months first", pointing at a field they no longer have.
- Existing host-set months are **left alone** — no migration, nothing is zeroed.
- A host revive (recreating a soft-deleted code) resets months to 0, like every other term.

## Profile photo is positioned before upload (IMPLEMENTED 2026-10-06)

- **`src/components/profile/ProfilePhotoCropper.tsx`** — drag to move, slider or pinch to zoom,
  arrow keys to nudge. Shown inside `ProfileCompletionModal` in place of the form once a file is
  picked; **Cancel** / **Use photo**. No new dependency (pointer events + one canvas).
- **The alignment is BAKED INTO THE FILE, never stored as an offset.** The cropper draws the chosen
  square to a canvas and that JPEG (max 1024px, never upscaled, white behind transparency) is what
  `uploadFile(..., { folder: "photos" })` receives. `image` is read by the navbar, `/profile/[id]`
  and the mobile app, each with its own cover-crop and no knowledge of an offset — a stored
  x/y/zoom would be honoured by none of them. Nothing about `PUT /api/profile` or the backend
  payload changed.
- The crop is a **square**; the circle is only a guide (it is the shape the photo is shown in).
  The dimmed corners are saved too.
- **Offsets are clamped so the photo always covers the square** — zoom 1 is the short side
  filling it, so no gap can be dragged into view.
- **"Adjust position"** sits beside "Change photo" and reopens the SAME original where it was
  left (`photoSource` holds the `File` + last `CropView`). Only for a photo chosen in this
  sitting: a stored photo is a cross-origin url and a canvas that draws it is tainted, so a
  previously saved photo offers "Change photo" only.
- **A file the browser can't decode** (HEIC on desktop) skips the cropper and uploads as is —
  the pre-cropper behaviour — rather than blocking the person at a gate they can't dismiss.
- The form is **hidden, not unmounted**, while positioning: the file input and everything typed
  live inside it.
- The crop area is `touch-none` (or a drag scrolls the dialog) and its `<img>` is `max-w-none`
  (Tailwind's preflight caps images at 100% of their box, which squashes a zoomed photo).

### Create Event on a phone (IMPLEMENTED 2026-10-07)

`/console/events/create` uses the same system below `md`; from `md` up it is pixel-identical (before/after diffs at 1280px and 820px = 0 pixels). No handler, field, autosave or submit logic changed.

- **Same sections, same order as Manage**: Basics (open), Date & time, Location, Description, Tickets, Media (+ listing preview), Options, Interests & benefits. On a new event the summaries ("No date set", "0 ticket types") double as a checklist. Same `display: contents` + `order` technique, same `MobileSection`.
- **Summaries are shared**: `scheduleSummary` / `textSummary` / `countSummary` live in `src/components/console/manage/sectionSummaries.ts` and both pages import them.
- **Submit is in the fixed bar** — `ManageMobileActionBar` with no Preview, `leading={<AutosaveStatusPill …/>}`, `isDisabled={isSubmitting || isUploading}`, label `Save as Draft` / `Create Event` (the same expressions the desktop button uses). It calls `formikRef.current?.submitForm()`. The original **Status + Submit card is hidden on phones but stays mounted**, so its `type="submit"` button still makes Enter submit exactly as before. Don't remove it.
- `ManageMobileActionBar` props are now `onPreview?`, `isDisabled?`, `leading?` (Manage's call is unchanged).
- The top autosave pill row is hidden on phones (it is in the bar), which also stops it shifting the layout when it appears.
- Date-poll option dialog and this page's own inline ticket dialog are `size={{ base: "full", md: "md" }}`.
- **Scripted-edit trap (cost one bug here):** a whitespace-tolerant find/replace that strips leading whitespace will also eat the space BEFORE a mid-line pattern — it produced the class `rounded-mdtext-white`. The desktop pixel diff caught it. Match whole lines, or use exact strings for anything mid-line.

### Ticket dialog on a phone (IMPLEMENTED 2026-10-08)

The Add / Edit ticket dialog was full-screen on phones but still the desktop dialog stretched: a 400px description editor filled the screen, and the title and the Add / Cancel buttons scrolled away with the form.

- **Below 768px the dialog is exactly one screen tall; the header and footer stay put and only the fields scroll.** Footer is Cancel (left, outlined) + the save button (right, wider), 48px, with safe-area padding. Inputs are 48px; Require Approval is one card.
- ~~There are TWO copies of this dialog~~ — **merged 2026-10-15.** Create Event renders `TicketEditorModal` too (its `onSave` push/replaces into the Formik `FieldArray`, its `onClose` resets the draft). Phone rules: **`src/components/events/ticketModalMobile.ts`**. Desktop: `md`-only props inside the component — 2xl, fixed header/footer with a scrolling body, sections, Price | Quantity side by side, Cancel left of save, `RichTextEditor compact` (180px).
- **Membership billing per membership (2026-10-15):** `TicketMembershipToggles` puts Monthly / Annual inside the row of a membership whose LIVE prices include a yearly one (`useMembershipPlans`), and "Monthly only · $X/month" in a monthly-only one's row, plus a "What a non-member pays at checkout" box. Still one `membershipInterval` per ticket; checkout already resolves a monthly-only membership to monthly.
- **Every rule in `ticketModalMobile.ts` is inside one `max-width: 47.99em` media query** (via `sx`). There is no `md` value to get wrong because nothing applies at those widths. Verified: both pages and both open dialogs diff to 0 pixels at 1280px, and the dialogs measure the same size before and after.
- **`RichTextEditor` has `compactOnMobile`** (default off): 120px minimum height on phones instead of 400px, still grows with content. Only the two ticket dialogs pass it. The same media query also sets **every** editor's font to 16px on phones - iOS zooms into a contenteditable under 16px, exactly as it does an input.
- `inputMode="decimal"` on Price and `inputMode="numeric"` on Quantity are keypad hints only; the fields are still `type="number"` and their value handling is unchanged.
- `TicketMembershipToggles` (admin-only block) got phone touch targets: taller checkbox rows, 44px Monthly / Annual buttons, a 48px free-months input.

### Event Bookings pages on a phone + four QA fixes (IMPLEMENTED 2026-10-12)

Below `md` only; ten before/after captures (both bookings pages, Manage's Approvals / Guests / Blasts tabs, the event page with and without the owner panel, at 1280px and 820px) diff to 0 pixels. No handler, guard or field changed.

**Event Bookings pages**
- `/console/bookings`: the events table becomes a card per event (name, starts / ends, booking count, View Bookings) with `Prev - Page X of Y - Next`. The search box takes the row and the buttons share the next one.
- `/console/bookings/[eventId]`: three equal-width tabs instead of a sideways scroll; the filter row is a 2-column grid (search and date full width, Apply full width) instead of fixed pixel widths; the 8-column bookings table becomes cards.
- **`bookingCells(row)` in `BookingEventsDetailsTable.tsx`** builds every cell once - the `Tr` and the card both render from it, the same pattern as `guestCells` on Manage. Edit / Cancel / Delete keep their guards (`!cancelled && canEdit(row)`, `canManage && !cancelled`, `isAdmin`) because they are the same JSX.
- The bordered `70vh` scroll box around the table is desktop-only now (`md:` classes); cards scroll with the page.
- The filter grid uses `width: 100% !important` inside the media query: each field sets its own pixel `width` at the same specificity, so nothing weaker wins.

**QA fixes (all were layout, none was logic)**
- **Event page, owner's Bookings panel**: the six figures are a small Tickets / Customers grid under the title on phones (the desktop one-row layout wrapped into a ragged block). Tab headers are single-line and centred; the status pill sits under the booking reference instead of beside the name, which it had been cutting to a few letters.
- **Blasts, delivery details**: Edit / Delete took ~140px beside the text column that also holds the delivery list, so recipient cards were squeezed. On phones the text column is `display: contents` and `order` stacks subject, message, meta, the two buttons (full width), then delivery details at full width.
- **Approvals / Guests cards, hold countdown**: `HoldExpiry` sets no font size. The table gave it 14px; a card let it inherit 16px, so "in 6 days" outgrew the badge above it. The cards wrap it at 12px, and the Approvals card says "Hold expires" in front of it. `HoldExpiry` itself is unchanged - **wrap it, don't restyle it**, other screens rely on inheriting.
- **Event page, date-poll teaser**: avatars and "N voted" shared the row with the text and left it ~90px wide. On phones they sit under the text; one `voters` const renders in whichever place applies.

### Premium Applications + My Events on a phone (IMPLEMENTED 2026-10-12)

Before/after captures at 1280px and 820px diff to 0 pixels on both screens (Pending and Processed tabs; My Events as admin, as host, and with the Pending filter selected). No handler or condition changed.

**Premium Applications** (`/console/admin/premium-applications`, admin-only) - below `md`
- Pending and Processed render a card per application instead of a table; Approve / Decline are a full-width 44px row, where the table had pushed them off-screen.
- `applicationActions(application)` and `planCell(application, withTrial)` are the one definition of the two buttons and of the plan + "Nmo free" badge - the table cell and the card both render them.
- The page no longer adds its own 16px gutter on phones (it sat inside `ConsoleLayout`'s, insetting everything 32px).

**My Events** (`/console/events`) - below its OWN breakpoints, which are kept
- This page predates the redesign and switches at Tailwind `sm` (640px) for the card and Chakra `sm` (480px) for the search row - not at `md` like the newer screens. They were left alone so everything from 640px up is untouched (verified at 700px as well).
- Search box takes the row and Search / Clear share the next one; the filter chips are one sideways-scrolling row; Approve takes a row with Manage and Delete side by side under it; paging is one row.
- **The selected chip is scrolled into view within the row** (`chipRowRef`, keyed on `filter`), and again on `document.fonts.ready`: the chips widen when the web font swaps in, which pushed the selected chip back past the edge after the first pass. It sets `scrollLeft` on the row only - never scrolls the page.


### Total views on event cards, admin only (IMPLEMENTED 2026-10-12)

An admin scanning a list of events could see tickets and guests on each card but not views — "which of these is getting traffic" meant opening every event's Manage page in turn. Each card now carries the all-time view count.

- **The number is Manage Event's "Views"**, not a new definition: every `EventInteraction` row with `interactionType: "view"` for the event (`api/analytics/events.ts` → `summary.views`). Visits, repeats included — not unique people. `?preview=1` visits are already excluded where they are recorded.
- **`src/lib/event-view-counts.ts`** (server only): `getEventViewCounts(ids)` runs ONE aggregate over a page of ids; `attachEventViewCounts(events)` stamps `totalViews` onto each. It guards its own connection and loads the model through a dynamic import, like `ticket-availability.ts`.
- **Counted per PAGE, attached server-side** — not a request per card. The cards already fire one `/totals` call each, and `/totals` is deliberately public, so it is the wrong home for an admin-only number.
- **The field's presence is the gate.** Three call sites, each inside the `isAdmin` it already computes; a non-admin response is unchanged:
  - `console/events/index.tsx` `getServerSideProps` (My Events) — after pagination and the out-of-range redirect.
  - `api/events/index.ts` (public home page) — after the page is sliced.
  - `api/events/list.ts` (the `/console` dashboard, which renders the shared card) — the route stays open to everyone; the session is read only to decide this.
- **`null` is not zero.** `getEventViewCounts` returns `null` when the count couldn't be read, and `attachEventViewCounts` then returns the events untouched. Both cards render on `typeof totalViews === "number"`, so a failed count shows nothing rather than a false "0 views", and a listing never fails because analytics did.
- Rendered in `EventListingCard` (`👁 N` beside guests/tickets, in the existing admin-only row — so `previewAsGuest` hides it for free) and My Events' `ListingCard` (`👁 N views`, gated on `props.isAdmin`). `toLocaleString("en-US")` with an explicit locale: My Events is server-rendered.
- **Hosts don't get it on their cards**, by request. They still read Views on Manage Event for their own events. To extend it, drop the `isAdmin` condition in the console `getServerSideProps` — that list is already narrowed to `ownerId`.

### Event creator on the console events list, admin only (IMPLEMENTED 2026-11-19)

- `/console/events` rows show **"👤 Created by <name> (<email>)"** for an admin, under the location. **Console list only, by request — NOT the event detail page**, and not the public home listing.
- **`src/lib/event-creators.ts`** (server only): `getEventCreators(ownerIds)` = TWO batched `$in` queries (`EventUsers` + `Users`, since `ownerId` may point at either — `Users` wins a tie, `findUserRecord`'s order); `attachEventCreators(events)` stamps `creator`. Not `resolveEventOwner` per row — that is 40 round trips a page.
- Same gate as `totalViews`: stamped only inside the console `getServerSideProps`' `isAdmin`. Three states: **absent** = lookup failed (render nothing), **`null`** = no `ownerId` (the ~20 events predating ownership) or the account is gone ("Creator unknown"), object = name + email.

### Check-in portal on a phone (IMPLEMENTED 2026-10-13)

`/console/events/[eventId]/check-in` is the one console screen used almost entirely on a phone, at the door, and it had no phone work at all. Below `md` only; six before/after captures (the page, a validated booking with guest details open, the scanner window - at 1280px and 820px) diff to 0 pixels. No handler changed: validate, check-in, guest details, scanning and the 30-second stats refresh are untouched.

- **Stats are one row of four small tiles** (`CheckInStats`, `columns={{ base: 4, md: 2, lg: 4 }}`). Stacked one per row they were about 500px tall, so the email box and Scan button started below the first screen. The helper line under each number is hidden on phones.
- **One gutter instead of three.** `ConsoleLayout`, the page `Container` and the portal `Box` each added 16px, leaving the form 48px in from both edges of a 390px screen.
- **Email box** has `inputMode="email"`, `autoCapitalize="none"`, `autoCorrect="off"`, `spellCheck={false}` - keyboard hints only; what is typed, validated and sent is unchanged.
- **Guest-details inputs are 44px / 16px** on phones (`size="sm"` is 32px with 14px text, and iOS zooms under 16px). The "Collect guest details" checkbox is 20px there; the guest-count stepper has a 44px-wide tap area.
- **Scanner window**: Capture & Scan and Cancel are a full-width 48px row with safe-area padding. Cancel is a ghost button whose default text colour is near-black - on the scanner's black window it could barely be seen, so on phones it gets white text and an outline. (It is still near-invisible on desktop; left alone to keep desktop pixel-identical.)
- Every phone rule in `CheckInPortal.tsx` / `CheckInStats.tsx` goes through one `PHONE` media-query constant via `sx`, so none of it can reach a tablet or desktop.
- **Testing note:** the scanner window can be opened in headless Chrome with `--use-fake-device-for-media-stream --use-fake-ui-for-media-stream`. Reading a real QR code can only be checked on a real phone.

### Per-event analytics on a phone (IMPLEMENTED 2026-10-13)

`/console/events/[eventId]/analytics` (admin-only). Below `md` only; both tabs at 1280px and 820px diff to 0 pixels. Dates, both CSV exports, tab switching and every query are untouched.

- **One gutter.** The page added 16px inside `ConsoleLayout`'s own, so everything sat 32px from both edges.
- **Performance snapshot stays a TABLE.** Comparing the four windows side by side is its whole point, so it is not turned into cards. On phones the metric column is frozen (`position: sticky`) and may wrap, and cells are tightened. It still needs a short swipe inside its own box, because a money value like `$13,579.50` in four columns does not fit 356px - the page itself never scrolls sideways.
- **Headline numbers** are two tiles per row. `MetricsCard` has an optional **`compactOnMobile`** prop (off by default): on phones it hides the icon bubble and uses a 20px value so a currency figure fits a half-width tile.
- **`src/components/analytics/PhoneStatRows.tsx`** - a name-plus-numbers table laid out as a list for phones (`display={{ base: "block", md: "none" }}`). Used for Form drop-off, Where visitors came from, What they viewed it on and Top Albums. It decides nothing: every value and badge is handed in already built. Reuse it on platform analytics.
- **Access Log** (7 columns) and **Per Viewer** (6 columns) are cards on phones.
- Badges that carry a rule are built once - `rateBadge`, `referrerBadge`, `deviceBadge`, `verifiedBadge`, `actionBadge`, `interestChips`, `customChips` - and the table cell and the phone layout both render them.
- **`DateRangeSelector` (shared with platform analytics)** got media-query-only rules: 44px / 16px date inputs side by side, Apply / Clear sharing a row, the five presets as one sideways-scrolling row. Its desktop was verified identical on platform analytics too.
- **Verification gap worth knowing:** platform analytics shows "No data available" when rendered logged out, so its `MetricsCard` tiles were never on screen in the regression capture. They are covered by this page (same component, 0 pixels), and without `compactOnMobile` the component only gains two inert class names.

### Platform analytics on a phone (IMPLEMENTED 2026-10-13)

`/console/analytics` and its three sub-pages - Growth (`/growth`), Journey (`/journey`), QR Signups (`/qr-signups`) - all admin-only. Below `md` only; every tab of all four pages at 1280px and 820px diffs to 0 pixels against the previous build. Dates, exports, sorting, filters, paging and every query are untouched.

- **One gutter on all four pages.** Each added 16px inside `ConsoleLayout`'s own, so content sat 32px from both edges.
- **Headline numbers are two tiles per row** (`MetricsCard compactOnMobile`, the prop added for per-event analytics).
- **Tab rows scroll sideways** instead of wrapping or being cut off (main page already did; Growth and Journey now do).
- **Two ways a table is handled, chosen by what it is for:**
  - **A list** (`PhoneStatRows`) where a row is "a name plus a few numbers": Top users, Referring sites, UTM campaigns, Devices, Browsers, Most viewed / Top entry / Top exit pages, Named events. The table is `display={{ base: "none", md: "block" }}`.
  - **It stays a table with a frozen name column** where comparing down a column is the point or the row is a person with many fields: both Daily breakdowns, Event performance, Memberships, Signup invite codes, Page funnel, Referral share links, Referral codes + buyers, Journey sessions, QR signups. The table scrolls inside its own box; the page never scrolls sideways.
- **`phoneTableSx(nameColumn = 1, background = "#1a1a1a")`** in `AnalyticsPanel.tsx` is that frozen-column rule, and `PHONE` is the media query every analytics phone rule sits in. `darkTableSx` spreads `phoneTableSx(1)`. Pass the 1-based index of the column that says what the row is (2 where a date or rank comes first) and the panel's background where it isn't `#1a1a1a` (the buyers dialog is `#1E1E1E`). To add rules for one table, spread `phoneTableSx(n)[PHONE]` inside your own `[PHONE]` block - a second `[PHONE]` key replaces the first rather than merging.
- **`StatTable`** shows each row's explanation under the metric name on phones: the "What it means" column is hidden there and the text was simply gone.
- **`TablePagination`** shows "Page X of Y" between 40px arrows on phones in place of up to seven numbered buttons. Same handlers.
- **Event performance**: the frozen Event cell drops its 40px thumbnail and lets the name run to two lines (`.ev-thumb` / `.ev-name`, phone rules only).
- **Trend charts** (Visitors, Bookings) scroll sideways inside their panel - one bar per day was wider than the panel past about a week and the rest was cut off. The charts themselves are unchanged, including their known faults (inverted axis, flat bars).
- **QR Signups**: the signed-up date and time stack on two lines so the frozen address column starts sooner; a long location chip wraps instead of running off the panel.
- **Session timeline** (Journey) and the **referral buyers** dialog are full screen on phones.
- **`ReferralPerformance` is shared with Manage Event's Referral Codes tab**, so its phone changes show there too.
- **Checked with mocked endpoints**, not real data: the pages need an admin session and live analytics to render anything.

## Import a guest list into the email invite (IMPLEMENTED 2026-10-16)
- **Manage Event → Invite Guests → Email Invite takes an Excel / CSV file** (`.xlsx`, `.xls`, `.csv`) of names + emails, previews it, and sends in one go. `src/components/events/GuestImportPanel.tsx` over the pure **`src/lib/guest-import.ts`** (`parseGuestRows`, `findColumns`, `mergeGuests`, `normalizeGuestName`, `firstNameOf`, `GUEST_IMPORT_MAX`). The route re-checks with the same helpers — never re-derive the email rule or the cap.
- **Name = ONE full name.** Template is `Name, Email`; `First Name` + `Last Name` columns are joined; headers match case/space/punctuation-insensitively; a sheet with no header row is read by content. Stored in `eventinvitations.name` (the field existed and the Guests tab already read it — `send-invites.ts` just never wrote it). The email greets by the first word: "Hi Sarah,".
- **Already-invited addresses are listed UNTICKED** (from `GET /api/guests-list`); ticking re-sends. A failed lookup flags nobody rather than blocking the import. Bad / duplicate / over-cap rows are listed with row number + reason, never dropped silently.
- **SheetJS comes from SheetJS's CDN tarball (`xlsx-0.20.3.tgz`), NOT the npm registry** — `xlsx@0.18.5` there is abandoned with open CVEs. It is `import("xlsx")` on file pick only: its own lazy chunk, never in a page bundle. Parsing is in the host's browser; only `{name, email}` is posted.
- **`send-invites.ts` wire format: `invitees: [{ email, name? }]`**; legacy `emails: string[]` still accepted. Server-side normalise + case-insensitive de-dupe, **cap 500** (`GUEST_IMPORT_MAX`, a 400 that says so). Sends in **chunks of 50 with `allSettled`**, records an `EventInvitation` only for addresses that actually sent, returns `{ sent, failed[] }`; the toast names the count and any failures. `from` is `mailFrom()` now, and subject / message / name are **HTML-escaped** (they were interpolated raw).
- **Accepting an invitation is NOT a booking, and the copy says so** (PM, 2026-10-19). The email button reads **"Accept Invite & Book Ticket"** with "Accept the invitation and book your ticket to secure your spot."; the landing page `/events/[eventId]/guests/invite` says the same, its button is "Accept & Book Ticket", success reads "Invitation accepted! Now book your ticket…" and redirects to `eventPath(slug)#event-tickets` (was the top of the event page, under "You're registered!"). An already-accepted guest gets a **Book Ticket** button. The name field is prefilled from the invitation the host sent.
- **The event page's "Invite Friends" modal in `HostedEvents.tsx` is unreachable** (its button was removed 2026-09-02) and was deliberately NOT given the import. Restoring that button means wiring `GuestImportPanel` into it too.

## Marketing Links — tracked share links per event (IMPLEMENTED 2026-11-24)

CEO ask: one link per channel (Facebook, Instagram, Partiful…) and a report of who came from where and who bought.

- **Link shape:** `<event url>?mk=<tag>` — `marketingLinkUrl(base, slug, tag)` in `src/lib/marketing-link.ts` (pure). `?mk=` is NOT `?ref=` (that is a discount code checkout refuses when invalid).
- **Model:** `src/models/events/marketing-links.ts` → `event-marketing-links` (`eventId`, `tag` unique per event + immutable, `label`, `platform`, `referralCodeId?`, `isActive`, `isDeleted`). Soft delete; a deleted tag is revived on re-create. Index script `scripts/create-marketing-link-index.ts` (once per DB).
- **Landing:** `[slug].tsx` gSSP resolves `?mk=` (`resolveMarketingLinkByTag`, active links only, passes the link's referral code only if still valid). Client stores the touch (`rememberMarketingTouch` → `localStorage["jetzy_mk:<eventId>"]`, 30-day last touch, per event), sets `sessionStorage.jetzy_referral_code` from the link's code unless `?ref=` is present, and strips `mk` from the URL (shallow replace). Counted only client-side — link-preview scrapers don't run JS.
- **Funnel:** `AnalyticsContext.trackEventInteraction` attaches `anonId` + `readMarketingTouch(eventId)?.linkId` to every interaction; `EventInteraction` gained `anonId`, `marketingLinkId`, and `checkout_submit` in its enum (was missing → those rows silently failed).
- **Bookings:** `EventCheckoutModel` sends `marketingLinkId` on both paths. `api/checkout` puts it in Stripe metadata (one key); `checkout-fulfillment.ts` and `free-events.ts` write `marketingLinkId` + `marketingLinkTag` via `resolveMarketingLinkForBooking` (a link of THAT event that is ON; never throws, never refuses an order). **Off stops all new counting immediately** — `track-event-interaction.ts` drops a switched-off link id server-side, so a browser that remembers the link no longer credits it; fulfilment skips the on/off check (`requireActive: false`).
- **APIs (admin OR owner, `loadManagedEventForMarketing` in `marketing-link-server.ts`):** `GET/POST /api/events/[eventId]/marketing-links`, `PATCH/DELETE …/[linkId]` (tag never editable), `GET /api/analytics/marketing-links?eventId=&dateFrom=&dateTo=&format=csv` (per link + "direct": clicks, visitors = distinct anonId|sessionId, picked/opened/submitted = distinct sessions, bookings by status exclusion, pending, buyers, tickets, revenue = `total`), `…&detail=bookings&linkId=<id|direct>` for buyers.
- **Bookings say where they came from (2026-11-25):** a "via <link name>" chip (`MarketingSourceTag`, `src/components/bookings/`) on the Event Bookings page (+ a "Marketing link" Excel column), the Guests tab (newest booking on the row that has a link) and the event page Bookings panel (+ "Source:" when expanded). Names are attached SERVER-side by `attachMarketingLinkLabels(eventId, rows)` in `get-bookings.ts`, `event-bookings.ts` and the bookings page `getServerSideProps` (deleted links included; never throws). Always read through `bookingMarketingSource(b)` — label, else the stored tag; null = direct, renders nothing.
- **UI:** `src/components/console/MarketingLinksManager.tsx` — Manage Event tab "Marketing Links" (after Referral Codes; `?tab=marketing-links`), and `readOnly` on the admin per-event analytics Overview (uses the page's date range). Manage tab jumps now look indices up by key (`manageSectionIndex`).

## Checkout email-check analytics (IMPLEMENTED 2026-11-25)
- **The email code step at ticket checkout is now tracked.** Before, "opened checkout → submitted" hid everyone who got a code and gave up. Four `EventInteraction` types, names in **`src/lib/checkout-verification-events.ts`** (pure): `verify_code_sent` (resend = another row), `verify_code_failed` (one per wrong attempt), `email_verified`, `verify_skipped` (already signed in as that email, or an admin — `metadata.admin`). Written by `EventCheckoutModel` through `trackCheckout`, so preview suppression and marketing-link credit come for free. Added to the schema enum AND `track-event-interaction.ts` `validTypes` — both, or rows silently fail (the `checkout_submit` lesson).
- **Count only through `getCheckoutVerificationStats` / `getCheckoutVerificationTotals`** (`src/lib/checkout-verification-stats.ts`, server). PER SESSION: `codeSent`, `verified`, `neverVerified` (code, no success — never codes minus successes, a resend skews that), `alreadySignedIn`, `confirmed` (verified OR skipped), plus attempts `wrongCodeAttempts`, `resends`. Optional `splitBy` (the marketing report splits by `marketingLinkId`).
- **Shown in three places:** per-event analytics (funnel gains "Confirmed their email" + a plain `CheckoutVerificationPanel` under it + two snapshot rows "Got an email code" / "Verified their email", `hideWhenEmpty`); main `/console/analytics` Overview (same panel, all events — fed by `journey/funnel` with no eventId, admin only); Marketing Links cards ("confirmed their email" line + breakdown) and CSV columns.
- **The funnel step is "Confirmed their email" (verified OR already signed in), never "got a code"** — a signed-in buyer skips the code, so a code-sent step could be smaller than "Submitted". It is added only when the range holds email-check data (`hasCheckoutVerificationData`), so older periods don't show everyone stopping at a step that didn't exist. Same rule on the marketing cards. `journey/funnel` also returns `verification` (the totals).
- No history before 2026-11-25.

## Feature: Event Announcements — banner on past event pages + one email (IMPLEMENTED 2026-12-09, staging)
- **CEO ask: the holiday party promoted on every previous event's page, and every attendee notified.** Built as an admin tool: **`/console/admin/announcements`** (`adminOnly`, "Event Announcements" in the admin Manage menu).
- **The banner borrows the linked event's NAME, LEAD IMAGE and BENEFITS (2026-12-10)** — read LIVE in `liveAnnouncementForEvent` / `linkedEventTarget`, never copied onto the announcement, so editing the event updates every banner. `announcementEventBits(event)` (`event-announcements.ts`, pure) = `eventMedia(event)[0]` (a video lead shows as its first frame, never autoplays) + `benefitChips(benefits)`. **`title` is optional when an event is linked** (empty = event name; schema no longer `required`, PUT `$unset`s it); an uploaded `imageUrl` overrides the event's image ("Use the event's image" clears it). `toEventOption` now carries `leadMedia` + `benefits` (`EVENT_OPTION_FIELDS` selects `images videos mediaOrder benefits`). The list falls back to the event name for untitled rows.
- **Banner also shows the linked event's DATE/TIME and PLACE (2026-12-11)** — `announcementEventBits` adds `when` (`announcementWhen`: event zone via `getEventZone`, "Sun, Dec 20, 2026 · 7:00 PM EST", date only when `hasStartTime === false`, "Date to be decided (polling)" with no `startsOn`) and `where` (`announcementWhere`: `resolveGuestLocation`; **`locationDisclosedAfterBooking` → "Address shared after booking", never the address**). Rendered under the title with `DateTimeSVG` / `LocationSVG`. `EVENT_OPTION_FIELDS` + `linkedEventTarget` select `hasStartTime locationDisclosedAfterBooking` (+ start/zone/location fields). Price deliberately NOT shown (memberships/bids/hidden tickets make a one-line price misleading).
- **"Event to promote" lists NO ended events (QA, 2026-12-11)** — the picker calls `/api/admin/attendee-mail/events?upcoming=1`: coarse DB cut (`startsOn >= now-2d`, or no start and `endsOn` empty/`>= now-2d`), then exact `getEventStatus !== "past"`, ordered live → upcoming → date-TBD (`getStatusRank`). Without `upcoming` the route is unchanged — Email Attendees still needs past events as sources. An already-saved announcement keeps its linked event even after it ends (banner stops via `showUntil`).
- **Admin page redesigned, ERP-style (2026-12-11) — layout only, every handler/API call unchanged.** Landing = LIST view (`view` state): 4 KPI tiles (total / banners live / emails in progress / emails sent, counted from the list), search + status chips, a table from `md` up and cards on a phone. Open / New → EDITOR view: back link (same `confirmDiscard`, then `resetEditor()` — the shared reset also used by New and Remove), sticky step chips (Banner · Events · Email, scroll to `#ann-banner|events|email`), sections as numbered cards, and from `lg` a sticky right column with a Summary, a "To save / To send" blocker line (the existing `problem` / `emailProblem` text) and the actions. On a phone the actions are a fixed bottom bar (Save · Send · ⋯ menu with Preview & test / Schedule) with safe-area padding; the page pads `120px` at the bottom for it. No extra horizontal padding — ConsoleLayout's `<main>` already gives 16px.
- **Several banners on one page = a SLIDER (2026-12-11).** `liveAnnouncementsForEvent(eventId)` (replaces the single `liveAnnouncementForEvent`) returns ≤ `ANNOUNCEMENT_MAX_SLIDES` (5): one per promoted event (two announcements promoting the same event → newest `updatedAt` wins), slides whose linked event is deleted OR ENDED (`getEventStatus === "past"`, even if `showUntil` was cleared) skipped, ordered soonest `startsOn` first, no-date / plain-link last. Promoted events resolved in ONE query (`linkedEventTargets(ids)`; `linkedEventTarget(id)` wraps it). `[slug].tsx` prop `announcements[]` → `HostedEvents` → `EventAnnouncementSlider`: native CSS scroll-snap (no library), each slide = `EventAnnouncementBanner` (`fill` for equal heights). Desktop ‹ › + dots INSIDE the banner bottom-right (the event page already has ‹ › at the screen edges); phone = swipe + dots below. Auto-advance `ANNOUNCEMENT_SLIDE_MS` (7s), paused on hover / hidden tab, STOPS for good on first pointer/touch/horizontal wheel/arrow key/control click, never under prefers-reduced-motion. One slide renders exactly the old single banner. Admin: list API returns `eventIds` for LIVE rows only; the Events section warns "N other live announcements also show on some of these events".
- **A BANNER, not a Feed post** (decided 2026-12-09). Title, optional message, image, button to the promoted event (`linkedEventId`) or a typed link, "show until" (prefilled from the promoted event's effective end). Rendered by `src/components/events/EventAnnouncementBanner.tsx` above the Back row in `HostedEvents.tsx`, from the `announcement` prop `[slug].tsx` getServerSideProps resolves with **`liveAnnouncementForEvent`** (`src/lib/event-announcements-server.ts`, never throws → no banner). Newest live one wins; the promoted event's own page never shows it. Visible to EVERY visitor of those pages.
- **NOT closable (2026-12-11, user decision)** — no ✕ on the banner or any slide; a live promotion stays visible, the admin turns it off. The old `jetzy_announce_dismissed:<id>` localStorage memory and `announcementDismissKey` are gone (stale keys in browsers are ignored). Banner renders server-side now (no hidden-until-mounted step). **Compact on a phone** so the event's own media still shows on the first screen: image `max-h-32` (desktop unchanged: side image `sm:w-56`), padding `p-3`, title `text-base`, date/place + message `text-xs`, message 2 lines (3 from `sm`), smaller chips/button; `mb-8` under the slider on a phone (`sm:mb-6`).
- **Own collection `admin-event-announcements`** (`src/models/admin/event-announcements.ts`) — never a field on `events` (shared with mobile). Index `{ eventIds, isActive }` via `scripts/create-event-announcement-index.ts`, once per DB. Pure rules in `src/lib/event-announcements.ts` (`announcementIsLive`, limits, `normalizeAnnouncementLink`).
- **Email = BOOKED guests only** (decided) — `collectAttendees(eventIds, ["booked"])`, so `checked_in` counts and pending/cancelled don't; one email per address across all chosen events. **No push** — nothing in this repo can push. Same layout as Email Attendees (`buildBlastHtml`), sent as "Jetzy", **promotional** (`promoMailOptions` + Unsubscribe). Test send: `api/admin/announcements/test-send` (shared `blast-test:` limit, records nothing).
- **Sent ONCE** — the list is built server-side at start and `emailStatus` flips to `"sending"` with a conditional update (double click / second admin / cron can't start twice); each round takes `batchLockUntil`, sends in chunks of 50, records sent/failed per row; nothing pending → `"sent"`. (Paced — see below.) Email fields are locked once sending starts (PUT ignores them); the banner stays editable. Delete is soft and only hides the banner.
- Past-event list: `api/admin/announcements/events` — `getEventStatus === "past"`, drafts excluded, and **only events CREATED BY AN ADMIN / super admin** (CEO, 2026-12-09; owner role looked up in `Users` + `EventUsers`, `isAdminRole`). A host's event never appears. Events with no known creator (no `ownerId` — pre-ownership — or a deleted owner) come back `creatorUnknown: true` and are hidden unless the admin ticks "Include older events with no creator recorded" (staging: 40 admin, 23 unknown, 99 host). Each row carries `year` (start date in the EVENT'S zone); the page has year chips (All years / 2026 / 2025 …) and "Select all" acts on the year shown. Recipient count: `POST api/admin/announcements/recipients` (POST — hundreds of ids).
- **Scheduling + pacing (2026-12-10).** An admin can **Schedule…** the email (date/time in their zone, ≤90 days, ≥1 min ahead) — `POST/DELETE api/admin/announcements/[id]/schedule`, `emailStatus: "scheduled"`, `scheduledAt` + `scheduledBy(Email)`; the email stays editable and the guest list is taken when it STARTS. **At most 200 emails per hour ACROSS ALL announcements** (`ANNOUNCEMENT_ROUND_SIZE` / `ANNOUNCEMENT_ROUND_GAP_MS`), for SendGrid's sake: Send now sends the first round (≤200, less if another announcement used the hour), the rest go one round an hour (`nextRoundAt`). The hour's allowance is computed from `lastRoundAt` + `lastRoundCount` on the announcements themselves (`hourlyAllowance`). **One implementation: `src/lib/announcement-send-server.ts`** (`startAnnouncementSend`, `runAnnouncementRound`) — used by `[id]/send.ts` and the cron. The page no longer loops; it shows progress, next round, and an "overdue" warning 20 min past due.
- **`GET /api/cron/announcements`** starts due schedules and sends due rounds. Auth `Authorization: Bearer <CRON_SECRET>` (what Vercel Cron sends); **no `CRON_SECRET` = refuses everything**. Pacing is in the data, so trigger frequency only sets granularity. **Trigger: `vercel.json` `crons`, every 15 minutes** (team is on Vercel **Pro**, confirmed 2026-12-10 — Hobby would fail the deploy on a sub-daily cron). Vercel runs crons on **PRODUCTION deployments only** and sends `Bearer $CRON_SECRET` itself; `CRON_SECRET` must be set per project. A Preview deployment never gets the cron — test there by calling the url with the secret by hand.

## Feature: Client crash reporting + crash screen (2026-12-16)
Vercel's runtime logs only see the server, so a crash in a visitor's browser ("Application error: a client-side exception has occurred") left no trace.
- `src/components/misc/AppErrorBoundary.tsx` wraps the WHOLE app in `_app.tsx` — providers, session sync, analytics, profile gate and `_app`'s own hooks (`AppShell`). It was first placed inside the providers, and a crash in that shell escaped it: Next then rendered our error page inside the same broken shell, failed again, and fell back to its bare "Application error" (what HolidayParty guests saw, with nothing logged). Reset when the PATH changes, not the query.
  - Render crash → "Something went wrong" with **Reload page** / **Go to events** (plain inline styles so it renders even if a provider crashed).
  - Code file failed to download (`ChunkLoadError`: weak signal or a tab older than the deploy) → ONE automatic reload; a second within 60 s shows the screen (`sessionStorage` key `jetzy:crash-reload-at`), so it can't loop.
  - Also reports `window` errors (noise filtered) and rejected promises that are chunk-load failures.
- `installGlobalErrorReporting()` runs at `_app` module load (before React renders), so even a crash that takes the whole tree down is reported.
- `src/lib/client-error-report.ts` → `POST /api/client-errors` (`sendBeacon`, max 5 reports per page, deduped).
- The route logs one `console.error` line: **search Vercel logs for `[client-crash]`**. Carries kind, error, page, referrer, user agent (iOS version), viewport, signedIn, account **id** (never the email), deployment, stack, component stack. No DB writes.

## Invite search: location + interest filters (2026-12-17)
- **Manage → Invite Guests → Search Jetzy Users** has a **Filters** button: Location (Anywhere / Near this event — the event's own `coordinates` pin, hidden for pre-pin events / Near a city… via `useCityAutocomplete(..., { anyCountry: true })`) + Within 10/25/50/100/250/500 miles, and Interests (`InterestsSelector` with `allowCreate={false}` — a filter must never add to the shared taxonomy). Filters alone are a valid search (Search is enabled with an empty name); changing a filter after a search re-runs it (400 ms debounce); results page with **Load more** (`pagination.nextPage`).
- **Backend contract** (Arsalan, backend commit `31bc8053`, on backend STAGING 2026-12-15 — NOT on backend prod yet; prod ignores the params, so filters do nothing there until it ships): `GET /v2/events/{eventId}/users` takes `location=lat,lng`, `distance` (miles, default 50, CLAMPED to 500), `interests` (ids — category or sub-category — comma-separated, ANY match). A location filter LEAVES OUT users with no saved location; each user's `distance` is then METERS from the picked point (without a filter it is from the HOST's profile location — so the UI only shows distance while a location filter is on). Response shape unchanged (`users`, `pagination`, `isInvited`, `isMember`).
- Pure helper `src/lib/invite-user-filters.ts`: `inviteFilterParams` (client), `readInviteFilterQuery` (the proxy `search-users.ts` validates before forwarding — a malformed filter is a 400 the modal shows, never silently dropped, which would widen the search while the UI still shows the filter), `inviteDistanceLabel` ("< 0.1 mi" — many app users sit on a city's centre point).
- The backend's `/users` route has NO auth middleware — any token answers; our proxy is where host access (`canHost` messaging/albums) is enforced.
- Verified locally against backend staging through the proxy: no filter 22,701 users; NYC 25 mi 3,469; Lahore 50 mi 148; interest "food" 12,055; food + NYC 500 mi 2,936. Location searches take ~10–12 s on backend staging.
