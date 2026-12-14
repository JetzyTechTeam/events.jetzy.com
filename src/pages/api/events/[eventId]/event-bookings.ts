import { canHost } from "@/lib/event-hosts"
import { Bookings } from "@/models/events/bookings";
import { Events } from "@/models/events";
import { NextApiRequest, NextApiResponse } from "next";
import { ensureDbConnected } from "@/configs/database";
import { getServerSession } from "next-auth";
import { authOptions } from "@/pages/api/auth/[...nextauth]";

/**
 * Bookings for an event, used by the admin panel on the public event page.
 *
 * Was unauthenticated. Booking documents now carry Stripe identifiers on `payment`,
 * so this is restricted to the event owner (or an admin) and the Stripe ids are
 * projected out — no client surface needs them.
 */
export default async function handler(
  req: NextApiRequest,
  res: NextApiResponse
) {
  await ensureDbConnected()
  if (req.method !== "GET") {
    return res.status(405).json({ message: "Method not allowed" });
  }

  const { eventId } = req.query;

  if (!eventId) {
    return res.status(400).json({ message: "Event ID is required" });
  }

  const session = await getServerSession(req, res, authOptions)
  const userId = (session?.user as any)?._id?.toString()
  if (!userId) {
    return res.status(401).json({ message: "Not authenticated" });
  }

  try {
    const role = (session?.user as any)?.role
    const isAdmin = role === "admin" || role === "super admin"

    const event = await Events.findById(eventId).select("_id ownerId coHostIds coHostRoles")
    if (!event) {
      return res.status(404).json({ message: "Event not found" });
    }
    if (!isAdmin && !canHost(event, (session as any)?.user, ["guests", "approvals", "questions", "sales", "details", "tickets"])) {
      return res.status(403).json({ message: "Not authorized to view bookings for this event" });
    }

    const bookings = await Bookings.find({ eventId: eventId })
      .select(
        // No Stripe identifier reaches a host's browser: payment and checkout ids, and the
        // subscription / customer / card ids that membership rows and upgrades carry.
        "-payment.paymentIntentId -payment.checkoutSessionId -payment.subscriptionId -payment.paymentMethodId " +
          "-payment.memberships.subscriptionId -payment.memberships.upgradeFrom.subscriptionId -payment.memberships.upgradeFrom.customerId",
      )
      // Newest booking first — the panel pages client-side, so page 1 must be the latest.
      // `_id` breaks ties and orders rows written without `createdAt` (mobile app / admin
      // portal) deterministically at the bottom instead of leaving them to natural order.
      .sort({ createdAt: -1, _id: -1 });

    // Plain objects (what res.json produced anyway) + the marketing link's name, so the event
    // page's Bookings panel can show "via Instagram bio". Never fails the request.
    const { attachMarketingLinkLabels } = await import("@/lib/marketing-link-server");
    const rows = await attachMarketingLinkLabels(eventId, bookings.map((b: any) => b.toJSON()));

    return res.status(200).json(rows);
  } catch (error) {
    console.error("Error fetching bookings:", error);
    return res.status(500).json({ message: "Error fetching bookings" });
  }
}
