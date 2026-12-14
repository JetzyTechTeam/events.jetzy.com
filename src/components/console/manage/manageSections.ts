import type { ComponentType, SVGProps } from "react"
import {
	PencilSquareIcon,
	UsersIcon,
	TagIcon,
	QuestionMarkCircleIcon,
	ClipboardDocumentListIcon,
	MegaphoneIcon,
	CheckBadgeIcon,
	PhotoIcon,
	LinkIcon,
	UserPlusIcon,
} from "@heroicons/react/24/outline"
import type { HostPermission } from "@/lib/event-hosts"

export type ManageSectionKey =
	| "overview"
	| "guests"
	| "referralCodes"
	| "marketingLinks"
	| "customQuestions"
	| "responses"
	| "blasts"
	| "approvals"
	| "photoRequests"
	| "coHosts"

export interface ManageSection {
	key: ManageSectionKey
	label: string
	icon: ComponentType<SVGProps<SVGSVGElement>>
	/** The Chakra `Tabs` index this section's panel sits at. */
	index: number
}

/**
 * The Manage Event sections, in TAB ORDER. The desktop `TabList` and the mobile section
 * switcher both render from this list, so the two can never disagree about which index opens
 * which panel — and the `TabPanels` in manage.tsx must keep the same order.
 *
 * Approvals is conditional and sits BEFORE Photo Requests, so its presence shifts Photo
 * Requests by one. That is why indices are assigned here, by position, and never written down
 * anywhere else — look one up with `manageSectionIndex`.
 */
/**
 * The co-host role module each section needs (`src/lib/event-hosts.ts`). Overview and Co-hosts
 * are always shown — Overview turns read-only without "details".
 */
export const SECTION_PERMISSION: Partial<Record<ManageSectionKey, HostPermission>> = {
	guests: "guests",
	referralCodes: "promotion",
	marketingLinks: "promotion",
	customQuestions: "questions",
	responses: "questions",
	blasts: "messaging",
	approvals: "approvals",
	photoRequests: "albums",
}

export function buildManageSections(hasApprovalTickets: boolean, canSee: (key: ManageSectionKey) => boolean = () => true): ManageSection[] {
	const ordered: Array<Omit<ManageSection, "index"> | null> = [
		{ key: "overview", label: "Overview", icon: PencilSquareIcon },
		{ key: "guests", label: "Guests", icon: UsersIcon },
		{ key: "referralCodes", label: "Referral Codes", icon: TagIcon },
		{ key: "marketingLinks", label: "Marketing Links", icon: LinkIcon },
		{ key: "customQuestions", label: "Custom Questions", icon: QuestionMarkCircleIcon },
		{ key: "responses", label: "Responses", icon: ClipboardDocumentListIcon },
		{ key: "blasts", label: "Blasts", icon: MegaphoneIcon },
		hasApprovalTickets ? { key: "approvals", label: "Approvals", icon: CheckBadgeIcon } : null,
		{ key: "photoRequests", label: "Photo Requests", icon: PhotoIcon },
		// Last, so adding it shifted no existing tab index (2026-12-14).
		{ key: "coHosts", label: "Co-hosts", icon: UserPlusIcon },
	]
	return ordered
		.filter((s): s is Omit<ManageSection, "index"> => s !== null && canSee(s.key))
		.map((s, index) => ({ ...s, index }))
}

/** The tab index of a section, or -1 when it isn't shown (Approvals on an event without it). */
export function manageSectionIndex(sections: ManageSection[], key: ManageSectionKey): number {
	return sections.find((s) => s.key === key)?.index ?? -1
}
