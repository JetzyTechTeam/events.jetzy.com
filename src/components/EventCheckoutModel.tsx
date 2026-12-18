import { Error } from "@Jetzy/lib/_toaster"
import { CreateCheckoutSessionThunk, getCheckoutStore, toggleCheckoutForm } from "@Jetzy/redux/reducers/checkoutSlice"
import { useAppDispatch, useAppSelector } from "@Jetzy/redux/stores"
import React, { useState, useEffect, useCallback, useRef } from "react"
import Spinner from "./misc/Spinner"
import { sendGAEvent } from "@next/third-parties/google"
import { AUTH_HOLD_DAYS, selectionRequiresApproval } from "@/lib/ticket-approval"
import { BID_APPROVAL_NOTICE, isBidOrderRow } from "@/lib/ticket-bid"
import { buildTicketPricing } from "@/lib/ticket-pricing"
import { membershipQuantityInSelection, premiumAllowanceMessage, resolveFreePeriodForKey, selectionMemberships, splitBundleCharges, selectionMembershipFreeMonths, selectionMembershipFreePeriod, selectionMembershipInterval, ticketMemberships } from "@/lib/premium-bundle"
import { freePeriodEndsAt, freePeriodFromRow, freePeriodLabel, freePeriodRowFields, hasFreePeriod, largerFreePeriod, type FreePeriod } from "@/lib/free-period"
import { REFERRAL_NOT_FOR_SELECTION_MESSAGE, referralAppliesToAllTickets, referralCoversTicket, referralEligibleSubtotal } from "@/lib/referral-ticket-scope"
import { MEMBERSHIPS, isMembershipKey, membershipLabelList, sanitizeMembershipKeys, type MembershipKey } from "@/lib/memberships"
import { membershipIncludesLine } from "@/lib/booking-membership-display"
import { ROUTES } from "@/configs/routes"
import { planPriceForInterval, useMembershipPlans } from "@/hooks/usePremiumPlan"
import { usePremiumStatus } from "@/hooks/usePremiumStatus"
import { signIn, useSession } from "next-auth/react"
import { sessionMayBookAs } from "@/lib/checkout-identity"
import { useHoldProfileGate } from "@/components/profile/ProfileGate"
import { StarIcon } from "@heroicons/react/24/solid"
import ReturnToAppButton from "./misc/ReturnToAppButton"
import CheckInQR from "./bookings/CheckInQR"
import { cameFromApp } from "@/lib/app-return"
import { trialEndsOn } from "@/lib/invite-trial"
import { useRouter } from "next/router"
import { useAnalytics } from "@/hooks/useAnalytics"
import { isPreviewQuery } from "@/lib/event-preview"
import { readMarketingTouch } from "@/lib/marketing-link"
import { questionsForSelection } from "@/lib/question-ticket-scope"
import { EMAIL_VERIFIED, VERIFY_CODE_FAILED, VERIFY_CODE_SENT, VERIFY_SKIPPED } from "@/lib/checkout-verification-events"

/**
 * "monthly" reads better than "every month" in the billing disclosure, but the interval
 * comes from Stripe and isn't guaranteed to be one of these — anything unrecognised falls
 * back to the literal phrasing rather than inventing an adverb for it.
 */
const RENEWAL_ADVERBS: Record<string, string> = { day: "daily", week: "weekly", month: "monthly", year: "yearly" }
const renewalAdverb = (interval: string) => RENEWAL_ADVERBS[interval] || `every ${interval}`

export default function EventCheckoutModel({ event, eventData }: { event: string; eventData?: any }) {
	// const [acceptTerms, setAcceptTerms] = useState(false)
	const { showCheckout, tickets, isLoading } = useAppSelector(getCheckoutStore)
	const dispatch = useAppDispatch()
	const [phoneError, setPhoneError] = useState("")
	const [waitingListData, setWaitingListData] = useState<any>(null)
	const [showWaitingList, setShowWaitingList] = useState(false)
	const [waitingListRegistered, setWaitingListRegistered] = useState(false)
	const [customAnswers, setCustomAnswers] = useState<Record<string, any>>({})
	const [noAccount, setNoAccount] = useState<Record<string, boolean>>({})
	const [noAccountNote, setNoAccountNote] = useState<Record<string, string>>({})
	const [liveEventData, setLiveEventData] = useState<any>(eventData || null)
	// "verify" sits between details and questions: the buyer proves the checkout email with a code,
	// which creates their Jetzy account and signs them in (CEO, 2026-11-18).
	const [checkoutStep, setCheckoutStep] = useState<"details" | "verify" | "questions">("details")
	const [verifyOtp, setVerifyOtp] = useState("")
	// Which code was sent — the backend's login code ("jetzy") or our outage fallback ("portal").
	const [verifyVia, setVerifyVia] = useState<"jetzy" | "portal" | undefined>(undefined)
	const [verifyError, setVerifyError] = useState<string | null>(null)
	const [verifyBusy, setVerifyBusy] = useState(false)
	const [verifyCooldown, setVerifyCooldown] = useState(0)
	const [freeRegistrationSuccess, setFreeRegistrationSuccess] = useState(false)
	// Set on a confirmed free registration; the page reloads when the pop-up closes.
	const reloadOnCloseRef = useRef(false)
	const [pendingApproval, setPendingApproval] = useState(false)
	// The free path never leaves the origin, so unlike a Stripe purchase there is no /success
	// page to read the reference off — it has to be kept here to name it on the way back to the app.
	const [freeBookingRef, setFreeBookingRef] = useState<string | undefined>(undefined)
	const [acceptedTerms, setAcceptedTerms] = useState(false)
	// The T&C checkbox sits at the bottom of a long scrolling form, so a buyer who misses it
	// has no idea why nothing happens. Surfaced in the PINNED header, which never scrolls away.
	const [termsError, setTermsError] = useState(false)
	const termsRef = useRef<HTMLLabelElement | null>(null)
	// The buyer has already used part of their Premium allowance for this event.
	const [allowanceError, setAllowanceError] = useState(false)

	// Checkout funnel instrumentation — the last stage before money.
	//
	// `booking_start` (fired by EventTicketsComponent) only says the modal OPENED. Everything
	// between opening it and a booking row appearing was invisible: the form filled in, the
	// button pressed, and then Stripe or a validation rule refusing. `checkout_submit` marks
	// the press, so the gap between "submitted" and "booked" is finally measurable.
	//
	// Suppressed under `?preview=1`, like every other tracker on this page.
	const checkoutRouter = useRouter()
	const { trackEventInteraction } = useAnalytics()
	const trackCheckout = (type: string, metadata?: Record<string, unknown>) => {
		if (isPreviewQuery(checkoutRouter.query)) return
		const id = (tickets[0] as any)?.eventId || eventData?._id
		if (!id) return
		// Fire and forget — never let analytics stand between a buyer and their ticket.
		trackEventInteraction(String(id), type, metadata).catch(() => {})
	}

	// State for form data
	const [formData, setFormData] = useState({
		firstName: "",
		lastName: "",
		email: "",
		phone: "",
		referralCode: "",
	})

	// Does the current selection need host approval, and what will be held/charged?
	const selectionTotal = tickets.reduce((sum, t) => sum + ((t as any).price ?? 0) * ((t as any).quantity ?? 1), 0)
	const selectionNeedsApproval = selectionRequiresApproval(liveEventData, tickets as any)

	const [referralCodeValid, setReferralCodeValid] = useState<boolean | null>(null)
	const [referralCodeDiscount, setReferralCodeDiscount] = useState<number | null>(null)
	// Free months of Jetzy Premium the code grants. Separate from the percentage: a code may do
	// either, both, or neither, and one that gives only free months would otherwise preview as
	// "0% off" — a code that appears to do nothing.
	const [referralFreeMonths, setReferralFreeMonths] = useState<number>(0)
	// The tickets the code is scoped to (undefined = every ticket), and the server's reason when
	// it refused the code — "doesn't apply to the tickets you selected" is not "invalid".
	const [referralTicketIds, setReferralTicketIds] = useState<string[] | undefined>(undefined)
	const [referralError, setReferralError] = useState<string>("")
	const selectedTicketIds = tickets.map((t) => String((t as any).id ?? ""))
	const selectedTicketIdsKey = selectedTicketIds.join(",")
	// A bid ("name your price", `src/lib/ticket-bid.ts`): the price is the guest's bid, the card is
	// held for it and charged only if the host accepts. Decided by the ORDER ROW — the same ticket
	// bought at its normal price is an ordinary order. No referral code applies to a bid.
	const isBidOrder = tickets.some((t: any) => isBidOrderRow(t))
	// The questions asked for THESE tickets — a question may be set for specific tickets only
	// (`question-ticket-scope.ts`). The same rule both checkout endpoints enforce.
	const visibleQuestions: any[] = questionsForSelection(liveEventData?.questions || [], selectedTicketIds)
	// Answers to questions that are no longer asked (the tickets changed) are never sent.
	const answersToSend = () =>
		Object.entries(customAnswers)
			.filter(([qId]) => visibleQuestions.some((q: any) => String(q.id) === qId))
			.map(([qId, answer]) => ({ questionId: qId, answer }))
	const referralScope = { ticketIds: referralTicketIds }
	// Only the tickets the code covers are discounted — the same split `api/checkout` charges.
	const referralSubtotal = referralEligibleSubtotal(
		referralScope,
		tickets.map((t) => ({ id: String((t as any).id ?? ""), price: (t as any).price ?? 0, quantity: (t as any).quantity ?? 1 })),
	)
	const referralIsScoped = !referralAppliesToAllTickets(referralScope)
	const referralTicketNames = referralIsScoped
		? tickets.filter((t) => referralCoversTicket(referralScope, (t as any).id)).map((t) => (t as any).name).filter(Boolean)
		: []

	// Jetzy Premium membership sold with the ticket.
	//
	// Whether the buyer already has one follows the EMAIL TYPED BELOW, not the session — the
	// booking, the ticket and the Jetzy account all attach to that address, so it's the only
	// identity that can't disagree with itself. A guest who already subscribes isn't charged
	// twice, and a logged-in member who types someone else's address doesn't get that other
	// person's membership counted as their own. `src/lib/premium-eligibility.ts` has the full
	// reasoning; the server resolves it again the same way and stays authoritative.
	const { data: session } = useSession()
	// Verifying the email can sign in a brand-new account whose profile is empty; the profile form
	// must not pop up over checkout. It shows once the buyer is done (next page they visit).
	// Also held while the browser is on its way to Stripe: the pop-up closes a moment before the
	// page leaves, and releasing the hold there flashed the profile form for a second (QA, 2026-11-18).
	const [leavingForPayment, setLeavingForPayment] = useState(false)
	useHoldProfileGate(showCheckout || leavingForPayment)
	// Back from Stripe restores this page from the back/forward cache with the flag still set —
	// release it, or the profile form would stay suppressed for the rest of the visit.
	useEffect(() => {
		const onPageShow = (e: PageTransitionEvent) => {
			if (e.persisted) setLeavingForPayment(false)
		}
		window.addEventListener("pageshow", onPageShow)
		return () => window.removeEventListener("pageshow", onPageShow)
	}, [])
	const { isPremium: sessionIsPremium } = usePremiumStatus()
	const sessionEmail = session?.user?.email || ""
	// Which memberships does the CURRENT selection sell? One ticket may sell both.
	const selectionKeys = selectionMemberships(tickets as any)
	const selectionSellsPremium = selectionKeys.length > 0
	// null = not checked yet (or the address just changed) — distinct from a checked "none".
	const [heldByEmail, setHeldByEmail] = useState<MembershipKey[] | null>(null)
	// For memberships held only because another includes them — `{ premium: "concierge" }`.
	const [includedWithByEmail, setIncludedWithByEmail] = useState<Partial<Record<MembershipKey, MembershipKey>>>({})
	// Memberships this address pays for MONTHLY that a yearly ticket moves onto yearly billing.
	const [upgradesByEmail, setUpgradesByEmail] = useState<MembershipKey[]>([])
	// Concierge's 14-day default is for first-time members — answered by /api/premium/check-email.
	const [conciergeFirstTimeByEmail, setConciergeFirstTimeByEmail] = useState(false)
	// Memberships this address has CANCELLED that this purchase switches back on (renewing again).
	const [reactivationsByEmail, setReactivationsByEmail] = useState<Array<{ key: MembershipKey; interval: string }>>([])
	const [checkingPremiumEmail, setCheckingPremiumEmail] = useState(false)
	const premiumEmailTimeoutRef = useRef<NodeJS.Timeout | null>(null)
	// Monotonic id so a slow reply for a previous address can't overwrite a newer verdict.
	const premiumCheckIdRef = useRef(0)
	const { plans: membershipPlans } = useMembershipPlans(selectionKeys)
	// Charged only for the memberships this ticket sells that this address doesn't already
	// hold — so a buyer with one of two still pays for the other.
	// `splitBundleCharges` is the server's rule too — including "Concierge includes Premium", so a
	// ticket selling both bills Concierge only.
	// An upgrade applies only when the SELECTED ticket sells the membership yearly — the same
	// ticket rule `api/checkout` prices by. `selectionMembershipInterval` is the ticket's setting;
	// the server additionally confirms a yearly price exists.
	const selectionIsYearly = selectionMembershipInterval(tickets as any) === "year"
	const upgradeKeysForSelection = selectionIsYearly ? upgradesByEmail : []
	const bundleSplit =
		heldByEmail === null ? null : splitBundleCharges(selectionKeys, heldByEmail, upgradeKeysForSelection)
	const chargedKeys = bundleSplit?.toCharge || []
	const heldSelectionKeys = bundleSplit?.alreadyHeld || []
	const upgradeKeys = bundleSplit?.upgrades || []
	// Held memberships split by WHY: their own subscription, or included with another (Concierge →
	// Premium). A Concierge member is told Premium is included, not called a Premium subscriber.
	const ownHeldKeys = heldSelectionKeys.filter((key) => !includedWithByEmail[key])
	const viaHeldKeys = heldSelectionKeys.filter((key) => !!includedWithByEmail[key])
	// How many more membership tickets this address may buy for THIS event, per product.
	// null = not checked.
	const [allowanceRemaining, setAllowanceRemaining] = useState<Record<string, number> | null>(null)
	// The tightest remaining allowance across the products this selection sells — what the
	// error message quotes.
	const bindingAllowance =
		allowanceRemaining === null
			? null
			: selectionKeys.reduce<{ key: MembershipKey; remaining: number } | null>((tightest, key) => {
				const remaining = allowanceRemaining[key]
				if (typeof remaining !== "number") return tightest
				return !tightest || remaining < tightest.remaining ? { key, remaining } : tightest
			}, null)

	// Live preview of what the buyer will actually pay. Built with the same helper the
	// server, the confirmation email and the success page use, so all four agree — but the
	// server recomputes independently and stays authoritative.
	const appliedReferralPercentage = referralCodeValid === true ? (referralCodeDiscount ?? 0) : 0
	// The interval the SELECTED TICKET sells at, not the product default — an annual ticket
	// must disclose $200/year here, because that is what `api/checkout` will charge.
	const bundleInterval = selectionMembershipInterval(tickets as any)
	// Free months have two sources: the host's own offer on the ticket, which every buyer gets
	// with no code typed, and a referral code the buyer entered. `resolveFreeMonthsForKey` is
	// the single rule — best offer wins, they never stack, and a code's months stay Premium-only
	// while the ticket's apply to whatever it sells. The SAME function decides what
	// `api/checkout` charges, so this preview cannot promise something checkout won't honour.
	const ticketFreeMonths = selectionMembershipFreeMonths(tickets as any)
	const appliedReferralFreeMonths = referralCodeValid === true ? referralFreeMonths : 0
	// Worth nothing on a key this order isn't actually buying: the ticket may sell no membership
	// at all, or the buyer may already hold it, and promising free months in either case
	// describes a gift nobody gets.
	// A scoped code only gives its months through a covered ticket that sells this membership.
	const referralCoversKey = (key: MembershipKey) =>
		tickets.some((t) => ticketMemberships(t as any).includes(key) && referralCoversTicket(referralScope, (t as any).id))
	// The ticket's free period in months OR days (`src/lib/free-period.ts`).
	const ticketFreePeriod = selectionMembershipFreePeriod(tickets as any)
	// An upgrader pays the yearly price — free time is for NEW members (CEO, 2026-10-19).
	// `conciergeFirstTimeByEmail` comes from /api/premium/check-email — the same Stripe test
	// `api/checkout` runs for Concierge's 14-day first-timer default; false until the email is checked.
	const freePeriodFor = (key: MembershipKey): FreePeriod =>
		chargedKeys.includes(key) && !upgradeKeys.includes(key)
			? resolveFreePeriodForKey(key, ticketFreePeriod, referralCoversKey(key) ? appliedReferralFreeMonths : 0, {
					conciergeFirstTime: conciergeFirstTimeByEmail,
				})
			: {}
	// The longest offer on this order, for the sentences that speak about the order as a whole.
	const appliedFreePeriod = chargedKeys.reduce<FreePeriod>((best, key) => largerFreePeriod(best, freePeriodFor(key)), {})
	// The memberships actually being GIVEN AWAY, so a sentence about the gift can't name one
	// the buyer is paying full price for.
	const giftedChargedKeys = chargedKeys.filter((key) => hasFreePeriod(freePeriodFor(key)))
	// Memberships still being PAID for today. A gifted one is charged nothing now, so it is
	// neither part of the hold nor part of "due today" — saying otherwise overstates both.
	const paidChargedKeys = chargedKeys.filter((key) => !hasFreePeriod(freePeriodFor(key)))
	const recurringPreview = chargedKeys
		.map((key) => membershipPlans.find((plan) => plan.key === key))
		.filter((plan): plan is NonNullable<typeof plan> => !!plan)
		.map((plan) => ({ plan, price: planPriceForInterval(plan, bundleInterval) }))
		.filter(({ price }) => price.amount != null)
		.map(({ plan, price }) => ({
			label: MEMBERSHIPS[plan.key].receiptLabel,
			amount: price.amount as number,
			interval: price.interval,
			// `amount` stays the real recurring price so it can be disclosed; `trialMonths` is
			// what keeps it out of `dueToday`. Per key, because a ticket selling both products
			// may give free months on one and charge for the other.
			...freePeriodRowFields(freePeriodFor(plan.key)),
		}))
	// "$20/month", or "$20/month after 14 free days" / "after 2 free months" when time is given away.
	const renewalPhrase = (m: { amount: number; interval: string; trialMonths?: number; trialDays?: number }) => {
		const rate = `${m.amount.toLocaleString("en-US", { style: "currency", currency: "usd" })}/${m.interval}`
		const free = freePeriodFromRow(m)
		return hasFreePeriod(free) ? `${rate} after ${freePeriodLabel(free)} free` : rate
	}
	const pricing = buildTicketPricing({
		subtotal: selectionTotal,
		referralCode: appliedReferralPercentage > 0 ? formData.referralCode?.trim().toUpperCase() : undefined,
		referralPercentage: appliedReferralPercentage,
		referralSubtotal,
		...(recurringPreview.length > 0 ? { recurring: recurringPreview } : {}),
	})
	const [validatingReferralCode, setValidatingReferralCode] = useState(false)
	const referralCodeValidationTimeoutRef = useRef<NodeJS.Timeout | null>(null)

	// Handle form input changes
	const handleInputChange = (e: React.ChangeEvent<HTMLInputElement>) => {
		const { name, value } = e.target
		setFormData((prevData) => ({
			...prevData,
			[name]: value,
		}))
		if (name === "phone") {
			const phonePattern = /^\+?1?\d{10,15}$/
			if (!phonePattern.test(value)) {
				setPhoneError("Please enter a valid phone number.")
			} else {
				setPhoneError("")
			}
		}
		if (name === "referralCode") {
			// Reset validation state when code changes
			setReferralCodeValid(null)
			setReferralCodeDiscount(null)
			setReferralTicketIds(undefined)
			setReferralError("")
		}
		if (name === "email") {
			// Drop the previous verdicts immediately so neither the total nor the allowance
			// keeps describing a different address. The debounced effect re-checks both.
			setHeldByEmail(null)
			setAllowanceRemaining(null)
			setAllowanceError(false)
		}
	}

	// Validate referral code
	const handleValidateReferralCode = async (code: string) => {
		if (!code || code.trim() === "") {
			setReferralCodeValid(null)
			setReferralCodeDiscount(null)
			setReferralTicketIds(undefined)
			setReferralError("")
			return
		}

		// Get eventId from tickets (tickets have eventId but TypeScript type doesn't include it)
		const eventId = (tickets[0] as any)?.eventId || eventData?._id
		if (!eventId) {
			return
		}

		setValidatingReferralCode(true)
		try {
			const response = await fetch(`/api/events/${eventId}/referral-codes/validate`, {
				method: "POST",
				headers: {
					"Content-Type": "application/json",
				},
				body: JSON.stringify({
					eventId,
					code: code.toUpperCase().trim(),
					// So a code scoped to other tickets is refused here, not at checkout.
					ticketIds: selectedTicketIds,
				}),
			})

			const result = await response.json()
			if (result.status && result.data) {
				setReferralCodeValid(true)
				setReferralCodeDiscount(result.data.discountPercentage)
				setReferralFreeMonths(Number(result.data.freeMembershipMonths) || 0)
				setReferralTicketIds(Array.isArray(result.data.ticketIds) && result.data.ticketIds.length > 0 ? result.data.ticketIds.map(String) : undefined)
				setReferralError("")
			} else {
				setReferralCodeValid(false)
				setReferralCodeDiscount(null)
				setReferralFreeMonths(0)
				setReferralTicketIds(undefined)
				setReferralError(result?.message === REFERRAL_NOT_FOR_SELECTION_MESSAGE ? result.message : "")
			}
		} catch (error) {
			console.error("Error validating referral code:", error)
			setReferralCodeValid(false)
			setReferralCodeDiscount(null)
			setReferralTicketIds(undefined)
			setReferralError("")
		} finally {
			setValidatingReferralCode(false)
		}
	}

	// Resend cooldown, counted down so the link explains itself rather than just failing.
	useEffect(() => {
		if (verifyCooldown <= 0) return
		const timer = setTimeout(() => setVerifyCooldown((n) => n - 1), 1000)
		return () => clearTimeout(timer)
	}, [verifyCooldown])

	/**
	 * Email the buyer a 6-digit code for the address in the form and move to the verify step.
	 * Booking a ticket requires a session signed in AS the checkout email (CEO, 2026-11-18) — the
	 * server refuses otherwise (`src/lib/checkout-identity.ts`).
	 */
	const startEmailVerification = async () => {
		setVerifyBusy(true)
		setVerifyError(null)
		try {
			const response = await fetch("/api/checkout/send-code", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ email: formData.email.trim() }),
			})
			const result = await response.json().catch(() => ({}))
			if (!response.ok || !result?.status) {
				// Already on the verify step (Resend) → show it there; from details → a toast.
				if (checkoutStep === "verify") setVerifyError(result?.message || "We couldn't send that code. Please try again.")
				else Error("Couldn't send code", result?.message || "We couldn't send that code. Please try again.")
				return
			}
			setVerifyVia(result?.data?.via === "jetzy" ? "jetzy" : "portal")
			setVerifyOtp("")
			setVerifyCooldown(60)
			// Analytics: a code went out. Pressing Resend writes another row; reports count
			// sessions, so a resend never inflates "got a code".
			trackCheckout(VERIFY_CODE_SENT, { resend: checkoutStep === "verify" })
			setCheckoutStep("verify")
		} catch {
			Error("Couldn't send code", "We couldn't send that code. Please try again.")
		} finally {
			setVerifyBusy(false)
		}
	}

	/**
	 * Spend the code, sign in as the verified address (creating the Jetzy account when there isn't
	 * one), then carry on exactly where the details step would have.
	 */
	const confirmEmailCode = async () => {
		if (verifyOtp.trim().length < 4 || verifyBusy) return
		setVerifyBusy(true)
		setVerifyError(null)
		try {
			const response = await fetch("/api/checkout/verify-code", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					email: formData.email.trim(),
					otp: verifyOtp.trim(),
					...(verifyVia ? { via: verifyVia } : {}),
					firstName: formData.firstName.trim(),
					lastName: formData.lastName.trim(),
				}),
			})
			const result = await response.json().catch(() => ({}))
			const magicToken = result?.data?.magicToken
			if (!response.ok || !magicToken) {
				trackCheckout(VERIFY_CODE_FAILED)
				setVerifyError(result?.message || "That code didn't work. Check it and try again.")
				return
			}

			// Signed in as somebody else? The verified address replaces them (decided 2026-11-18).
			// Only the previous account's backend token is cleared — `SessionSync` writes the new one
			// once the session refreshes. NOT `destroySession`: that clears ALL of sessionStorage,
			// which mid-checkout would drop the app-return marker and the stored referral code.
			if (session?.user) {
				try { sessionStorage.removeItem("api_token") } catch {}
			}

			// Replaces the session cookie (and refreshes `useSession`) without leaving the page.
			const signedIn = await signIn("credentials", { magicToken, redirect: false })
			if (signedIn?.error) {
				setVerifyError("We couldn't sign you in. Please try again.")
				return
			}
			trackCheckout(EMAIL_VERIFIED)

			if (visibleQuestions.length > 0) {
				setCheckoutStep("questions")
				return
			}
			setCheckoutStep("details")
			await placeOrder()
		} catch {
			setVerifyError("We couldn't confirm that code. Please try again.")
		} finally {
			setVerifyBusy(false)
		}
	}

	// Handle form submission
	const handleSubmit = async (e: React.FormEvent<HTMLFormElement>) => {
		e.preventDefault()

		// Enter in the code box submits the form.
		if (checkoutStep === "verify") {
			await confirmEmailCode()
			return
		}

		if (checkoutStep === "details") {
			if (!acceptedTerms) {
				// Banner in the pinned header + scroll the checkbox into view. The toast alone
				// isn't enough: the box is off-screen at the bottom of the form, so being told
				// to tick it doesn't tell you where it is.
				setTermsError(true)
				Error("Terms Required", "Please agree to the Terms & Conditions to continue.")
				termsRef.current?.scrollIntoView({ behavior: "smooth", block: "center" })
				return
			}

			// The per-event membership allowance, counted per product across every order this
			// address has placed. The server re-checks; this just avoids a pointless trip to
			// Stripe.
			const exceeded = selectionKeys.find((key) => {
				const remaining = allowanceRemaining?.[key]
				return typeof remaining === "number" && membershipQuantityInSelection(tickets as any, key) > remaining
			})
			if (exceeded) {
				setAllowanceError(true)
				Error("Ticket limit reached", premiumAllowanceMessage(allowanceRemaining?.[exceeded] ?? 0, exceeded))
				return
			}

			// Check required fields (exclude referralCode as it is optional)
			const requiredFields = { ...formData } as any
			delete requiredFields.referralCode

			const hasFilledAllFields = Object.values(requiredFields).every((value) => value)

			if (!hasFilledAllFields) {
				Error("Form Error", "Please fill in all required fields.")
				return
			}

			// Prove the email before anything else (CEO, 2026-11-18). Skipped when the buyer is
			// already signed in as this address, or is an admin booking for a guest — the same rule
			// the checkout endpoints enforce.
			if (!sessionMayBookAs(session?.user as any, formData.email)) {
				await startEmailVerification()
				return
			}
			// Analytics: passed the email check with no code — already signed in as this address,
			// or an admin booking for a guest. Without it they'd read as having skipped a step.
			trackCheckout(VERIFY_SKIPPED, { admin: ["admin", "super admin"].includes((session?.user as any)?.role) })

			if (visibleQuestions.length > 0) {
				setCheckoutStep("questions")
				return
			}
		} else {
			// Validate required custom questions
			const eventQuestions: any[] = visibleQuestions
			for (const q of eventQuestions) {
				const ans = customAnswers[q.id]
				if (q.isRequired) {
					if (!ans || (Array.isArray(ans) && ans.length === 0) || ans === '') {
						Error("Required Question", `Please answer: "${q.title}"`)
						return
					}
				}

				// Validate URL format for social profiles and websites (skip if user opted out of social)
				if ((q.type === 'social_profile' || q.type === 'website') && !noAccount[q.id] && ans && typeof ans === 'string' && ans.trim() !== '') {
					const urlPattern = /^(https?:\/\/)?(www\.)?[-a-zA-Z0-9@:%._\+~#=]{1,256}\.[a-zA-Z0-9()]{1,6}\b([-a-zA-Z0-9()@:%_\+.~#?&//=]*)$/i;
					if (!urlPattern.test(ans)) {
						Error("Invalid URL", `Please enter a valid URL for: "${q.title}" (e.g., https://...)`)
						return
					}
				}
			}
		}

		await placeOrder()
	}

	/**
	 * Every check has passed: send the order to the free path or to Stripe. Shared by the form's
	 * submit and the verify step, so a buyer who just confirmed their email continues down exactly
	 * the same path as one who was already signed in.
	 */
	const placeOrder = async () => {
		sendGAEvent({
			category: "Event",
			action: "Checkout Form Submitted",
			label: event,
		})

		// Same moment as the GA event above: every early return has been passed, and this order
		// is now going to either the free path or Stripe. Reached once per order — the
		// details→questions step returns before here.
		trackCheckout("checkout_submit", {
			ticketCount: tickets.reduce((n: number, t: any) => n + (t.quantity || 0), 0),
			dueToday: pricing.dueToday ?? pricing.total,
			needsApproval: selectionNeedsApproval,
		})

		// Detect free ticket flow — skip Stripe and register directly. Paid approval orders
		// still go through Stripe; they just authorize instead of charge.
		//
		// The decision is on what is actually DUE, not on the ticket prices. An order discounted
		// all the way to $0 has nothing for Stripe to do — and an approval order asking Stripe
		// to authorize $0 with manual capture is rejected outright, which used to surface as
		// an opaque failure at the very end of checkout.
		//
		// `dueToday`, not `total`: a 100%-off referral code on a ticket that also sells a
		// membership still owes that membership's first period. Reading `total` sent such an
		// order down the free path, which issues a booking with no charge and no subscription —
		// the buyer got the ticket and quietly lost the membership they were promised. The
		// server enforces the same rule in `api/checkout/free-events`.
		//
		// A FREE ticket that sells a membership makes this decision genuinely two-sided: the
		// same ticket is a $0 registration for an existing member and a membership purchase for
		// everybody else, and which one it is depends on a lookup of the typed address that may
		// not have answered yet (`heldByEmail === null` reads as "charge nothing" here). So
		// neither side of the branch is trusted to be final — each falls through to the other
		// once, on the server's own verdict, rather than dead-ending on a message the buyer can
		// do nothing about.
		//
		// `chargedKeys` is checked as well as the money, because an order can owe nothing today
		// and still need Stripe: a free ticket giving free months has to collect a CARD, or the
		// membership is cancelled when those months run out instead of renewing. The free path
		// refuses that order anyway, so this only saves the buyer a pointless round trip — but it
		// is also the honest rule, which is "does anything still have to be set up", not "is
		// there money".
		if ((pricing.dueToday ?? pricing.total) === 0 && chargedKeys.length === 0) {
			await submitFreeOrder(true)
			return
		}

		await submitStripeOrder(true)
	}

	/**
	 * The free path. `mayFallBack` allows exactly one hop to Stripe when the server says this
	 * order actually owes a membership — the client's membership lookup was stale or had not
	 * answered yet. It is false on the hop back, so the two can never ping-pong.
	 */
	const submitFreeOrder = async (mayFallBack: boolean) => {
		const eventId = (tickets[0] as any)?.eventId || eventData?._id
		const customAnswersArray = answersToSend()
		try {
			const response = await fetch('/api/checkout/free-events', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({
					tickets: JSON.stringify(tickets),
					user: JSON.stringify(formData),
					eventId,
					// Sent so the server can reproduce the same $0 and record WHY it was free.
					referralCode: formData.referralCode?.trim()?.toUpperCase() || undefined,
					// The event's last marketing link (30-day last touch). The server re-checks it
					// belongs to this event and never fails the order over it.
					marketingLinkId: readMarketingTouch(eventId ? String(eventId) : null)?.linkId,
					customAnswers: JSON.stringify(customAnswersArray),
					acceptedTerms: acceptedTerms,
				}),
			})
			const result = await response.json()
			// BEFORE the success branch, not after it. `atCapacity` is a routing verdict and
			// comes back with `status: true` (the paid path does the same, so the two replies
			// stay symmetrical) — reading `result.status` first would show a registration
			// confirmation and a booking reference of `undefined` to someone who got nothing.
			if (result.data?.atCapacity) {
				setWaitingListData(result.data)
				setShowWaitingList(true)
				return
			}
			// The server didn't see a session signed in as this email (expired, or signed out in
			// another tab). Ask for the code rather than printing an error the buyer can't act on.
			if (result.data?.needsVerification) {
				setCheckoutStep("details")
				await startEmailVerification()
				return
			}
			if (result.status) {
				setFreeBookingRef(result.data?.bookingRef)
				if (result.data?.pendingApproval) {
					setPendingApproval(true)
				} else {
					setFreeRegistrationSuccess(true)
					// The reload refreshes remaining capacity and the "you're registered" state for
					// a buyer who is staying on the page. It runs when the pop-up CLOSES (see the
					// reset effect), not on a 2.5s timer: the pop-up now carries the guest's
					// check-in QR, and a timer wiped it before they could screenshot it. For a
					// buyer from the app it would destroy the return link, and they are not
					// staying anyway.
					if (!cameFromApp()) reloadOnCloseRef.current = true
				}
				return
			}
			// `needsCheckout` is the server saying this order still owes a membership. Sending
			// the buyer to Stripe is exactly what that message asks for, so do it rather than
			// printing it — the reason it happened is invisible to them.
			if (result.data?.needsCheckout) {
				if (mayFallBack) {
					await submitStripeOrder(false)
					return
				}
				// Arrived here from Stripe's own `freeOrder` verdict, so the two disagree. Say so
				// rather than printing "please complete checkout" to somebody who just tried to.
				console.error("[checkout] Both paths refused the order:", result.data)
				Error("Registration Failed", "We couldn't complete this registration. Please refresh and try again.")
				return
			}
			Error("Registration Failed", result.message || "Something went wrong. Please try again.")
		} catch (err) {
			console.error("Free ticket registration error:", err)
			Error("Error", "Something went wrong. Please try again.")
		}
	}

	/**
	 * The Stripe path. `mayFallBack` allows one hop to the free path when the server finds
	 * there is nothing left to charge — a $0 ticket whose memberships the buyer turns out to
	 * already hold. Stripe is never asked to open a $0 session for it.
	 */
	const submitStripeOrder = async (mayFallBack: boolean) => {
		const res: any = await dispatch(
			CreateCheckoutSessionThunk({
				data: {
					tickets: JSON.stringify(tickets),
					user: JSON.stringify(formData),
					referralCode: formData.referralCode?.trim()?.toUpperCase() || undefined,
					marketingLinkId: readMarketingTouch(String((tickets[0] as any)?.eventId || eventData?._id || ""))?.linkId,
					acceptedTerms: acceptedTerms,
					customAnswers: JSON.stringify(answersToSend()),
					// Stripe is about to take the browser off-origin. Sent so the server can stamp
					// the marker onto the success/cancel URLs it comes back to — see lib/app-return.
					fromApp: cameFromApp(),
				} as any,
			}),
		)
		// Same as the free path: no session signed in as this email → the code step, not an error.
		// (The thunk resolves this one verdict instead of rejecting, so the flag survives.)
		if (res.payload?.data?.needsVerification) {
			setCheckoutStep("details")
			await startEmailVerification()
			return
		}
		// A bid the server refused (too low, already 5 bids on this ticket, …): its own reason.
		if (res.payload?.data?.bidRefused) {
			Error("Couldn't place your bid", res.payload?.message || "Please check your bid and try again.")
			return
		}
		if (!res.payload?.status) return
		// Nothing chargeable after the server's own membership check: the ticket is free and
		// every membership on it is already held.
		if (res.payload?.data?.freeOrder) {
			if (mayFallBack) {
				await submitFreeOrder(false)
				return
			}
			// Both endpoints have now refused the order, each pointing at the other. It can only
			// happen when the two disagree about whether a membership is still owed — the free
			// path reads our own records, this one asks Stripe — and the buyer must not be left
			// pressing a button that does nothing.
			console.error("[checkout] Both paths refused the order:", res.payload?.data)
			Error("Registration Failed", "We couldn't complete this registration. Please refresh and try again.")
			return
		}
		// Check if event is at capacity
		if (res.payload?.data?.atCapacity) {
			setWaitingListData(res.payload.data)
			setShowWaitingList(true)
			return
		}
		// redirect user to payment page — keep the profile-gate hold across the navigation
		setLeavingForPayment(true)
		dispatch(toggleCheckoutForm(false))
		window.location.href = res?.payload?.data?.url
	}

	// Handle joining waiting list
	const handleJoinWaitingList = useCallback(async () => {
		try {
			const response = await fetch("/api/waiting-list/add", {
				method: "POST",
				headers: {
					"Content-Type": "application/json",
				},
				body: JSON.stringify({
					eventId: waitingListData.eventId,
					firstName: formData.firstName,
					lastName: formData.lastName,
					email: formData.email,
					phone: formData.phone,
					tickets: tickets,
					eventName: waitingListData.eventName,
				}),
			})

			const result = await response.json()

			if (result.status) {
				setWaitingListRegistered(true)
				// Don't show error message if user is already on waiting list
				if (result.message !== "Already on waiting list") {
					// Only show success message for new registrations
				}
			} else {
				Error("Error", result.message || "Failed to join waiting list")
			}
		} catch (error) {
			console.error("Error joining waiting list:", error)
			Error("Error", "Failed to join waiting list. Please try again.")
		}
	}, [waitingListData, formData, tickets])

	// Automatically register to waiting list when waiting list is shown
	useEffect(() => {
		if (showWaitingList && !waitingListRegistered && formData.firstName && formData.lastName && formData.email && formData.phone) {
			handleJoinWaitingList()
		}
	}, [showWaitingList, waitingListRegistered, formData.firstName, formData.lastName, formData.email, formData.phone, handleJoinWaitingList])

	// Prefill from the session and from the ?ref= link the buyer arrived on, once per open.
	// Prefilling the email matters beyond convenience: it's what stops a logged-in Premium
	// member from typing a different address by default and losing their discount.
	useEffect(() => {
		if (!showCheckout) return

		if (session?.user) {
			const [firstFromName = "", ...restOfName] = (session.user.name || "").trim().split(/\s+/)
			setFormData((prev) => ({
				...prev,
				email: prev.email || sessionEmail,
				firstName: prev.firstName || (session.user as any)?.firstName || firstFromName,
				lastName: prev.lastName || (session.user as any)?.lastName || restOfName.join(" "),
			}))
		}

		// `[slug].tsx` stashes ?ref= here on arrival — until now nothing read it back, so a
		// buyer who followed a referral link still had to type the code by hand.
		try {
			const storedReferral = window.sessionStorage.getItem("jetzy_referral_code")
			if (storedReferral) {
				setFormData((prev) => (prev.referralCode ? prev : { ...prev, referralCode: storedReferral.toUpperCase().trim() }))
				handleValidateReferralCode(storedReferral)
			}
		} catch {
			// sessionStorage can throw in private-mode/embedded browsers — prefill is optional.
		}
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [showCheckout, sessionEmail])

	// A code scoped to particular tickets can become (in)eligible when the selection changes, so
	// re-ask the server rather than keep a verdict about a different set of tickets.
	const referralSelectionRef = useRef(selectedTicketIdsKey)
	useEffect(() => {
		if (referralSelectionRef.current === selectedTicketIdsKey) return
		referralSelectionRef.current = selectedTicketIdsKey
		if (formData.referralCode.trim()) handleValidateReferralCode(formData.referralCode)
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [selectedTicketIdsKey])

	// Which memberships is the address in the form already attached to?
	// Preview only — `api/checkout` resolves it again server-side before charging.
	const checkPremiumEmail = useCallback(async (email: string, sellsPremium: boolean, eventId?: string) => {
		const trimmed = email.trim()

		// Nothing to gain by asking when no selected ticket sells a membership.
		if (!sellsPremium || !eventId || !trimmed || !/^\S+@\S+\.\S+$/.test(trimmed)) {
			setHeldByEmail(null)
			setAllowanceRemaining(null)
			return
		}

		// Only the newest request may write. Debouncing narrows the window but doesn't close
		// it — two addresses can still be in flight at once, and a slow reply for the previous
		// one landing last would show a verdict for an address the buyer already changed.
		const requestId = ++premiumCheckIdRef.current

		setCheckingPremiumEmail(true)
		try {
			const response = await fetch("/api/premium/check-email", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ email: trimmed, eventId }),
			})
			const result = await response.json()
			if (requestId !== premiumCheckIdRef.current) return
			setHeldByEmail(result?.status ? sanitizeMembershipKeys(result?.data?.held) : [])
			setUpgradesByEmail(result?.status ? sanitizeMembershipKeys(result?.data?.upgrades) : [])
			setConciergeFirstTimeByEmail(!!(result?.status && result?.data?.conciergeFirstTime))
			setReactivationsByEmail(
				result?.status && Array.isArray(result?.data?.reactivations)
					? result.data.reactivations.filter((r: any) => isMembershipKey(r?.key)).map((r: any) => ({ key: r.key, interval: String(r.interval || "month") }))
					: [],
			)
			const includedWith = result?.status ? result?.data?.includedWith : null
			setIncludedWithByEmail(
				includedWith && typeof includedWith === "object"
					? Object.fromEntries(
							Object.entries(includedWith).filter(([k, v]) => isMembershipKey(k) && isMembershipKey(v)),
					  )
					: {},
			)
			// Membership status and remaining allowance come back together — one request,
			// one debounce, one rate-limit bucket.
			const allowances = result?.data?.allowances
			setAllowanceRemaining(
				allowances && typeof allowances === "object"
					? Object.keys(allowances).reduce((acc, key) => {
						const remaining = allowances[key]?.remaining
						if (typeof remaining === "number") acc[key] = remaining
						return acc
					}, {} as Record<string, number>)
					: null,
			)
		} catch (error) {
			console.error("Error checking membership status for email:", error)
			if (requestId !== premiumCheckIdRef.current) return
			// Treat an unreachable check as "not a member of anything": that shows every
			// membership charge in the preview. Erring the other way would hide a recurring
			// charge the server may still apply, which is the worse surprise. The server decides
			// for real either way.
			setHeldByEmail([])
			setUpgradesByEmail([])
			setConciergeFirstTimeByEmail(false)
			setReactivationsByEmail([])
			// Leave the allowance unknown rather than guessing — the server enforces it, and
			// blocking a legitimate buyer on a failed lookup would be worse than a rejected
			// checkout with a clear message.
			setAllowanceRemaining(null)
		} finally {
			if (requestId === premiumCheckIdRef.current) setCheckingPremiumEmail(false)
		}
	}, [])

	// Re-check whenever the address settles. Depends on the event ID as a string rather than
	// the redux ticket array, so a new array identity can't keep re-arming the debounce and
	// stop the check from ever firing.
	const checkoutEventId: string | undefined = (tickets[0] as any)?.eventId || eventData?._id
	useEffect(() => {
		if (!showCheckout) return
		if (premiumEmailTimeoutRef.current) clearTimeout(premiumEmailTimeoutRef.current)
		premiumEmailTimeoutRef.current = setTimeout(() => {
			checkPremiumEmail(formData.email, selectionSellsPremium, checkoutEventId)
		}, 500)
		return () => {
			if (premiumEmailTimeoutRef.current) clearTimeout(premiumEmailTimeoutRef.current)
		}
	}, [showCheckout, formData.email, selectionSellsPremium, checkoutEventId, checkPremiumEmail])

	// Fetch live event data (including questions) every time checkout opens
	useEffect(() => {
		if (!showCheckout) {
			// However the confirmed pop-up was closed (×, Close), refresh the page now.
			if (reloadOnCloseRef.current) {
				reloadOnCloseRef.current = false
				window.location.reload()
				return
			}
			setFreeRegistrationSuccess(false)
			setPendingApproval(false)
			setCheckoutStep("details")
			setVerifyOtp("")
			setVerifyError(null)
			setAcceptedTerms(false)
			setTermsError(false)
			setAllowanceError(false)
			setAllowanceRemaining(null)
			return
		}
		const eventId = (tickets[0] as any)?.eventId || eventData?._id
		if (!eventId) return
		
		// Add timestamp to bust browser cache
		fetch(`/api/events/${eventId}?t=${Date.now()}`)
			.then(r => r.json())
			.then(res => {
				if (res?.status && res?.data) {
					console.log("Live event data fetched for checkout:", res.data)
					setLiveEventData(res.data)
				}
			})
			.catch(err => console.error("Failed to fetch live event data:", err))
	}, [showCheckout, tickets])

	return (
		<>
			{showCheckout && (
				<div className="fixed inset-0 bg-black/50 backdrop-blur-sm flex items-center justify-center p-2 sm:p-4">
					{/* Wide only for the two-column checkout form. The success, waiting-list and
					    pending-approval panels are a few lines each — 4xl would strand them in
					    the middle of a very empty box. */}
					<div
						className={`bg-[#1E1E1E] rounded-2xl shadow-2xl w-full relative max-h-[95vh] sm:max-h-[90vh] flex flex-col overflow-hidden ${
							pendingApproval || freeRegistrationSuccess || showWaitingList || selectionTotal <= 0 ? "max-w-lg" : "max-w-4xl"
						}`}
					>
						{/* Close Button */}
						<button
							onClick={() => {
								dispatch(toggleCheckoutForm(false))
								setCheckoutStep("details")
								sendGAEvent({ category: "Event", action: "Checkout Modal Closed", label: event })
							}}
							className="absolute top-2 right-2 bg-black text-white w-8 h-8 rounded-full flex items-center justify-center"
						>
							&times;
						</button>
						{/* <div className="bg-jetzy text-black p-3 rounded-t-2xl text-center font-semibold">This deal is reserved for Jetzy Users Only.</div> */}

						{/* Pending Approval UI */}
						{pendingApproval ? (
							<div className="p-6 space-y-6">
								<div className="text-center">
									<div className="w-16 h-16 mx-auto mb-4 bg-[#F79432]/20 rounded-full flex items-center justify-center">
										<svg className="w-8 h-8 text-[#F79432]" fill="none" stroke="currentColor" viewBox="0 0 24 24">
											<path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z" />
										</svg>
									</div>
									<div className="bg-[#F79432]/20 border border-[#F79432]/30 rounded-lg p-6 mb-6">
										<p className="text-[#F79432] text-2xl font-bold text-center">Request Submitted</p>
									</div>
									<p className="text-white mb-2">
										Your request to attend <strong>&quot;{event}&quot;</strong> has been submitted for approval.
									</p>
									<p className="text-gray-400 text-sm mb-6">The host will review your request. If approved, a confirmation email will be sent to {formData.email}.</p>
									<ReturnToAppButton
										eventId={checkoutEventId}
										bookingRef={freeBookingRef}
										status="pending_approval"
										className="inline-block bg-jetzy text-black font-bold px-6 py-2 rounded-lg hover:opacity-90 transition-colors"
										fallback={
											<button
												onClick={() => dispatch(toggleCheckoutForm(false))}
												className="bg-jetzy text-black font-bold px-6 py-2 rounded-lg hover:opacity-90 transition-colors"
											>
												Close
											</button>
										}
									/>
								</div>
							</div>
						) : /* Free Registration Success UI */
						freeRegistrationSuccess ? (
							<div className="p-6 space-y-6 overflow-y-auto">
								<div className="text-center">
									<div className="w-16 h-16 mx-auto mb-4 bg-green-500/20 rounded-full flex items-center justify-center">
										<svg className="w-8 h-8 text-green-400" fill="none" stroke="currentColor" viewBox="0 0 24 24">
											<path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M5 13l4 4L19 7" />
										</svg>
									</div>
									<div className="bg-green-500/20 border border-green-500/30 rounded-lg p-6 mb-6">
										<p className="text-green-400 text-2xl font-bold text-center">Registration Confirmed!</p>
									</div>
									<p className="text-white mb-2">
										You have successfully registered for <strong>&quot;{event}&quot;</strong>.
									</p>
									<p className="text-gray-400 text-sm mb-6">A confirmation email has been sent to {formData.email}.</p>
									{/* Confirmed only — the pending-approval branch above gets no QR,
									    since check-in refuses a request that hasn't been approved. */}
									{freeBookingRef && (
										<div className="mb-6">
											<CheckInQR bookingRef={freeBookingRef} variant="dark" />
										</div>
									)}
									<ReturnToAppButton
										eventId={checkoutEventId}
										bookingRef={freeBookingRef}
										status="confirmed"
										className="inline-block bg-jetzy text-black font-bold px-6 py-2 rounded-lg hover:opacity-90 transition-colors"
										fallback={
											<button
												onClick={() => dispatch(toggleCheckoutForm(false))}
												className="bg-jetzy text-black font-bold px-6 py-2 rounded-lg hover:opacity-90 transition-colors"
											>
												Close
											</button>
										}
									/>
								</div>
							</div>
						) : /* Waiting List UI */
						showWaitingList ? (
							<div className="p-6 space-y-6">
								<div className="text-center">
									<div className="w-16 h-16 mx-auto mb-4 bg-[#F79432]/20 rounded-full flex items-center justify-center">
										<svg className="w-8 h-8 text-[#F79432]" fill="none" stroke="currentColor" viewBox="0 0 24 24">
											<path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M5 13l4 4L19 7" />
										</svg>
									</div>
									<div className="bg-[#F79432]/20 border border-[#F79432]/30 rounded-lg p-6 mb-6">
										<p className="text-[#F79432] text-2xl font-bold text-center">You are on the waitlist</p>
									</div>
									<p className="text-white mb-6">
										We appreciate your interest. Our event &quot;{waitingListData?.eventName}&quot; is currently {waitingListData?.isClosed ? "closed" : "at capacity"}. We will email you if spots open up and you get on the list.
									</p>
									<div className="mt-6">
										<button
											onClick={() => {
												dispatch(toggleCheckoutForm(false))
											}}
											className="bg-gray-600 text-white px-6 py-2 rounded-lg hover:bg-gray-700 transition-colors"
										>
											Close
										</button>
									</div>
								</div>
							</div>
						) : (
							/* Form */
							<form onSubmit={handleSubmit} className="flex flex-col flex-1 overflow-hidden">
								{/* Pinned header */}
								<div className="px-4 sm:px-6 pt-6 pb-2 shrink-0">
									<h2 className="text-2xl font-bold">Checkout</h2>
									{/* Stays visible while the buyer scrolls back down to find the box. */}
									{termsError && checkoutStep === "details" && (
										<button
											type="button"
											onClick={() => termsRef.current?.scrollIntoView({ behavior: "smooth", block: "center" })}
											className="w-full text-left mt-3 rounded-lg p-3 bg-red-500/15 border border-red-500/50"
										>
											<p className="text-red-400 text-sm font-semibold">Terms &amp; Conditions required</p>
											<p className="text-gray-300 text-xs mt-0.5">
												Tick the box at the bottom of this form to continue. <span className="underline">Take me there</span>
											</p>
										</button>
									)}

									{/* The allowance is spent — there is no box to tick, so this explains
									    rather than pointing anywhere. */}
									{allowanceError && checkoutStep === "details" && bindingAllowance !== null && (
										<div className="mt-3 rounded-lg p-3 bg-red-500/15 border border-red-500/50">
											<p className="text-red-400 text-sm font-semibold">Ticket limit reached</p>
											<p className="text-gray-300 text-xs mt-0.5">{premiumAllowanceMessage(bindingAllowance.remaining, bindingAllowance.key)}</p>
										</div>
									)}
								</div>

								{/* Scrollable content */}
								{/* Body. Two columns from `lg` up — the form on the left, the money on the
								    right — and one column below that. Halving the height is what keeps the
								    whole dialog on screen without scrolling on a normal laptop.
								
								    `overflow-y-auto` stays as a FALLBACK, not as the design. On a short window,
								    or with several membership blocks and an error banner showing, dropping it
								    would put the T&C box and the submit button out of reach and make checkout
								    impossible. A scrollbar that rarely appears beats content nobody can get to. */}
								<div
									className={`flex-1 overflow-y-auto px-4 sm:px-6 py-2 ${
										selectionTotal > 0 ? "lg:grid lg:grid-cols-[minmax(0,1fr)_20rem] lg:gap-6 lg:items-start" : ""
									}`}
								>
									<div className="space-y-4">
									{checkoutStep === "details" && (
									<div className="space-y-4">
										{/* Approval notice for the CURRENT selection. Paid selections spell out that
										    the card is only authorized, since that is the part guests get wrong. */}
										{selectionNeedsApproval && (
											<div className="bg-[#F79432]/15 border border-[#F79432]/40 rounded-lg p-3">
												<p className="text-[#F79432] font-semibold text-sm">Approval Required</p>
												<p className="text-gray-300 text-xs mt-1">
													{/* Quote what Stripe actually holds: the DISCOUNTED ticket total, plus
													    the first membership period when one is being charged. `dueToday`
													    already carries that sum.

													    Branches on `chargedKeys`, NOT on what the ticket sells — a buyer who
													    already has the membership is only being held for the ticket, so the
													    "covers your first month" wording would overstate the hold.

													    The period follows the TICKET's interval — an annual bundle holds a
													    full year, which is a materially larger authorization to disclose. */}
													{isBidOrder
														? `Your card will be held for your bid of ${pricing.total.toLocaleString("en-US", { style: "currency", currency: "usd" })}. You're charged only if the host accepts your bid; otherwise the hold is released automatically within ${AUTH_HOLD_DAYS} days. ${BID_APPROVAL_NOTICE}`
														: selectionTotal <= 0
														? giftedChargedKeys.length > 0
															? `Your registration is subject to host approval. Nothing is charged now — your ${membershipLabelList(giftedChargedKeys)} is free for ${freePeriodLabel(appliedFreePeriod)} — but we'll ask for a card so it continues afterwards rather than stopping.`
															: "Your registration is subject to host approval."
														: paidChargedKeys.length > 0
															? `Your card will be authorized for ${(pricing.dueToday ?? pricing.total).toLocaleString("en-US", { style: "currency", currency: "usd" })} now to cover your ticket and first ${bundleInterval === "year" ? "year" : "month"} of ${membershipLabelList(paidChargedKeys)}. You are only charged and subscribed if approved; otherwise, the hold is automatically released within ${AUTH_HOLD_DAYS} days.`
															: giftedChargedKeys.length > 0
																? `Your card will be authorized for ${pricing.total.toLocaleString("en-US", { style: "currency", currency: "usd" })} now to cover your ticket only — your ${membershipLabelList(giftedChargedKeys)} is free for ${freePeriodLabel(appliedFreePeriod)} and starts if the host approves. You are only charged if approved; otherwise, the hold is automatically released within ${AUTH_HOLD_DAYS} days.`
																: `Your card will be authorized for ${pricing.total.toLocaleString("en-US", { style: "currency", currency: "usd" })} now but only charged if the host approves. The hold is automatically released if declined or if the host doesn't respond within ${AUTH_HOLD_DAYS} days.`}
												</p>
											</div>
										)}
										{/* Referral Code Field — first. Not on a bid: the bid IS the price. */}
										<div className={isBidOrder ? "hidden" : undefined}>
											<label className="block text-sm font-medium text-white mb-1.5">
												Referral Code <span className="text-gray-400 font-normal">(Optional)</span>
											</label>
											<div className="relative">
												<input
													type="text"
													name="referralCode"
													placeholder="Enter referral code"
													value={formData.referralCode}
													onChange={(e) => {
														handleInputChange(e)
														if (referralCodeValidationTimeoutRef.current) {
															clearTimeout(referralCodeValidationTimeoutRef.current)
														}
														const value = e.target.value.toUpperCase().trim()
														if (value) {
															referralCodeValidationTimeoutRef.current = setTimeout(() => {
																handleValidateReferralCode(value)
															}, 500)
														} else {
															setReferralCodeValid(null)
															setReferralCodeDiscount(null)
														}
													}}
													onBlur={() => {
														if (referralCodeValidationTimeoutRef.current) {
															clearTimeout(referralCodeValidationTimeoutRef.current)
														}
														if (formData.referralCode.trim()) {
															handleValidateReferralCode(formData.referralCode)
														}
													}}
													className="w-full p-3 bg-[#090C10] border border-[#444444] rounded-lg focus:outline-none focus:ring-2 focus:ring-purple-600 text-white [color-scheme:dark]"
												/>
												{validatingReferralCode && (
													<div className="absolute right-3 top-1/2 -translate-y-1/2">
														<Spinner />
													</div>
												)}
											</div>
											{referralCodeValid === true && referralCodeDiscount !== null && (
												<p className="text-sm text-green-500 mt-1.5 font-medium">
													{`✓ ${
														[
															referralCodeDiscount > 0
																? referralIsScoped && referralTicketNames.length > 0
																	? `You'll get ${referralCodeDiscount}% off ${referralTicketNames.join(", ")}`
																	: `You'll get ${referralCodeDiscount}% off your order`
																: "",
															// Only what the CODE adds. The ticket may already give free months, and
															// crediting the code with those would tell the buyer a code they didn't
															// need had earned them something.
															appliedReferralFreeMonths > ticketFreeMonths && chargedKeys.includes("premium") && referralCoversKey("premium")
																? `${appliedReferralFreeMonths} ${appliedReferralFreeMonths === 1 ? "month" : "months"} of Jetzy Premium free`
																: "",
														]
															.filter(Boolean)
															.join(" + ") || "Referral code is valid"
													}`}
												</p>
											)}
											{referralCodeValid === false && <p className="text-sm text-red-500 mt-1.5">{referralError || "Invalid or inactive referral code"}</p>}
										</div>
										<div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
											<input
												type="text"
												name="firstName"
												placeholder="First Name"
												value={formData.firstName}
												onChange={handleInputChange}
												className="w-full p-3 bg-[#090C10] border border-[#444444] rounded-lg focus:outline-none focus:ring-2 focus:ring-purple-600 [color-scheme:dark]"
												required
											/>
											<input
												type="text"
												name="lastName"
												placeholder="Last Name"
												value={formData.lastName}
												onChange={handleInputChange}
												className="w-full p-3 bg-[#090C10] border border-[#444444] rounded-lg focus:outline-none focus:ring-2 focus:ring-purple-600 [color-scheme:dark]"
												required
											/>
										</div>
										<div>
											<div className="relative">
												<input
													type="email"
													name="email"
													placeholder="Email"
													value={formData.email}
													onChange={handleInputChange}
													className="w-full p-3 bg-[#090C10] border border-[#444444] rounded-lg focus:outline-none focus:ring-2 focus:ring-purple-600 [color-scheme:dark]"
													required
												/>
												{checkingPremiumEmail && (
													<div className="absolute right-3 top-1/2 -translate-y-1/2">
														<Spinner />
													</div>
												)}
											</div>

											{/* Membership status for THIS address. Only shown when the selected
											    ticket actually sells a membership — otherwise it's noise.
											    The address decides whether a recurring charge is added, so this
											    is a price disclosure, not a nicety. */}
											{selectionSellsPremium && !checkingPremiumEmail && (
												<>
													{/* ---- Already a member on THIS address ----
													    Named individually, because a buyer holding one of two still has to
													    see that the other one is being charged.

													    "Logged in as" only when the session email IS the typed address:
													    membership follows the address typed here, so a logged-out guest
													    entering a member's email must not be told they're logged in as
													    someone else. */}
													{heldSelectionKeys.length > 0 && (
														<div className="mt-1.5 rounded-lg p-2.5" style={{ background: "rgba(34,197,94,0.12)", border: "1px solid rgba(34,197,94,0.4)" }}>
															{ownHeldKeys.length > 0 && (
																<p className="text-xs text-green-400">
																	🎟️ {membershipLabelList(ownHeldKeys)} Active Member:{" "}
																	{sessionEmail && sessionEmail.trim().toLowerCase() === formData.email.trim().toLowerCase()
																		? `Logged in as ${sessionEmail}.`
																		: `${formData.email.trim()}.`}{" "}
																	Your existing membership applies to this ticket
																</p>
															)}
															{viaHeldKeys.map((key) => (
																<p key={key} className={`text-xs text-green-400${ownHeldKeys.length > 0 ? " mt-1" : ""}`}>
																	🎟️ <strong>{MEMBERSHIPS[key].label} — included with your {MEMBERSHIPS[includedWithByEmail[key]!].label}.</strong>{" "}
																	{sessionEmail && sessionEmail.trim().toLowerCase() === formData.email.trim().toLowerCase()
																		? `Logged in as ${sessionEmail}.`
																		: `${formData.email.trim()}.`}{" "}
																	You won&apos;t be charged for it.
																</p>
															))}
																{/* They had CANCELLED it; this purchase switches the cancellation back off.
																    Recurring billing restarts, so it is said before they pay. */}
																{reactivationsByEmail
																	.filter((r) => heldSelectionKeys.includes(r.key))
																	.map((r) => {
																		const plan = membershipPlans.find((p) => p.key === r.key)
																		const rate = plan ? planPriceForInterval(plan, r.interval).label : null
																		const period = r.interval === "year" ? "year" : "month"
																		return (
																			<p key={`re-${r.key}`} className="text-xs mt-1" style={{ color: "#F5C518" }}>
																				🔄 Your {MEMBERSHIPS[r.key].label} was set to end when your paid {period} runs out. Booking this ticket
																				keeps it: it will renew{rate ? ` at ${rate}` : ` every ${period}`} until you cancel. Nothing extra is
																				charged today.
																			</p>
																		)
																	})}
															<a
																href={ROUTES.manageMembership}
																target="_blank"
																rel="noreferrer"
																className="text-xs underline text-green-400 mt-1 inline-block"
															>
																Click here to cancel/manage subscription
															</a>
														</div>
													)}

													{/* ---- Not held on this address: these memberships WILL be charged ----
													    One block each, so two products can't be collapsed into one price. */}
													{chargedKeys.length > 0 && (
														<div className="mt-1.5 rounded-lg p-2.5 space-y-2" style={{ background: "rgba(245,197,24,0.12)", border: "1px solid rgba(245,197,24,0.4)" }}>
															{chargedKeys.map((key) => {
																const plan = membershipPlans.find((p) => p.key === key)
																const name = plan?.name || MEMBERSHIPS[key].label
																// Priced at the TICKET's interval, matching the order summary beside it
																// and what `api/checkout` will charge. Reading the product default here
																// disclosed "$20/month, renews monthly" against a $200/year charge.
																const price = plan ? planPriceForInterval(plan, bundleInterval) : null
																const interval = price?.interval || plan?.interval || "month"
																// Per key: the ticket's own months apply to whatever it sells, a code's
																// only to Premium, and the larger wins.
																const freePeriod = freePeriodFor(key)
																const trialChargesFrom = freePeriodEndsAt(freePeriod).toLocaleDateString(
																	"en-US",
																	{ month: "short", day: "numeric", year: "numeric" },
																)
																return (
																	<div key={key} className="flex items-start gap-2">
																		<StarIcon className="w-4 h-4 flex-shrink-0 mt-0.5" style={{ color: "#F5C518" }} />
																		<div style={{ color: "#F5C518" }}>
																			<p className="text-xs font-semibold">
																				🎟️ {name}
																				{hasFreePeriod(freePeriod)
																					? ` — ${freePeriodLabel(freePeriod)} free`
																					: price?.label
																						? ` — ${price.label}`
																						: ""}
																			</p>
																			{/* On an approval ticket nothing is charged yet — the membership
																			    is held alongside the ticket and only starts if the host
																			    approves. On an instant ticket the card IS charged now, so the
																			    two must say different things about when money moves; the
																			    approval wording on an instant purchase would be a false
																			    statement about a charge at the point of sale. */}
																			<p className="text-xs mt-1">
																				{MEMBERSHIPS[key].checkoutBlurb}{" "}
																				{/* Three different statements about when money moves, and each has to be
																				    true of the order in front of the buyer: a trial charges nothing now
																				    but WILL charge later, an approval order charges only if approved, and
																				    an instant order charges today. Saying "charged today" over a free
																				    trial, or hiding the price that follows one, are both misstatements at
																				    the point of sale. */}
																				{upgradeKeys.includes(key)
																					? /* Monthly member, yearly ticket: an upgrade. Exact dates are on the
																					     receipt — this unauthenticated preview deliberately carries none. */
																					  `You're on ${MEMBERSHIPS[key].label} billed monthly. This ticket moves you to yearly: ${
																							price?.label || "the yearly price"
																					  } ${
																							selectionNeedsApproval ? "charged only if your registration is approved" : "charged today"
																					  }, covering the 12 months after your current paid month ends. Your monthly plan won't renew after that.${
																							MEMBERSHIPS[key].includes?.length
																								? ` ${membershipLabelList(MEMBERSHIPS[key].includes!)} stays included.`
																								: ""
																					  }`
																					: hasFreePeriod(freePeriod)
																					? `Free for ${freePeriodLabel(freePeriod)}${
																							price?.label ? `, then ${price.label}` : ""
																					  } from ${trialChargesFrom}. Cancel any time before then and you won't be charged.`
																					: selectionNeedsApproval
																						? `Charged only if your registration is approved and renews ${renewalAdverb(interval)} until canceled.`
																						: `Charged with your ticket today and renews ${renewalAdverb(interval)} until canceled.`}
																			</p>
																			{/* Concierge includes Premium — said under every Concierge charge, not only when the ticket
																			    happens to sell both, so the buyer knows Premium comes with it at no extra cost. */}
																			{membershipIncludesLine(key) && (
																				<p className="text-xs mt-1 font-semibold">✨ {membershipIncludesLine(key)} at no extra charge.</p>
																			)}
																		</div>
																	</div>
																)
															})}

															<p className="text-xs" style={{ color: "#F5C518" }}>
																Cancel anytime:{" "}
																<a
																	href={ROUTES.manageMembership}
																	target="_blank"
																	rel="noreferrer"
																	className="underline"
																	style={{ color: "#F79432" }}
																>
																	Manage subscription
																</a>
															</p>

															{/* The mismatch case: they ARE a member, but on a different address.
															    Left as-is they'd be billed a SECOND subscription — so this is a
															    warning about a duplicate charge, not an upsell. Only rendered when
															    there is actually another address to switch to. */}
															{sessionIsPremium && sessionEmail && chargedKeys.includes("premium") && (
																<button
																	type="button"
																	onClick={() => {
																		setFormData((prev) => ({ ...prev, email: sessionEmail }))
																		setHeldByEmail(null)
																	}}
																	className="text-xs underline text-left"
																	style={{ color: "#F79432" }}
																>
																	Use {sessionEmail} here to use your membership and prevent duplicate billing
																</button>
															)}
														</div>
													)}

													{heldByEmail === null && (
														<p className="text-xs text-gray-400 mt-1.5">
															This ticket includes {membershipLabelList(selectionKeys)}
															{membershipPlans.every((p) => p.label)
																? ` at ${membershipPlans.map((p) => `${p.name} ${p.label}`).join(" and ")}`
																: ""}
															. Enter your email — if you&apos;re already a member, you won&apos;t be charged for it again.
														</p>
													)}
												</>
											)}
										</div>
										<input
											type="tel"
											name="phone"
											placeholder="Phone Number"
											value={formData.phone}
											onChange={handleInputChange}
											className="w-full p-3 bg-[#090C10] border border-[#444444] rounded-lg focus:outline-none focus:ring-2 focus:ring-purple-600 [color-scheme:dark]"
											required
											pattern="^\+?[0-9]{7,15}$"
											title="Enter a valid phone number (e.g., +1234567890)"
										/>
										{phoneError && <span className="text-red-500 text-sm">{phoneError}</span>}

										{/* Terms & Conditions — required to register.
										    The account-creation sentence lives in the Terms themselves (§1.1: "By
										    signing up for this ticket, you create an account at Jetzy." — CEO,
										    2026-11-18), which is what this box consents to and what `acceptedTerms`
										    records. Kept out of the form by decision. */}
										<label
											ref={termsRef}
											className={`flex items-start gap-2 text-white cursor-pointer text-sm rounded-lg transition-colors ${termsError ? "bg-red-500/10 border border-red-500/50 p-2.5 -m-0.5" : ""}`}
										>
											<input
												type="checkbox"
												checked={acceptedTerms}
												onChange={(e) => {
													setAcceptedTerms(e.target.checked)
													if (e.target.checked) setTermsError(false)
												}}
												className="mt-0.5"
											/>
											<span>
												I agree to the <a href="/terms" target="_blank" rel="noreferrer" className="text-[#F79432] underline">Terms &amp; Conditions</a>.
											</span>
										</label>

										{/* The separate "I want to become a Jetzy Premium member" checkbox was
										    removed: the recurring terms now live in the Terms & Conditions the box
										    above links to. The DISCLOSURE blocks stay, and must — the amount, the
										    interval and "renews until you cancel" are still stated under the email
										    field and in the order summary, so the recurring charge is never
										    invisible at the point of purchase. */}
									</div>
									)}

									{/* Confirm the email. Proving the address is what creates the buyer's Jetzy
									    account and signs them in; the server refuses a booking without it. The
									    form behind it is kept as typed, so "Use a different email" loses nothing. */}
									{checkoutStep === "verify" && (
										<div className="space-y-3">
											<h3 className="font-bold text-white text-lg">Confirm your email</h3>
											<p className="text-sm text-gray-300">
												We sent a 6-digit code to <span className="text-white font-semibold break-all">{formData.email.trim()}</span>. It
												expires in 10 minutes.
											</p>
											<p className="text-xs text-gray-400">Can&apos;t find it? Check your spam or junk folder.</p>
											<label htmlFor="checkout-verify-otp" className="block text-xs text-gray-400 pt-1">
												6-digit code
											</label>
											<input
												id="checkout-verify-otp"
												type="text"
												inputMode="numeric"
												autoComplete="one-time-code"
												autoFocus
												maxLength={6}
												value={verifyOtp}
												onChange={(e) => setVerifyOtp(e.target.value.replace(/\D/g, ""))}
												placeholder="123456"
												className="w-full p-3 bg-[#090C10] border border-[#444444] rounded-lg text-center text-xl [color-scheme:dark] tracking-[0.5em] placeholder:tracking-normal placeholder:text-gray-500 focus:outline-none focus:ring-2 focus:ring-purple-600"
											/>
											{verifyError && <p className="text-sm text-red-400">{verifyError}</p>}
											<div className="flex items-center justify-between text-xs pt-1">
												<button
													type="button"
													onClick={() => {
														setCheckoutStep("details")
														setVerifyOtp("")
														setVerifyError(null)
													}}
													className="text-gray-400 underline underline-offset-2 hover:text-white"
												>
													Use a different email
												</button>
												<button
													type="button"
													onClick={startEmailVerification}
													disabled={verifyBusy || verifyCooldown > 0}
													className="text-gray-400 underline underline-offset-2 hover:text-white disabled:no-underline disabled:opacity-50"
												>
													{verifyCooldown > 0 ? `Resend in ${verifyCooldown}s` : "Resend code"}
												</button>
											</div>
											<p className="text-xs text-gray-500">No password needed — you&apos;ll be signed in with this email.</p>
										</div>
									)}

									{/* Custom Questions */}
									{checkoutStep === "questions" && visibleQuestions.length > 0 && (
										<div className="space-y-4">
											<h3 className="font-bold text-white border-t border-[#3E3E3E] pt-4">Additional Questions</h3>
											{visibleQuestions.map((q: any) => (
												<div key={q.id}>
													<label className="block text-sm font-medium text-white mb-1">
														{q.title}{q.isRequired && <span className="text-red-400 ml-1">*</span>}
													</label>
													{(q.type === 'text' || q.type === 'mobile' || q.type === 'website') && (
														q.responseLength === 'multi-line'
															? <textarea rows={3} placeholder={q.type === 'mobile' ? 'Phone number' : q.type === 'website' ? 'https://' : 'Your answer'} className="w-full p-3 bg-[#090C10] border border-[#444444] rounded-lg focus:outline-none text-white resize-none" value={customAnswers[q.id] || ''} onChange={e => setCustomAnswers(a => ({ ...a, [q.id]: e.target.value }))} />
															: <input type={q.type === 'mobile' ? 'tel' : q.type === 'website' ? 'url' : 'text'} placeholder={q.type === 'mobile' ? 'Phone number' : q.type === 'website' ? 'https://' : 'Your answer'} className="w-full p-3 bg-[#090C10] border border-[#444444] rounded-lg focus:outline-none text-white" value={customAnswers[q.id] || ''} onChange={e => setCustomAnswers(a => ({ ...a, [q.id]: e.target.value }))} />
													)}
													{q.type === 'social_profile' && (
														<div className="space-y-2">
															<input
																type="text"
																placeholder={`${q.platform ? q.platform.charAt(0).toUpperCase() + q.platform.slice(1) : 'Social'} profile URL (e.g. https://)`}
																disabled={!!noAccount[q.id]}
																className="w-full p-3 bg-[#090C10] border border-[#444444] rounded-lg focus:outline-none text-white disabled:opacity-40"
																value={noAccount[q.id] ? '' : (customAnswers[q.id] || '')}
																onChange={e => setCustomAnswers(a => ({ ...a, [q.id]: e.target.value }))}
															/>
															<label className="flex items-center gap-2 text-white cursor-pointer text-sm">
																<input
																	type="checkbox"
																	checked={!!noAccount[q.id]}
																	onChange={e => {
																		const checked = e.target.checked
																		setNoAccount(s => ({ ...s, [q.id]: checked }))
																		if (checked) {
																			setCustomAnswers(a => ({ ...a, [q.id]: noAccountNote[q.id] || `I don't have ${q.platform}` }))
																		} else {
																			setCustomAnswers(a => ({ ...a, [q.id]: '' }))
																		}
																	}}
																/>
																{`I don't have ${q.platform ? q.platform.charAt(0).toUpperCase() + q.platform.slice(1) : 'this'}`}
															</label>
															{noAccount[q.id] && (
																<input
																	type="text"
																	placeholder={`Optional: let the host know (e.g. I prefer not to share)`}
																	className="w-full p-3 bg-[#090C10] border border-[#444444] rounded-lg focus:outline-none text-white"
																	value={noAccountNote[q.id] || ''}
																	onChange={e => {
																		const note = e.target.value
																		setNoAccountNote(s => ({ ...s, [q.id]: note }))
																		setCustomAnswers(a => ({ ...a, [q.id]: note || `I don't have ${q.platform}` }))
																	}}
																/>
															)}
														</div>
													)}
													{q.type === 'options' && q.selectionType === 'single' && (
														<select className="w-full p-3 bg-[#090C10] border border-[#444444] rounded-lg text-white" value={customAnswers[q.id] || ''} onChange={e => setCustomAnswers(a => ({ ...a, [q.id]: e.target.value }))}>
															<option value="">Select an option</option>
															{(q.options || []).map((opt: string) => <option key={opt} value={opt} style={{ backgroundColor: '#090C10' }}>{opt}</option>)}
														</select>
													)}
													{q.type === 'options' && q.selectionType === 'multiple' && (
														<div className="space-y-1">
															{(q.options || []).map((opt: string) => (
																<label key={opt} className="flex items-center gap-2 text-white cursor-pointer">
																	<input type="checkbox" checked={(customAnswers[q.id] || []).includes(opt)} onChange={e => {
																		const prev: string[] = customAnswers[q.id] || []
																		setCustomAnswers(a => ({ ...a, [q.id]: e.target.checked ? [...prev, opt] : prev.filter((x: string) => x !== opt) }))
																	}} />
																	{opt}
																</label>
															))}
														</div>
													)}
													{q.type === 'multiple_choice' && (
														<div className="space-y-1">
															{(q.options || []).map((opt: string) => (
																<label key={opt} className="flex items-center gap-2 text-white cursor-pointer">
																	<input type="checkbox" checked={(customAnswers[q.id] || []).includes(opt)} onChange={e => {
																		const prev: string[] = customAnswers[q.id] || []
																		setCustomAnswers(a => ({ ...a, [q.id]: e.target.checked ? [...prev, opt] : prev.filter((x: string) => x !== opt) }))
																	}} />
																	{opt}
																</label>
															))}
														</div>
													)}
													{q.type === 'checkbox' && (
														q.options && q.options.length > 0
															? <div className="space-y-1">
																{q.options.map((opt: string) => (
																	<label key={opt} className="flex items-center gap-2 text-white cursor-pointer">
																		<input type="checkbox" checked={(customAnswers[q.id] || []).includes(opt)} onChange={e => {
																			const prev: string[] = customAnswers[q.id] || []
																			setCustomAnswers(a => ({ ...a, [q.id]: e.target.checked ? [...prev, opt] : prev.filter((x: string) => x !== opt) }))
																		}} />
																		{opt}
																	</label>
																))}
															</div>
															: <label className="flex items-center gap-2 text-white cursor-pointer">
																<input type="checkbox" checked={!!customAnswers[q.id]} onChange={e => setCustomAnswers(a => ({ ...a, [q.id]: e.target.checked }))} />
																{q.title}
															</label>
													)}
													{q.type === 'company' && (
														<div className="space-y-2">
															<input type="text" placeholder="Company name" className="w-full p-3 bg-[#090C10] border border-[#444444] rounded-lg text-white" value={(customAnswers[q.id] || {}).company || ''} onChange={e => setCustomAnswers(a => ({ ...a, [q.id]: { ...(a[q.id] || {}), company: e.target.value } }))} />
															{q.collectJobTitle && <input type="text" placeholder="Job title" className="w-full p-3 bg-[#090C10] border border-[#444444] rounded-lg text-white" value={(customAnswers[q.id] || {}).jobTitle || ''} onChange={e => setCustomAnswers(a => ({ ...a, [q.id]: { ...(a[q.id] || {}), jobTitle: e.target.value } }))} />}
														</div>
													)}
													{q.type === 'terms' && (
														<div className="space-y-2">
															{q.termsContentType === 'link'
																? <a href={q.termsContent} target="_blank" rel="noreferrer" className="text-blue-400 underline text-sm">{q.termsContent}</a>
																: <p className="text-sm text-gray-300 bg-[#090C10] p-3 rounded-lg border border-[#444]">{q.termsContent}</p>
															}
															<label className="flex items-center gap-2 text-white cursor-pointer">
																<input type="checkbox" checked={(customAnswers[q.id] || {}).agreed || false} onChange={e => setCustomAnswers(a => ({ ...a, [q.id]: { ...(a[q.id] || {}), agreed: e.target.checked } }))} />
																I agree to the terms
															</label>
															{q.collectSignature && <input type="text" placeholder="Type your name as signature" className="w-full p-3 bg-[#090C10] border border-[#444444] rounded-lg text-white" value={(customAnswers[q.id] || {}).signature || ''} onChange={e => setCustomAnswers(a => ({ ...a, [q.id]: { ...(a[q.id] || {}), signature: e.target.value } }))} />}
														</div>
													)}
												</div>
											))}
										</div>
									)}
									</div>

									{/* Order summary. Only for paid selections — a free RSVP has nothing to
									    break down and the rows would just be noise. */}
									{selectionTotal > 0 && (
										<div className="pt-4 lg:pt-0">
											<div className="rounded-lg bg-[#1A1A1A] border border-[#2E2E2E] p-3 text-sm">
												<div className="flex justify-between text-gray-300">
													<span>{isBidOrder ? "Your bid" : "Subtotal"}</span>
													<span>{pricing.subtotal.toLocaleString("en-US", { style: "currency", currency: "usd" })}</span>
												</div>
												{pricing.lines.map((line) => (
													<div key={line.label} className="flex justify-between text-green-400 mt-1">
														<span>{line.label}</span>
														<span>-{line.amount.toLocaleString("en-US", { style: "currency", currency: "usd" })}</span>
													</div>
												))}
												<div className="flex justify-between font-bold text-white mt-2 pt-2 border-t border-[#2E2E2E]">
													{/* Only qualify it as the TICKET total when a membership row follows —
													    otherwise "Ticket total" reads as though something else is coming. */}
													<span>{pricing.recurring?.length ? "Ticket total" : "Total"}</span>
													<span>{pricing.total.toLocaleString("en-US", { style: "currency", currency: "usd" })}</span>
												</div>

												{/* Each membership is an ADDITION, not a discount, and it recurs — so
												    every one gets its own row, with a single "due today" line below,
												    rather than being folded into the ticket total. */}
												{!!pricing.recurring?.length && (
													<>
														{pricing.recurring.map((membership) => (
															<div key={membership.label} className="flex justify-between mt-1" style={{ color: "#F5C518" }}>
																<span>{membership.label}</span>
																<span>
																	{hasFreePeriod(freePeriodFromRow(membership))
																		? `Free for ${freePeriodLabel(freePeriodFromRow(membership))}, then ${membership.amount.toLocaleString("en-US", { style: "currency", currency: "usd" })}/${membership.interval}`
																		: `${membership.amount.toLocaleString("en-US", { style: "currency", currency: "usd" })}/${membership.interval}`}
																</span>
															</div>
														))}
														<div className="flex justify-between font-bold text-white mt-2 pt-2 border-t border-[#2E2E2E]">
															{/* Nothing is taken on an approval order — it's a hold, not a charge. */}
															<span>{selectionNeedsApproval ? "Held today" : "Due today"}</span>
															<span>{(pricing.dueToday ?? pricing.total).toLocaleString("en-US", { style: "currency", currency: "usd" })}</span>
														</div>
														<p className="text-xs text-gray-400 mt-2">
															{/* One phrase per membership, because a single order can mix a gifted
															    one with a paid one and a single rate would misdescribe both. The
															    free months are named here as well as above: this is the sentence
															    that says what happens AFTER them. */}
															{selectionNeedsApproval
																? upgradeKeys.length > 0
																	? /* An upgrade starts nothing new: it moves an existing member to yearly. */
																	  `If the host approves, you're charged this amount and your ${membershipLabelList(upgradeKeys)} moves to yearly billing, renewing at ${pricing.recurring
																			.map((m) => renewalPhrase(m))
																			.join(" and ")} until you cancel. If they decline, nothing is charged and your monthly plan continues unchanged.`
																	: `If the host approves, you're charged this amount and your ${pricing.recurring.length > 1 ? "memberships begin" : "membership begins"}, renewing at ${pricing.recurring
																			.map((m) => renewalPhrase(m))
																			.join(" and ")} until you cancel. If they decline, nothing is charged.`
																: `Your ${pricing.recurring.length > 1 ? "memberships then renew" : "membership then renews"} at ${pricing.recurring
																	.map((m) => renewalPhrase(m))
																	.join(" and ")} until you cancel. You can cancel any time from your account.`}
														</p>
														{/* A $0 order that still sends the buyer to Stripe needs saying before they
															    get there. Stripe puts them on a page headed "Save payment information"
															    with no amount anywhere on it, and arriving at a card form after being
															    told the total is zero reads as a mistake — or as a charge about to
															    happen — unless they were told why. */}
														{(pricing.dueToday ?? pricing.total) === 0 && giftedChargedKeys.length > 0 && (
															<p className="text-xs mt-2" style={{ color: "#F5C518" }}>
																Nothing is charged now, but we&apos;ll ask for a card on the next screen — without one your{" "}
																{pricing.recurring.length > 1 ? "memberships would stop" : "membership would stop"} at the end of
																the free period instead of continuing.
															</p>
														)}
													</>
												)}
											</div>
										</div>
									)}
								</div>

								{/* Pinned action buttons */}
								<div className="px-4 sm:px-6 py-4 shrink-0 border-t border-[#2E2E2E]">
									{checkoutStep === "verify" ? (
										<button
											disabled={verifyBusy || isLoading || verifyOtp.trim().length < 4}
											type="submit"
											className="w-full bg-jetzy text-black font-bold px-6 py-3 rounded-xl transition-all transform hover:scale-105 shadow-lg disabled:opacity-50"
										>
											{verifyBusy || isLoading ? <Spinner /> : "Confirm and continue"}
										</button>
									) : checkoutStep === "questions" ? (
										<div className="flex gap-3">
											<button type="button" onClick={() => setCheckoutStep("details")} className="w-1/3 border border-[#444] text-white font-bold px-6 py-3 rounded-xl transition-all hover:bg-[#222]">Back</button>
											<button disabled={isLoading} type="submit" className="w-2/3 bg-jetzy text-black font-bold px-6 py-3 rounded-xl transition-all transform hover:scale-105 shadow-lg disabled:opacity-50">
												{isLoading ? <Spinner /> : selectionNeedsApproval ? "Request to Book" : "Submit"}
											</button>
										</div>
									) : (
										<button
											// Deliberately NOT disabled on missing terms. A dead button explains
											// nothing; letting the click through is what triggers the banner.
											disabled={isLoading || verifyBusy}
											type="submit"
											className="w-full bg-jetzy text-black font-bold px-6 py-3 rounded-xl transition-all transform hover:scale-105 shadow-lg disabled:opacity-50"
										>
											{isLoading || verifyBusy ? <Spinner /> : (visibleQuestions.length > 0 ? "Next" : selectionNeedsApproval ? "Request to Book" : "Submit")}
										</button>
									)}
								</div>
							</form>
						)}
					</div>
				</div>
			)}

			{/* No separate subscribe modal here any more: a bundled ticket sells the membership
			    as part of this checkout, so sending the buyer off to a second Stripe flow
			    mid-purchase would only risk charging them twice. */}
		</>
	)
}
