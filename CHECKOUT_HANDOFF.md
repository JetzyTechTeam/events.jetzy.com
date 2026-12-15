# Checkout handoff — every ticket type, app or web, and the booking flow after it

**Revision 1 — 2026-12-15.** Written for the mobile front-end and back-end engineers.

This is the entry point for **buying a ticket**. It covers:

- every **ticket type** the platform sells and how to recognise it;
- for each type, the **two ways** the app can sell it — hand the buyer to our web checkout, or
  build the checkout **natively** in the app — so **you decide per type**;
- what a booking looks like afterwards and **everything that can happen to it**.

Companion contracts (still valid, this document points into them instead of repeating them):

| Document | Covers |
|---|---|
| `BOOKING_FLOW.md` (Rev 3) | everything that happens to a **booking**: data model, approve, edit, cancel, waiting list, check-in, emails, helper code to port |
| `TICKET_SCHEMA.md` (Rev 12) | the **ticket** sub-document: create/update rules, prices, memberships, capacity, bids, what a buyer sees on a ticket card |

Rules of the road (same as the other two documents):

- **MUST / MUST NOT** are hard rules. Most exist because breaking them charges someone the wrong
  amount, and **this platform issues no refunds** — a wrong charge cannot be repaired.
- Every rule names the web file that implements it (`src/…`). **When this document and the code
  disagree, the code wins** — tell us and we fix the document.
- Same MongoDB, same Stripe account as the web. A booking made in the app must be
  **indistinguishable** from one made on the web: same documents, same statuses, same Stripe calls.

---

## Contents

0. [Decide: app or web, per ticket type](#0-decide-app-or-web-per-ticket-type)
1. [Ticket types catalogue](#1-ticket-types-catalogue)
2. [Option W — hand the buyer to the web](#2-option-w--hand-the-buyer-to-the-web)
3. [Option N — native checkout in the app](#3-option-n--native-checkout-in-the-app)
4. [Web endpoints the app may call](#4-web-endpoints-the-app-may-call)
5. [The booking after checkout — full lifecycle](#5-the-booking-after-checkout--full-lifecycle)
6. [Statuses and guest wording](#6-statuses-and-guest-wording)
7. [Emails](#7-emails)
8. [Test matrix](#8-test-matrix)
9. [What changed since BOOKING_FLOW.md Rev 3](#9-what-changed-since-booking_flowmd-rev-3)

---

## 0. Decide: app or web, per ticket type

**Option W — web handoff.** The app opens the event's web page in the system browser; the buyer
picks, verifies their email, pays on Stripe and taps "Return to Jetzy App". The app re-reads the
booking. **Works today for every ticket type, no back-end work.** (§2)

**Option N — native.** The app shows its own checkout and **your back-end** creates the booking
(and the Stripe payment) in the shared database. Our `/api/checkout*` routes **cannot be called by
the app** — they only accept a NextAuth browser session cookie (§3.0). So native means
re-implementing the rules in §3 on your side.

You may mix: e.g. native for free tickets, web for anything with a card. The app can tell the type
from the ticket fields alone (§1), so it can route each "Get tickets" tap.

| Type (§1) | Native effort | Native risk | Notes |
|---|---|---|---|
| A Free | **Small** — no Stripe | Low | Good first native candidate |
| B Free + approval | Small | Low | Must re-read approval from the stored ticket |
| C Paid | Medium | Medium | Easiest native way: Stripe Checkout Session + our webhook (§3.3a) |
| D Paid + approval (card hold) | Medium | **High** | Manual capture, 7-day hold, approval moves money |
| E Bid / bid-only | Medium | High | Always a card hold; strict server rules |
| F / G / H Ticket that sells a membership (Premium / Concierge), incl. free months | **Large** | **High** | Subscriptions, upgrades, "already a member", caps. **Apple's App Store rules may require In-App Purchase for digital subscriptions sold inside an iOS app — check with your App Store review before selling these natively.** Web handoff avoids the question |
| I Referral code, J questions, K capacity, L waiting list | Part of whichever path you build | — | Apply to every type above |

Whatever you choose, **everything after the booking exists** (approve, edit, cancel, check-in…) is
the app's job and is unchanged — `BOOKING_FLOW.md` §7–§11.

---

## 1. Ticket types catalogue

### 1.1 The fields that decide a type

Ticket sub-document = `eventTicketsSchema`, `src/models/events/index.ts:7-120` (full contract:
`TICKET_SCHEMA.md` §1). The ones that decide how a ticket is sold:

| Field | Meaning |
|---|---|
| `price` | Normal price in dollars. **0 = free**, otherwise **≥ 0.50** (Stripe minimum) |
| `stripeProductId` | Despite the name, a Stripe **price** id. The order row's `priceId` must equal it |
| `requireApproval` | **Tri-state**: `true` / `false` override the event; **absent = inherit `event.requireApproval`** (`src/lib/ticket-approval.ts:30-33`) |
| `quantity` | **Tri-state**: absent = unlimited, `0` = none available, `n` = n in total. Remaining is **counted from bookings**, never stored |
| `pricingMode` | `"bid"` = also takes bids. Absent = no bids |
| `bidSuggested`, `bidShowSuggested` | Optional suggested bid; `bidShowSuggested: false` hides it from guests |
| `memberships` | `["premium"]`, `["concierge"]` (or both on legacy tickets). Absent → legacy `includesPremium`; `[]` = none |
| `membershipInterval` | `"year"`, else monthly |
| `membershipFreeMonths` | 0–12 free months, no code needed |

Event fields that matter: `requireApproval` (default `false`), `capacity` (0 = unlimited,
event-wide ceiling, still enforced), `privacy`, `adminApprovalStatus`, `questions[]`
(`ticketIds` scopes a question), `startsOn` / `endsOn`, `isDeleted`.

### 1.2 The types

**One ticket type per order.** The web's ticket list is single-select
(`src/components/EventTicketsComponent.tsx:411-414`); quantity is chosen with a stepper.

| | Type | Detected by | Path | Booking written |
|---|---|---|---|---|
| **A** | Free | `price` 0, approval resolves `false`, no membership owed | Free (no Stripe) | `confirmed`, no `payment` |
| **B** | Free + approval | `price` 0, approval resolves `true` | Free | `pending`, no `payment` |
| **C** | Paid | `price` > 0, approval `false`, no membership owed | Stripe, shape A | `confirmed`, `payment.status: "captured"` |
| **D** | Paid + approval | `price` > 0, approval `true` | Stripe, shape B (card **hold**) | `pending`, `payment.status: "authorized"`, `authExpiresAt` ≈ +7 days |
| **E** | Bid | order row `pricingMode: "bid"` + `bidAmount` on a ticket with `pricingMode: "bid"` | Stripe, shape F (always a hold) | `pending`, `authorized`, `bidAmount` set |
| **E′** | Bid-only | `pricingMode: "bid"` and `price` 0 / absent | Bids only — a normal order is refused | as E |
| **F** | Ticket + membership | `memberships` non-empty and the buyer doesn't already hold it | Stripe, shape C (+ hold if approval) | `confirmed`/`pending`, `payment.memberships[]` rows |
| **G** | Free ticket that sells a membership | `price` 0 + membership owed | Stripe (a card is needed) — shapes C, D or E | as F |
| **H** | Free months | `membershipFreeMonths` and/or a referral code's `freeMembershipMonths` | Shapes D / E when nothing is due today | as F; trial rows |

Modifiers that apply on top of any type:

| | Modifier | Rule (web file) |
|---|---|---|
| **I** | Referral code | Unique **per event** — always look up `{ code: CODE.toUpperCase(), eventId }`. `ticketIds` scopes it to some tickets (absent = all; a list whose tickets were all deleted covers **nothing**). Discount only on covered tickets. Never on bids. (`src/lib/referral-validation.ts`, `referral-ticket-scope.ts`) |
| **J** | Custom questions | A question applies when it has no `ticketIds` or any selected ticket is listed. Required ones must be answered; answers to questions that don't apply are dropped. (`src/lib/question-ticket-scope.ts`) |
| **K** | Capacity | Per-ticket `quantity` and event `capacity` both apply. Counted from bookings excluding `cancelled`, `rejected`, `failed` **and `pending`** — a pending request holds no seat. "Only 1 left" badge only at 1. (`src/lib/ticket-availability.ts`, `ticket-quantity.ts`) |
| **L** | Waiting list | Offered only when checkout answers `atCapacity`. Never for bids or bid-only tickets. (`src/pages/api/waiting-list/add.ts`) |
| **M** | Approval inheritance | Ticket `true`/`false` wins; absent inherits the event; a bid row is always `true`. (`src/lib/ticket-approval.ts`) |
| **N** | Private event | Unlisted, **not** invite-only — anyone with the link may book. |
| **O** | Event awaiting admin approval | `privacy === "public" && adminApprovalStatus === "pending"` → cannot be booked (403). (`src/lib/event-approval.ts`) |
| **P** | Ended event | The web hides tickets once the event has ended (hosts still see them). |
| — | `premiumEvent` | A badge / filter tag only. **No members-only gate exists.** |

**Limits and forbidden combinations**

- Price 0 or ≥ $0.50; a priced order totalling < $0.50 after discount is refused.
- Bid: `≥ 2.00`, `≤ 999999.99`, at most 2 decimals; **1 seat**, **alone** on the order, **no
  referral code**, **never free**, **no waiting list**; at most **5 bids per email per ticket**
  (every bid counts, whatever happened to it). (`src/lib/ticket-bid.ts`, `src/lib/bid-limit.ts`)
- A ticket that takes bids sells **no membership**.
- Memberships: at most **2 per order** and **2 per email per event** per membership product
  (cancelled orders still count; `failed`/`rejected` don't). (`src/lib/premium-ticket-limit.ts`)
- Concierge **includes** Premium: a ticket selling both bills Concierge only; a Concierge member
  counts as a Premium member. A **monthly** Concierge member on a **yearly**-Concierge ticket is
  **upgraded** (charged the yearly price, no free months). (`src/lib/memberships.ts`,
  `src/lib/premium-bundle.ts`)
- Free months: ticket months vs code months — **the larger wins, they never stack**; a code's months
  apply to **Premium only**. (`resolveFreeMonthsForKey`, `premium-bundle.ts`)

---

## 2. Option W — hand the buyer to the web

Works for **every** type in §1. Full detail: `BOOKING_FLOW.md` §5.0.

1. Open in the **system browser** (never a webview):
   `https://events.jetzy.com/<URL-encoded slug>?src=app` (the event id works in place of the slug).
   Always add **`src=app`**, logged in or not — it is how the web offers the way back.
   Optional extras:
   - `&buy=1` — pre-selects the ticket when the event has only one;
   - `&ref=<CODE>` — pre-fills a referral code;
   - `&mk=<tag>` — credits a marketing link.
2. On the web the buyer: picks a ticket and quantity (or places a bid) → enters name, email, phone →
   **confirms their email with a 6-digit code** if they aren't signed in as that email → answers
   questions → agrees to terms → pays on Stripe (paid types) or is booked directly (free types).
3. On the confirmation page an app buyer sees **"Return to Jetzy App"**:
   ```
   https://jetzy.com/jetzy_event?eventId=<id>&bookingRef=<JZ-…>&status=<confirmed|pending_approval|cancelled>
   ```
   It is a link the buyer **taps** — the web never auto-redirects (iOS ignores a script-initiated
   universal link and the fallback URL is a 404). `cancelled` = they backed out of payment. The
   button only appears where the web has `NEXT_PUBLIC_APP_RETURN_URL` set.
4. Back in the app, **re-read the booking** (by `bookingRef`, or the user's bookings). A paid
   booking is written when Stripe confirms, which can take a few seconds — **retry briefly** before
   showing "no booking".

Reference: `src/lib/app-return.ts`, `src/pages/success.tsx`, `src/pages/cancel.tsx`,
`src/components/EventCheckoutModel.tsx`.

---

## 3. Option N — native checkout in the app

### 3.0 Architecture

- Our checkout routes read **only** the NextAuth session cookie (`getServerSession`,
  `src/pages/api/checkout/index.ts:205`, `free-events.ts:115`); a Bearer header is ignored and a
  request without a cookie gets **401 `{ needsVerification: true }`**. So: **your back-end**
  implements checkout against the shared MongoDB + Stripe.
- **Identity.** The web requires the checkout email to be *proven* (`sessionMayBookAs`,
  `src/lib/checkout-identity.ts`). The app has an authenticated user — **book under that user's own
  email**. Booking for someone else's email is an admin-only action.
- **Never trust the request** for prices, approval, membership or interval — re-read every one from
  the stored event. (Note: the web's free path currently honours a `requireApproval` flag sent in
  the request body — **do not copy that**; resolve approval from the stored ticket with
  `ticketRequiresApproval`, `src/lib/ticket-approval.ts`.)
- **Creating the user.** Find-or-create the `Users` account for the checkout email
  (case-insensitive). Write `usersettings` defaults **only when the settings row is created**
  (`$setOnInsert`) — never reset an existing member's settings (`b9059a6`, `src/lib/user-utils.ts`).
- `bookingRef` = `"JZ-" + 20 random characters`; unique index on `Bookings.bookingRef`.

### 3.1 Checks before anything is written (every path, in this order)

First failure is the reply. Messages are the web's, verbatim — use them so both platforms read
the same.

| # | Check | Reply |
|---|---|---|
| 1 | `tickets` and buyer present; buyer has `firstName`, `lastName`, `email` | 400 "Invalid user data" |
| 2 | Terms accepted | 400 "You must agree to the Terms & Conditions to register." |
| 3 | Event exists, `isDeleted` not true | 404 "Event not found" |
| 4 | Event not awaiting admin approval (§1.2 O) | 403 "This event is awaiting admin approval and can't be booked yet." |
| 5 | Referral code (if any) valid for this event and these tickets | 400 "Invalid or inactive referral code" / "Referral code has reached maximum uses" / "This code doesn't apply to the tickets you selected" |
| 6 | Every row's ticket id belongs to the event and its `priceId` equals the stored `stripeProductId` | 400 "One of the selected tickets is no longer available. Please refresh and try again." |
| 7 | Normal row on a **bid-only** ticket | 400 "This ticket only takes bids — place a bid to book it." |
| 8 | Bid rules (§1.2 E) | 400 "This ticket isn't taking bids. Please refresh and try again." / "A bid is for one seat. Place one bid at a time — you can bid again for another seat." / "Referral codes don't apply to bids." / "Bids start at $2.00 — please enter $2.00 or more." / "The highest bid is $999,999.99 — please enter $999,999.99 or less." / "A bid can have at most 2 decimals." / "You've placed 5 bids on this ticket — that's the most one person can place." |
| 9 | Membership caps | 400 "You can buy at most 2 {Label} tickets in one order." / "You've already bought the maximum of 2 {Label} tickets for this event." / "You can buy N more {Label} ticket(s) for this event." |
| 10 | Required questions that apply to the selection | 400 `Required question "{title}" is missing an answer.` |
| 11 | **Capacity** (§1.2 K) | **200, `status: true`**, `data: { atCapacity: true, availableCapacity, requestedTickets, ticketId, ticketName, reason, eventName, eventId, isClosed: false }`, message `"{reason} Would you like to join the waiting list?"` — **check `data.atCapacity` before `status`** |
| 12 | Priced total < $0.50 | 400 "This order comes to $X.XX. Payments must be at least $0.50 — please contact the host." |

Web source: `src/pages/api/checkout/index.ts:159-570`, `free-events.ts:88-323`,
`src/lib/ticket-bid.ts:136-146`, `src/lib/premium-bundle.ts:370-383`, `src/lib/ticket-quantity.ts:72-76`.

### 3.2 Free path — types A and B (no Stripe)

Use it when the discounted total is **exactly 0** and **no membership is owed** (a free ticket
that sells a membership the buyer doesn't hold goes to Stripe — type G). Never for a bid.

1. Rebuild every price from the event (`buildTicketPricing`, `src/lib/ticket-pricing.ts`); abort on
   an unknown ticket or quantity ≤ 0.
2. Checks §3.1.
3. Write the booking:
   ```jsonc
   {
     "eventId": "…", "bookingRef": "JZ-…",
     "bookerUserId": "<app user id>", "checkoutUserId": "<Users id for the email>",
     "customerName": "First Last", "customerEmail": "…", "customerPhone": "…",
     "tickets": [{ "ticketId": "…", "quantity": 2 }],
     "subTotal": 0, "total": 0, "discountAmount": 0,
     "referralCode": "…?", "customAnswers": [{ "questionId": "…", "answer": … }],
     "acceptedTerms": true, "acceptedTermsAt": "<now>",
     "status": "confirmed" | "pending"        // pending = approval required
     // NO "payment" sub-document on a free booking
   }
   ```
4. **Confirmed (A):** `EventTracker.bookedTickets += quantity`; referral `usageCount + 1` **only if
   the code actually discounted something**; add the buyer to the event's members; sync to the event
   chat; reactivate any cancelled membership the ticket sells (`BOOKING_FLOW.md` §7.4b); email the
   **ticket confirmation with QR** (QR content = the `bookingRef` string); notify the host of the sale.
5. **Pending (B):** email the guest "request received"; notify the approver (`BOOKING_FLOW.md` §12).
   **Don't** touch the tracker or the referral count — that happens at approval.

Web reference: `src/pages/api/checkout/free-events.ts:343-489`.

### 3.3 Paid, hold and bid — types C, D, E (Stripe)

Pick **one** of these two ways, per order — never both for the same order.

**(a) Recommended: create a Stripe Checkout Session exactly like the web, and let our webhook write
the booking.** Our webhook fulfils **every** `checkout.session.completed` that carries
`metadata.bookingRef` (`src/pages/api/webhooks/stripe.ts:451` →
`fulfillCheckoutSessionById`, `src/lib/checkout-fulfillment.ts`). It writes the booking, sends
every email, counts the tracker and the code, and is idempotent on `bookingRef`. Your back-end only
validates (§3.1), creates the session, and opens `session.url` (in-app browser sheet is fine here —
it's Stripe's page, not ours). Set `success_url` / `cancel_url` to your own deep links.

**(b) In-app payment (Stripe PaymentSheet / PaymentIntent).** No Checkout Session → our webhook
does **not** write the booking. Your back-end writes it itself, exactly per `BOOKING_FLOW.md` §5.4
(fields, statuses, `payment` sub-document, `authExpiresAt` from
`latest_charge.payment_method_details.card.capture_before`, falling back to +7 days) and does
every side effect in §3.2 step 4 / 5. **Do not** put our `bookingRef` metadata on any Checkout
Session in this mode, or both systems will try to write it.

Either way, **hold expiry is already handled by our webhook** (`payment_intent.canceled` with
`cancellation_reason: "automatic"` → `payment.status: "expired"`, booking `failed`, guest + inbox
emailed — `stripe.ts:470-521`). Don't handle it again.

#### Session metadata (way a) — values ≤ 500 characters each

`bookingRef`, `eventId`, `firstName`, `lastName`, `email`, `phone`,
`tickets` (JSON `[{id,name,price,quantity}]`), `requiresApproval` (`"true"`/`"false"`),
`acceptedTerms`, `acceptedTermsAt`, `ticketSubtotal`, `ticketTotal`, optional `bookerUserId`,
`checkoutUserId`, `referralCode`, `referralDiscountPercentage`, `referralSubtotal`,
`marketingLinkId`, `bidAmount`, one `ans_<questionId>` per answer; membership orders add
`purpose: "ticket+membership"`, `membershipUserId`, `memberships` (JSON). Set
`client_reference_id` to the 20 characters after `JZ-`. (`index.ts:643-689`)

#### The session shapes

| Shape | Type | Parameters |
|---|---|---|
| **A** Paid now | C | `mode: "payment"`, `customer_email`, `line_items: [{ price: <stripeProductId>, quantity }]`, referral `discounts` (below). No `payment_intent_data`. |
| **B** Approval hold | D | A + `submit_type: "book"` + `payment_intent_data: { capture_method: "manual", description: "Approval hold — <event>", metadata: { bookingRef, eventId, requiresApproval: "true" } }` + `custom_text.submit` saying they won't be charged now |
| **F** Bid | E | B, with the line item replaced by `price_data: { currency: "usd", unit_amount: <bid in cents>, product: <product of the stored price — stripe.prices.retrieve(stripeProductId).product> }`, `quantity: 1`; metadata `bidAmount` (2-decimal string), `requiresApproval: "true"` |

Referral discount on Stripe = a coupon (`percent_off`, `duration: "once"`, name ≤ 40 chars); when
the code is scoped to some tickets, `applies_to.products` = the covered tickets' **products**.

**Booking written** (by our webhook in way a, by you in way b):
`status` = `confirmed` when paid now and no approval is needed, otherwise `pending`;
`payment.status` = `captured` (C) or `authorized` (D, E); `subTotal` / `total` from
`ticketSubtotal` / `ticketTotal` (never `session.amount_total`); `bidAmount` on bids.

### 3.4 Tickets that sell a membership — types F, G, H

Fully specified in `BOOKING_FLOW.md` §5.2–§5.4 and §7.4, `TICKET_SCHEMA.md` §6–§6b. **We recommend
the web handoff for these** (App Store rules, and the most money-moving logic on the platform).
If you build them natively you MUST port, line for line:

- `heldMemberships` (what the checkout **email** already holds — entitlements, so Concierge counts
  as Premium) + a Stripe check per customer (`active` / `trialing` only) — `BOOKING_FLOW.md` §7.4a;
- `splitBundleCharges` (`src/lib/premium-bundle.ts`): `toCharge` / `alreadyHeld` / `included` /
  `upgrades`;
- one Stripe **Customer** per user (`resolveStripeCustomerForUser`);
- the price for the ticket's interval: `findMembershipPriceForInterval(key, "year") ||
  getMembershipPrice(key)`;
- session shapes:

| Shape | When | Parameters |
|---|---|---|
| **C** Ticket + membership | something chargeable today | `mode: "payment"`, `customer`, ticket lines + one `price_data` line per membership first period (`quantity: 1`), `payment_intent_data.setup_future_usage: "off_session"`; with approval also `capture_method: "manual"`. Membership lines with free months are left out |
| **D** Free ticket + one free-month Premium | nothing due today, exactly one trial membership, it is Premium (not Concierge), **no approval**, ticket subtotal genuinely 0 | `mode: "subscription"`, `line_items: [{ price: <membership price> }, …ticket lines]`, `subscription_data.trial_end`, `subscription_data.metadata.membershipKey` |
| **E** Free months, other cases | nothing due today, trial membership(s), not D | `mode: "setup"`, `customer`, `setup_intent_data.metadata`, `custom_text` stating what is free, until when, what is charged after |
| — | nothing chargeable and no trial | no session — book through the free path (§3.2) |

- The subscription is **started at fulfilment** (or at approval for a held order) by
  `startMembershipSubscription` (`BOOKING_FLOW.md` §7.4); a failure marks that membership row
  `failed` and **never** undoes the booking. One welcome email per membership created.
- **Approval + setup mode (shape E with approval).** Intended behaviour: the booking stays
  `pending`, no ticket is issued and no membership starts until the host approves. **The web
  currently mis-handles this case** (it issues the ticket and starts the membership at checkout
  while the booking reads `pending`); we are tracking it. Implement the intended behaviour.

### 3.5 Waiting list, marketing links

- **Waiting list:** when §3.1 check 11 answers `atCapacity`, offer to join. Write a `waiting-list`
  entry (dedupe on event + email) or call our public route (§4). A host approving it later creates
  a **confirmed booking with no `payment`** (`BOOKING_FLOW.md` §10).
- **Marketing links:** to credit an app sale to a tracked link, send/write `marketingLinkId` (and
  `marketingLinkTag`) — only for a link **of that event that is on**; never refuse an order over a
  bad id (`BOOKING_FLOW.md` §5.6).

---

## 4. Web endpoints the app may call

These need **no session cookie** and are safe to use from the app for **reading** or the
waiting list. Response envelope: `{ message, status: boolean, code, data }`.

| Endpoint | Use | Reply |
|---|---|---|
| `GET /api/events/:eventId/availability` | Remaining seats per ticket and event-wide | Raw `{ eventLimit, eventSold, eventRemaining, tickets: [{ ticketId, name, limit, sold, remaining }] }` — `null` = unlimited. Pending requests are not counted. `no-store` |
| `POST /api/events/:eventId/referral-codes/validate` `{ eventId, code, ticketIds? }` | Preview a code (checkout re-validates) | 200 `{ code, ticketIds?, discountPercentage, freeMembershipMonths, isValid: true }`; 404 "Invalid or inactive referral code"; 400 "Referral code has reached maximum uses" / "This code doesn't apply to the tickets you selected" |
| `POST /api/premium/check-email` `{ email, eventId }` | What memberships an email holds, per-event allowances (for the disclosure) | `{ held, includedWith, upgrades, reactivations, sellsPremium, allowances: { key: { limit, used, remaining } }, isPremiumMember, … }`; 20/min per IP |
| `POST /api/waiting-list/add` `{ eventId, firstName, lastName, email, phone, tickets, eventName? }` | Join the waiting list | 200 "Added to waiting list successfully" / "Already on waiting list"; 400 "Missing required fields" / "Bids don't have a waiting list — choose the normal price to join it." / "This ticket only takes bids, so it has no waiting list." |
| `GET /api/checkout/confirm?session_id=` | After a Checkout Session (way 3.3a): fulfils it if the webhook hasn't yet and returns the booking | `{ session, event, requiresApproval, booking: { bookingRef, status, total, payment: { status, amount, authExpiresAt } } \| null }` |

---

## 5. The booking after checkout — full lifecycle

```
                    ┌──────────── guest cancels (until start) ──────────────┐
                    │                                                       ▼
 checkout ──► PENDING ── approve (all / fewer) ──► CONFIRMED ── cancel ──► CANCELLED
   │            │  │                                   │
   │            │  └── reject ──────────────► REJECTED │── edit (name; qty if free)
   │            └───── hold expires (7 days) ► FAILED  │── check-in (CheckIn doc / checked_in)
   └──────────────────────────────────────────────────►┘   (free / paid-now / waiting-list approve)
```

| Transition | Who may do it | Money | Emails | Spec |
|---|---|---|---|---|
| Checkout → `pending` | buyer | hold placed (D, E, F+approval) or nothing (B) | guest "request received" (+ hold amount, expiry); approver notice | §3 |
| Checkout → `confirmed` | buyer | captured (C, F) or none (A, G/H trial) | ticket + QR; host sale notice; membership welcome | §3 |
| Approve (all) | admin · owner · co-host with **Approvals** | **capture** the hold, re-checking capacity | ticket + QR; inbox notice on admin-owned events | `BOOKING_FLOW.md` §7.1 |
| Approve **fewer** | same | capture only the approved part | ticket + QR with the partial note | §7.2–§7.3 |
| Reject | same | **release** the hold | guest "not approved — not charged" | §7.5 |
| Hold expires | Stripe → **our webhook** | released by Stripe | guest "wasn't reviewed in time"; inbox | §7.5 — don't duplicate |
| Edit a pending request | admin · owner · co-host with **Approvals** | none until approval | none | §8.2 |
| Edit a confirmed booking | admin · owner · co-host with **Guests & bookings** or **Approvals** | quantity changes only on free bookings | none | §8.3–§8.4 |
| Guest cancels | the booker, until the event **starts** | release a hold; **a captured payment is never refunded** | cancellation receipt; host notice; inbox copy | §9.1, `canGuestCancel` |
| Host/admin cancels | admin · owner · co-host with **Guests & bookings** or **Approvals**, any time | same as above | same | §9.1 |
| Delete a record | admin · owner · co-host with **Guests & bookings** | — | — | §9.2 |
| Check in | admin · owner · co-host with **Check-in** | — | — | §11 |

**NO REFUNDS, EVER.** Never call `stripe.refunds.create`. Releasing an **uncaptured** hold is the
only "money back" the platform does. Cancelling a booking **never** cancels a membership.

Co-host permission check on the web: `canHost(event, user, module)` (`src/lib/event-hosts.ts`) —
§9 below.

---

## 6. Statuses and guest wording

**`booking.status`** — `pending | confirmed | cancelled | rejected | failed` are written; `approved`
and `refunded` exist in the enum but are only read; the mobile app writes `checked_in`.
**Classify by exclusion** — treat any status you don't recognise as live.

**`booking.payment.status`** — `authorized` (hold) · `capturing` · `captured` · `canceled` ·
`expired` · `failed`; **absent** = no money moved (reads as free). Free-path bookings have no
`payment` at all. Membership rows: `pending | active | failed`.

My Bookings badges (`src/components/BookingCard.tsx:29-40`): `confirmed`/`approved` → CONFIRMED ·
`pending` → **PENDING APPROVAL** · `cancelled` → CANCELLED · `rejected` → DECLINED · `failed` →
EXPIRED · `refunded` → REFUNDED · `checked_in` → CHECKED IN · unknown → CONFIRMED.

Copy the buyer sees (reuse it so both platforms match):

- Paid + approval, before paying: "Your card will be authorized for $X now but only charged if the
  host approves. The hold is automatically released if declined or if the host doesn't respond
  within 7 days."
- Bid: "Your card will be held for your bid of $X. You're charged only if the host accepts your
  bid; otherwise the hold is released automatically within 7 days. Bids need host approval — bids
  that are too low may not be approved."
- Free + approval: "Your registration is subject to host approval."
- After a pending paid order: "Request Submitted — Pending Approval / You have not been charged."
- Cancel dialog — hold: "You have not been charged. The $X hold on the card will be released
  immediately." · captured: "This booking is non-refundable. $X was paid for this booking and will
  NOT be returned to you."
- Guest cancel refused: "This booking is no longer active." · "This event has already started, so
  the booking can no longer be cancelled."

A **pending** guest gets **no QR** and does not see a location hidden "until booked". Booking
price displays read `bookingUnitPrice` (a bid shows the bid, not the ticket price).

---

## 7. Emails

Full table: `BOOKING_FLOW.md` §12. **A mail failure must never fail a booking, approval, capture
or cancellation.** If you build native checkout (§3.2 / way 3.3b), send the same content:

| Trigger | Web function (`src/lib/send-grid.ts` / `booking-notify.ts`) | To |
|---|---|---|
| Confirmed booking | `sendTicketConfirmation` (QR = `bookingRef`) | guest (+ `tech@jetzyapp.com`) |
| Confirmed sale | `notifyTicketSold` → `sendOrganizerSaleNotification` | owner (host-owned events) |
| Membership created | `sendTicketMembershipWelcome` → `sendMembershipStarted` | guest |
| Request submitted | `sendApprovalPending` | guest |
| Request submitted | `notifyApprovalRequest` → `sendAdminApprovalNotice` (kind `request`) | owner, or the Jetzy inbox on admin-owned events |
| Hold expired | `sendApprovalRejected({ reason: "expired" })` + `sendAdminApprovalNotice` (kind `expired`) | guest + inbox — **sent by our webhook** |
| Waiting list joined | `sendWaitingListNotification` | guest |

Co-hosts are **not** emailed about bookings — only the owner.

---

## 8. Test matrix

Run on **staging** (`jetzy-events.vercel.app`, Stripe test mode). Cards: `4242 4242 4242 4242`
(success), `4000 0000 0000 9995` (decline). For every row: check the booking document, the Stripe
dashboard, the emails, the guest's My Bookings, and the host's Approvals / Guests.

| # | Scenario | Expect |
|---|---|---|
| 1 | Free ticket, no approval | `confirmed`, no `payment`, ticket + QR email, tracker +qty |
| 2 | Free ticket, approval (ticket flag) | `pending`, "request received", approver notice, no QR, seat not consumed |
| 3 | Free ticket, approval inherited from the event (ticket flag absent) | as 2 |
| 4 | Paid ticket | `confirmed`, `captured`, ticket email, host sale notice |
| 5 | Paid + approval → approve | `pending`/`authorized` → `confirmed`/`captured` |
| 6 | Paid + approval → approve fewer (2 of 3) | captures 2 tickets' worth, partial note |
| 7 | Paid + approval → reject | `rejected`, hold released, not charged |
| 8 | Paid + approval → leave 7 days (or cancel the PaymentIntent in Stripe) | `failed`, `expired`, expiry emails from our webhook |
| 9 | Bid $25 on a bid ticket → approve | `bidAmount: 25`, captured $25 |
| 10 | Normal order on a bid-only ticket | refused "This ticket only takes bids…" |
| 11 | 6th bid by the same email | refused "You've placed 5 bids…" |
| 12 | Referral 20% scoped to one ticket, used on another | refused "This code doesn't apply…" |
| 13 | Required question unanswered | refused `Required question "…" is missing an answer.` |
| 14 | Buy the last seat twice | 2nd gets `atCapacity`, offer waiting list |
| 15 | Event public + `adminApprovalStatus: "pending"` | 403 |
| 16 | Premium ticket, buyer not a member | booking + membership row `active`, welcome email (or web handoff) |
| 17 | Premium ticket, buyer already Premium (or Concierge) | ticket only, no membership charge |
| 18 | Guest cancels a captured booking | `cancelled`, **no refund**, receipt says non-refundable |
| 19 | Guest cancels a pending hold | `cancelled`, hold released |
| 20 | Web handoff from the app (`?src=app`) for a paid ticket | "Return to Jetzy App" → app re-reads the booking |

---

## 9. What changed since BOOKING_FLOW.md Rev 3

1. **Co-hosts (2026-12-14).** `event.coHostIds` (every account id — `Users` + `EventUsers` — under a
   co-host's email), `event.coHostEmails` (lowercased invites, `select: false`),
   `event.coHostRoles[{ email, role, permissions }]` (`select: false`). A host action checks
   **`canHost(event, user, module)`** (`src/lib/event-hosts.ts:210`) — admin and owner always pass;
   a co-host passes only with that module in their role; a co-host with **no role entry has base
   access only**. Load the event with `ownerId coHostIds coHostRoles`.
   - Modules: `details`, `tickets`, `guests`, `approvals`, `checkIn`, `messaging`, `promotion`,
     `questions`, `albums`, `sales`.
   - Presets: Full access (all) · Event manager (all but `sales`) · Door staff (`checkIn`) ·
     Marketer (`messaging`, `promotion`, `sales`) · Custom.
   - Booking actions: approve / reject / edit a request → `approvals`; cancel and edit a booking →
     `guests` **or** `approvals`; delete a booking, waiting list → `guests`; check-in → `checkIn`;
     list an event's bookings → any of `guests`, `approvals`, `questions`, `sales`, `details`,
     `tickets`; ticket create/edit/delete → `tickets`.
   - Only the owner or an admin may delete the event or add / remove / re-role co-hosts.
2. **Invites become access at sign-in.** A co-host invite for an email turns into access when that
   person signs in: their account id is added to `coHostIds` on every event whose `coHostEmails`
   lists the email (`claimCoHostInvites`, `src/lib/event-hosts-server.ts`). **If the app has its own
   sign-in, do the same step there**, or invited co-hosts who sign in through the app never get
   access.
3. **Co-host emails never go to a client.** `coHostEmails` / `coHostRoles` are `select: false`; the
   event page's "Hosted By" shows names and photos only (owner, then co-hosts unless
   `event.hideCoHosts === true`). An app event screen should follow the same rule.
4. **Booked At** on host guest lists = `booking.createdAt` (when the booking or request was made).
5. Checkout no longer resets an existing user's `usersettings` (defaults on insert only) — §3.0.
