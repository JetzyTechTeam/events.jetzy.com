import { Model, Schema } from "mongoose"
import { BookingStatus, IBookings } from "./types"
import { dbconn } from "@/configs/database"
import { EventTracker } from "./event-tracker"
import { Events } from "."

const customAnswerSchema = new Schema(
	{
		questionId: { type: String, required: true },
		answer: { type: Schema.Types.Mixed, required: true },
	},
	{ _id: false }
)

/**
 * Stripe money state for a booking. Nested rather than flattened so "this booking
 * has money attached" is a single truthy check that free bookings trivially fail,
 * and so the whole block can be stripped from API projections in one shot.
 */
/**
 * One membership sold with a booking. An ARRAY, because a single ticket may sell both Jetzy
 * Premium and Full Concierge, and each becomes its own independent Stripe subscription.
 *
 * `key` deliberately has no `enum`: an unrecognised value must be storable and then ignored
 * by `ticketMemberships` / `membershipKeyForProductId`, not rejected at save time. A schema
 * rejection here would fail a save AFTER the card was charged.
 */
const bookingMembershipSchema = new Schema(
	{
		key: { type: String, required: true },
		status: { type: String, enum: ["pending", "active", "failed"], required: true },
		/** Major units — the first period, this membership's share of `payment.amount`. */
		amount: { type: Number, required: false },
		priceId: { type: String, required: false },
		interval: { type: String, required: false },
		/**
		 * Free months granted by a referral code. Stored, not re-resolved: `approve.ts` never
		 * sees the Stripe session, and a code edited while a request sits pending must not
		 * change the deal the buyer was quoted.
		 */
		trialMonths: { type: Number, required: false },
		/** Free DAYS instead of months (Concierge's 14-day default). Never both — `src/lib/free-period.ts`. */
		trialDays: { type: Number, required: false },
		/** What it renews at after the free months. `amount` is 0 on those, being money moved. */
		renewalAmount: { type: Number, required: false },
		/**
		 * Present when this row upgrades an existing subscription (monthly → yearly). No default:
		 * absent means an ordinary sale. `paidThrough` is ISO — when the new period starts.
		 */
		upgradeFrom: {
			type: new Schema(
				{
					subscriptionId: { type: String, required: true },
					customerId: { type: String, required: false },
					paidThrough: { type: String, required: false },
				},
				{ _id: false },
			),
			required: false,
			default: undefined,
		},
		subscriptionId: { type: String, required: false },
		lastError: { type: String, required: false },
	},
	{ _id: false },
)

const bookingPaymentSchema = new Schema(
	{
		provider: { type: String, default: "stripe" },
		checkoutSessionId: { type: String, index: true },
		paymentIntentId: { type: String, index: true },
		/**
		 * The card to bill the memberships on, when there is no PaymentIntent to read it off.
		 *
		 * Only written by the setup-mode session — a FREE ticket whose membership is also free
		 * for a while. Every other order has a PaymentIntent and `approve.ts` takes the payment
		 * method from that; here no money ever moved, so the SetupIntent is the only record of
		 * the card, and without it an approved booking would create a subscription Stripe
		 * cancels the moment the free months run out.
		 */
		paymentMethodId: { type: String, required: false },
		// ---- Memberships this purchase sold ----
		//
		// Every subscription is created AFTER the money moves — immediately for a straight
		// purchase, at approval for a held one — so everything needed to create it lives here:
		// `api/bookings/approve.ts` and the fulfilment path work from the booking document and
		// never see the Stripe Checkout Session or its metadata.
		//
		// The subscriptions outlive the booking; cancelling one never touches the other.
		memberships: {
			type: [bookingMembershipSchema],
			required: false,
		},
		// DEPRECATED — the single-product shape, superseded by `memberships`. Still declared so
		// bookings taken before the second product remain readable; never written for new ones.
		subscriptionId: { type: String, index: true },
		premiumStatus: {
			type: String,
			enum: ["pending", "active", "failed"],
			required: false,
		},
		premiumAmount: { type: Number, required: false },
		premiumPriceId: { type: String, required: false },
		premiumInterval: { type: String, required: false },
		captureMethod: { type: String, enum: ["automatic", "manual"], default: "automatic" },
		status: {
			type: String,
			enum: ["authorized", "capturing", "captured", "canceled", "expired", "failed"],
		},
		amount: { type: Number, default: 0 }, // major units (dollars), matches booking.total
		currency: { type: String, default: "usd" },
		authorizedAt: { type: Date },
		authExpiresAt: { type: Date },
		capturedAt: { type: Date },
		canceledAt: { type: Date },
		lastError: { type: String },
	},
	{ _id: false }
)

const bookingSchema = new Schema<IBookings>(
	{
		bookingRef: {
			type: String,
			required: true,
			unique: true,
			index: true,
		},
		eventId: {
			type: Schema.Types.ObjectId,
			required: true,
			index: true,
		},
		bookerUserId: {
			type: Schema.Types.ObjectId,
			required: false,
			index: true,
		},
		checkoutUserId: {
			type: Schema.Types.ObjectId,
			required: false,
			index: true,
		},
		tickets: [
			{
				ticketId: {
					type: Schema.Types.ObjectId,
					required: true,
				},
				quantity: {
					type: Number,
					required: true,
				},
			},
		],
		status: {
			type: String,
			enum: {
				values: Object.values(BookingStatus),
				message: "Invalid booking status",
			},
			default: BookingStatus.PENDING,
		},
		customerName: {
			type: String,
			required: true,
		},
		customerEmail: {
			type: String,
			required: true,
			index: true,
		},
		customerPhone: {
			type: String,
			required: true,
		},
		subTotal: {
			type: Number,
			default: 0,
		},
		// The guest's bid on a bid ticket ("name your price", `src/lib/ticket-bid.ts`) — the price
		// of the ONE seat. NO default: absent = an ordinary booking at the ticket's list price.
		// Read through `bookingUnitPrice`, never the ticket's current price.
		bidAmount: {
			type: Number,
			required: false,
		},
		tax: {
			type: Number,
			default: 0,
		},
		total: {
			type: Number,
			default: 0,
		},
		referralCode: {
			type: String,
			required: false,
		},
		// The event's marketing link (`event-marketing-links`) that last brought this buyer to
		// the event page within the 30-day window — see `src/lib/marketing-link.ts`. No default:
		// absent means "direct / no link", including every booking made before links existed.
		// `marketingLinkTag` is a snapshot of the link's tag so a report still reads after the
		// link is deleted.
		marketingLinkId: {
			type: Schema.Types.ObjectId,
			required: false,
		},
		marketingLinkTag: {
			type: String,
			required: false,
		},
		discountAmount: {
			type: Number,
			default: 0,
		},
		premiumMemberDiscountApplied: {
			type: Boolean,
			default: false,
		},
		// The two discount rates that produced `discountAmount`, stored separately so a
		// confirmation email sent later (e.g. on paid approval) can itemise Premium vs
		// referral instead of lumping them together. No default: bookings created before
		// this existed leave them undefined and fall back to a single combined line.
		referralDiscountPercentage: {
			type: Number,
			required: false,
		},
		premiumMemberDiscountPercentage: {
			type: Number,
			required: false,
		},
		customAnswers: {
			type: [customAnswerSchema],
			required: false,
			default: [],
		},
		// Absent for free bookings and for every booking predating paid approval.
		payment: {
			type: bookingPaymentSchema,
			required: false,
		},
		// Consent captured at booking time (T&C incl. agreeing to a Jetzy account)
		acceptedTerms: {
			type: Boolean,
			default: false,
		},
		acceptedTermsAt: {
			type: Date,
			required: false,
		},
		// Set when the booking is cancelled. No defaults: bookings predating this leave both
		// undefined rather than claiming they were cancelled by a guest at the epoch.
		cancelledAt: {
			type: Date,
			required: false,
		},
		cancelledBy: {
			type: String,
			enum: ["guest", "host", "admin"],
			required: false,
		},
		// Set when a host or admin changed the ticket quantities after the booking was made
		// (`api/bookings/update-tickets`). No defaults, same reasoning as the two above: a
		// booking that was never edited leaves both undefined rather than claiming an edit.
		//
		// This is the ONLY thing in the codebase that mutates a booking's contents after
		// creation, and check-in counts, capacity and the guest's ticket all hang off those
		// rows — so the before/after is recorded, not just the fact that something happened.
		ticketsEditedAt: {
			type: Date,
			required: false,
		},
		ticketsEditedBy: {
			type: String,
			enum: ["host", "admin"],
			required: false,
		},
		// No `default: []` — that would write an empty array onto every legacy booking the
		// first time it was saved, turning "never edited" into "edited zero times".
		ticketsEditHistory: {
			type: [
				{
					_id: false,
					at: { type: Date, required: true },
					by: { type: String, required: true },
					byUserId: { type: Schema.Types.ObjectId, required: false },
					from: [{ _id: false, ticketId: Schema.Types.ObjectId, quantity: Number }],
					to: [{ _id: false, ticketId: Schema.Types.ObjectId, quantity: Number }],
				},
			],
			required: false,
		},
		// ---- A pending request edited from the Approvals interface (`api/bookings/update-request`) ----
		//
		// `adjustedTickets` is the LOWER quantity a host or admin intends to approve on a request
		// that carries a card hold. It is stored BESIDE `tickets`, never in place of it: `tickets`
		// stays exactly what the card is held for, and the reduction becomes real only at
		// approval, where the existing partial capture takes less and Stripe releases the rest.
		//
		// The failure direction is the reason. A path that ignores this field approves the request
		// as the guest made it and charges the full hold for the full tickets — consistent. Had
		// the edit rewritten `tickets` instead, a path that forgot would capture the full hold for
		// fewer tickets, and there are no refunds to put that right.
		//
		// A FREE request has no hold, so its edit changes `tickets` directly and never writes this.
		//
		// `default: undefined` on both arrays — mongoose otherwise gives every array path `[]`,
		// which would turn "never edited" into "edited to nothing".
		adjustedTickets: {
			type: [{ _id: false, ticketId: Schema.Types.ObjectId, quantity: Number }],
			required: false,
			default: undefined,
		},
		adjustedTicketsAt: {
			type: Date,
			required: false,
		},
		adjustedTicketsBy: {
			type: String,
			enum: ["host", "admin"],
			required: false,
		},
		// The name on the booking was corrected by a host or admin. The booking only — never the
		// guest's account, and never the email, which is what identity and memberships follow.
		customerNameEditHistory: {
			type: [
				{
					_id: false,
					at: { type: Date, required: true },
					by: { type: String, required: true },
					byUserId: { type: Schema.Types.ObjectId, required: false },
					from: { type: String, required: false },
					to: { type: String, required: true },
				},
			],
			required: false,
			default: undefined,
		},
		isDeleted: {
			type: Boolean,
			default: false,
		},
	},
	{
		timestamps: true,
		methods: {
			// Whenever a new booking is made we need to update the event tracker
			async updateEventTracker() {
				const eventTracker = await EventTracker.findOne({ eventId: this.eventId })
				if (!eventTracker) return

				eventTracker.bookedTickets += this.tickets.reduce((acc, curr) => acc + curr.quantity, 0)
				await eventTracker.save()
			},

			// Get the event details
			async getEvent() {
				const event = await Events.findOne({ _id: this.eventId }, "_id name location startsOn endsOn tickets")
				if (!event) return null
				return event
			},
		},
	},
)

export const Bookings: Model<IBookings> = dbconn.models["Bookings"] || dbconn.model<IBookings>("Bookings", bookingSchema)
