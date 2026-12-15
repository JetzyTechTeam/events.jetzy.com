import React, { Fragment, useState } from "react"
import { Disclosure, Menu, Transition } from "@headlessui/react"
import { Bars3Icon, BellIcon, ChevronDownIcon, XMarkIcon } from "@heroicons/react/24/outline"
import { classNames } from "@Jetzy/lib/utils"
import { ConsoleNavbarProps, Pages, Roles } from "@Jetzy/types"
import Logo from "@Jetzy/assets/logo/logo.png"
import Image from "next/image"
import { ROUTES } from "@Jetzy/configs/routes"
import { signOut, useSession } from "next-auth/react"
import Link from "next/link"
import { useRouter } from "next/router"
import { useAppDispatch } from "@Jetzy/redux/stores"
import { destroySession } from "@Jetzy/redux/reducers/appSlice"
import { requestAppLeave } from "@/hooks/useUnsavedDraftGuard"
import QRCodeModal from "@Jetzy/components/events/QRCodeModal"
import { usePremiumStatus } from "@/hooks/usePremiumStatus"
import { useMembershipDialog } from "@/hooks/useMembershipDialog"

const navigation = [
	{ name: Pages.Dasshboard, href: ROUTES.dashboard.index },
	{ name: Pages.Events, href: ROUTES.dashboard.events.index },
	{ name: Pages.Bookings, href: ROUTES.dashboard.bookings.index },
	{ name: 'Analytics', href: '/console/analytics' },
	{ name: 'Create Event', href: ROUTES.dashboard.events.create },
]

export default function ConsoleNavbar({ page }: ConsoleNavbarProps) {
	// Logout user from system
	const { data: session } = useSession()
	const dispatch = useAppDispatch()
	const { isPremium: isPremiumMember } = usePremiumStatus()
	// The dialog, not the portal: the portal has plan switching off by design, so sending a
	// member straight there left them no way to move from monthly to annual. Cancellation is
	// still one click in, under "Manage in Stripe".
	const { open: openMembershipDialog, dialog: membershipDialog, label: membershipLabel } = useMembershipDialog()

	const signOutNow = () => {
		// Clear Redux session storage first
		dispatch(destroySession({}))
		// Then sign out
		signOut({ callbackUrl: "/" })
	}

	const logout = () => {
		// `signOut` is a FULL page load, so a page holding unpublished changes would be met by
		// the browser's own "Leave site?" dialog — whose wording we cannot set, and which on
		// iOS Safari may not appear at all. This is our own button, so we can ask properly
		// first. `requestAppLeave` returns false when there is nothing pending, and logout
		// proceeds untouched.
		if (requestAppLeave(signOutNow)) return
		signOutNow()
	}

	const user = {
		name: session?.user?.name || (session?.user as any)?.fullName || "User",
		email: session?.user?.email,
		imageUrl: session?.user?.image,
		id: (session?.user as any)?._id || (session?.user as any)?.id,
	}

	// By account id, not the name+id slug: the session's name and id can come from two different
	// accounts under one email (Users vs EventUsers), and that slug then matches nobody. The
	// profile page resolves an id in both collections and builds its share link from the record.
	const profileHref = `/profile/${user.id}`

	const { pathname } = useRouter()

	// @ts-ignore
	const userRole = session?.user?.role
	const userName = session?.user?.name || (session?.user as any)?.fullName
	const isAdmin =
		userRole === "admin" ||
		userRole === "super admin" ||
		userName?.toLowerCase() === "super admin"
	const [isSignupQROpen, setIsSignupQROpen] = useState(false)
	const signupQRUrl = typeof window !== "undefined" ? `${window.location.origin}/jetzyqrsignup` : "/jetzyqrsignup"

	const navigation = [
		{ name: Pages.Dasshboard, href: ROUTES.dashboard.index },
		{ name: "Share Profile", href: profileHref },
		{ name: Pages.Events, href: ROUTES.dashboard.events.index },
		{ name: "Bookings", href: ROUTES.dashboard.bookings.index },
		{ name: "Analytics", href: "/console/analytics" },
		{ name: "Premium Applications", href: "/console/admin/premium-applications" },
		{ name: "Email Attendees", href: "/console/admin/email-attendees" },
		{ name: "Event Announcements", href: "/console/admin/announcements" },
		{ name: "Jetzy User Signup", href: "/jetzyqrsignup" },
		{ name: "Create Event", href: ROUTES.dashboard.events.create },
		{ name: "Support", href: ROUTES.support },
		{ name: "Support Requests", href: ROUTES.dashboard.support },
	]

	const filteredNavigation = isAdmin
		? navigation.filter((item) => item.name !== Pages.Dasshboard)
		: userRole === Roles.USER
			? [
				{ name: "All Events", href: "/" },
				{ name: "My Events", href: ROUTES.dashboard.events.index },
				{ name: "Create Event", href: ROUTES.dashboard.events.create },
				{ name: Pages.Bookings, href: ROUTES.dashboard.bookings.index },
				{ name: "Support", href: ROUTES.support },
				{ name: "Share Profile", href: profileHref },
			]
			: [{ name: "Share Profile", href: profileHref }]

	// Admin-only tools live under one "Manage" menu on desktop. Nine inline links didn't fit the
	// row: the long labels wrapped onto two lines and the bar lost its alignment. Same links, same
	// targets — the mobile panel still lists everything flat.
	const ADMIN_MENU_NAMES = ["Premium Applications", "Email Attendees", "Event Announcements", "Support Requests", "Jetzy User Signup"]
	const inlineNavigation = filteredNavigation.filter((item) => !ADMIN_MENU_NAMES.includes(item.name))
	const adminMenuItems = ADMIN_MENU_NAMES.map((name) => filteredNavigation.find((item) => item.name === name)).filter(
		(item): item is { name: string; href: string } => !!item,
	)
	const adminMenuActive = adminMenuItems.some((item) => pathname === item.href)
	const isActive = (item: { name: string; href: string }) => pathname === item.href || item.name === page

	return (
		<>
		<Disclosure as="nav" className="bg-gray-800">
			{({ open }) => (
				<>
					<div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
						<div className="flex h-16 items-center justify-between">
							<div className="flex items-center">
								<div className="flex-shrink-0">
									<Link href="/"><Image className="h-10 w-10 cursor-pointer" src={Logo} alt="Jetzy Events" /></Link>
								</div>
								<div className="hidden lg:block">
									<div className="ml-8 flex items-center gap-1">
										{inlineNavigation.map((item) =>
											item.name === "Jetzy User Signup" ? (
												<button
													key={item.name}
													onClick={() => setIsSignupQROpen(true)}
													className="whitespace-nowrap rounded-md px-3 py-2 text-sm font-medium text-gray-300 hover:bg-gray-700 hover:text-white"
												>
													{item.name}
												</button>
											) : (
												<Link
													key={item.name}
													href={item.href}
													className={classNames(
														isActive(item) ? "bg-gray-900 text-white" : "text-gray-300 hover:bg-gray-700 hover:text-white",
														"whitespace-nowrap rounded-md px-3 py-2 text-sm font-medium",
													)}
													aria-current={isActive(item) ? "page" : undefined}
												>
													{item.name}
												</Link>
											)
										)}

										{adminMenuItems.length > 0 && (
											<Menu as="div" className="relative">
												<Menu.Button
													className={classNames(
														adminMenuActive ? "bg-gray-900 text-white" : "text-gray-300 hover:bg-gray-700 hover:text-white",
														"inline-flex items-center gap-1 whitespace-nowrap rounded-md px-3 py-2 text-sm font-medium focus:outline-none",
													)}
												>
													Manage
													<ChevronDownIcon className="h-4 w-4" aria-hidden="true" />
												</Menu.Button>
												<Transition
													as={Fragment}
													enter="transition ease-out duration-100"
													enterFrom="transform opacity-0 scale-95"
													enterTo="transform opacity-100 scale-100"
													leave="transition ease-in duration-75"
													leaveFrom="transform opacity-100 scale-100"
													leaveTo="transform opacity-0 scale-95"
												>
													<Menu.Items className="absolute left-0 z-50 mt-2 w-56 origin-top-left rounded-md border border-gray-700 bg-gray-800 p-1 shadow-xl focus:outline-none">
														{adminMenuItems.map((item) => (
															<Menu.Item key={item.name}>
																{({ active }) =>
																	item.name === "Jetzy User Signup" ? (
																		<button
																			onClick={() => setIsSignupQROpen(true)}
																			className={classNames(active ? "bg-gray-700 text-white" : "text-gray-300", "block w-full rounded-md px-3 py-2 text-left text-sm font-medium")}
																		>
																			{item.name}
																		</button>
																	) : (
																		<Link
																			href={item.href}
																			className={classNames(
																				pathname === item.href ? "bg-gray-900 text-white" : active ? "bg-gray-700 text-white" : "text-gray-300",
																				"block rounded-md px-3 py-2 text-sm font-medium",
																			)}
																			aria-current={pathname === item.href ? "page" : undefined}
																		>
																			{item.name}
																		</Link>
																	)
																}
															</Menu.Item>
														))}
													</Menu.Items>
												</Transition>
											</Menu>
										)}
									</div>
								</div>
							</div>
							<div className="hidden lg:block">
								<div className="ml-4 flex items-center md:ml-6">
									<button
										type="button"
										className="relative rounded-full bg-gray-800 p-1 text-gray-400 hover:text-white focus:outline-none focus:ring-2 focus:ring-white focus:ring-offset-2 focus:ring-offset-gray-800"
									>
										<span className="absolute -inset-1.5" />
										<span className="sr-only">View notifications</span>
										<BellIcon className="h-6 w-6" aria-hidden="true" />
									</button>

									{/* Profile dropdown */}
									<Menu as="div" className="relative ml-3">
										<div>
											<Menu.Button className="relative flex max-w-xs items-center rounded-full bg-gray-800 text-sm focus:outline-none focus:ring-2 focus:ring-white focus:ring-offset-2 focus:ring-offset-gray-800">
												<span className="absolute -inset-1.5" />
												<span className="sr-only">Open user menu</span>
												{user.imageUrl ? (
													<img className="h-10 w-10 rounded-full object-cover" src={user.imageUrl} alt="" />
												) : (
													<div className="h-10 w-10 rounded-full bg-app flex items-center justify-center text-black font-bold text-xs uppercase">
														{user.name
															?.split(" ")
															.map((n: string) => n[0])
															.join("")
															.substring(0, 2)}
													</div>
												)}
											</Menu.Button>
										</div>
										<Transition
											as={Fragment}
											enter="transition ease-out duration-100"
											enterFrom="transform opacity-0 scale-95"
											enterTo="transform opacity-100 scale-100"
											leave="transition ease-in duration-75"
											leaveFrom="transform opacity-100 scale-100"
											leaveTo="transform opacity-0 scale-95"
										>
											<Menu.Items className="absolute right-0 z-50 mt-2 w-56 origin-top-right rounded-md border border-gray-700 bg-gray-800 p-1 shadow-xl focus:outline-none">
												<Menu.Item>
													{({ active }) => (
														<div className="mb-1 border-b border-gray-700 pb-1">
															<p className="text-[10px] font-bold text-gray-500 px-3 pt-2 uppercase tracking-wider">Signed in as</p>
															<p className="text-xs text-white px-3 font-semibold truncate">{user.name}</p>
															<p className="text-[10px] text-gray-400 px-3 pb-2 truncate">{user.email}</p>
														</div>
													)}
												</Menu.Item>
												<Menu.Item>
													{({ active }) => (
														<Link href={profileHref} className={classNames(active ? "bg-gray-700 text-white" : "text-gray-300", "block rounded-md px-3 py-2 text-sm font-medium")}>
															Share Profile
														</Link>
													)}
												</Menu.Item>
												{/* Hosts subscribe too, and a membership bought with a ticket has to be
												    cancellable from wherever the member happens to be. */}
												{isPremiumMember && (
													<Menu.Item>
														{({ active }) => (
															<a
																onClick={openMembershipDialog}
																className={classNames("cursor-pointer", active ? "bg-gray-700 text-white" : "text-gray-300", "block rounded-md px-3 py-2 text-sm font-medium")}
															>
																{membershipLabel}
															</a>
														)}
													</Menu.Item>
												)}
												<Menu.Item>
													{({ active }) => (
														<a
															onClick={logout}
															data-analytics-ignore=""
															className={classNames("cursor-pointer", active ? "bg-gray-700" : "", "block rounded-md px-3 py-2 text-sm text-red-400 font-medium")}
														>
															Logout
														</a>
													)}
												</Menu.Item>
											</Menu.Items>
										</Transition>
									</Menu>
								</div>
							</div>
							<div className="-mr-2 flex lg:hidden">
								{/* Mobile menu button */}
								<Disclosure.Button className="relative inline-flex items-center justify-center rounded-md bg-gray-800 p-2 text-gray-400 hover:bg-gray-700 hover:text-white focus:outline-none focus:ring-2 focus:ring-white focus:ring-offset-2 focus:ring-offset-gray-800">
									<span className="absolute -inset-0.5" />
									<span className="sr-only">Open main menu</span>
									{open ? <XMarkIcon className="block h-6 w-6" aria-hidden="true" /> : <Bars3Icon className="block h-6 w-6" aria-hidden="true" />}
								</Disclosure.Button>
							</div>
						</div>
					</div>

					<Disclosure.Panel className="lg:hidden">
						<div className="space-y-1 px-2 pb-3 pt-2 sm:px-3">
							{filteredNavigation.map((item) =>
								item.name === "Jetzy User Signup" ? (
									<Disclosure.Button
										key={item.name}
										as="button"
										onClick={() => setIsSignupQROpen(true)}
										className={classNames(
											"text-gray-300 hover:bg-gray-700 hover:text-white",
											"block w-full text-left rounded-md px-3 py-2 text-base font-medium",
										)}
									>
										{item.name}
									</Disclosure.Button>
								) : (
									<Disclosure.Button
										key={item.name}
										as={Link}
										href={item.href}
										className={classNames(
											pathname === item.href || item.name === page ? "bg-gray-900 text-white" : "text-gray-300 hover:bg-gray-700 hover:text-white",
											"block rounded-md px-3 py-2 text-base font-medium",
										)}
										aria-current={pathname === item.href || item.name === page ? "page" : undefined}
									>
										{item.name}
									</Disclosure.Button>
								)
							)}
						</div>
						<div className="border-t border-gray-700 pb-3 pt-4">
							<div className="flex items-center px-5">
								<div className="flex-shrink-0">
									{user.imageUrl ? (
										<img className="h-10 w-10 rounded-full object-cover" src={user.imageUrl} alt="" />
									) : (
										<div className="h-10 w-10 rounded-full bg-app flex items-center justify-center text-black font-bold text-xs uppercase">
											{user.name
												?.split(" ")
												.map((n: string) => n[0])
												.join("")
												.substring(0, 2)}
										</div>
									)}
								</div>
								{/* `min-w-0` is what lets `truncate` work inside a flex row — without it the
								    email (unbreakable, and the fallback when no name is set) widens the
								    panel instead of ellipsising. */}
								<div className="ml-3 min-w-0">
									<div className="text-base font-medium leading-none text-white truncate">{user.name}</div>
									<div className="text-sm font-medium leading-none text-gray-400 truncate">{user.email}</div>
								</div>
								<button
									type="button"
									className="relative ml-auto flex-shrink-0 rounded-full bg-gray-800 p-1 text-gray-400 hover:text-white focus:outline-none focus:ring-2 focus:ring-white focus:ring-offset-2 focus:ring-offset-gray-800"
								>
									<span className="absolute -inset-1.5" />
									<span className="sr-only">View notifications</span>
									<BellIcon className="h-6 w-6" aria-hidden="true" />
								</button>
							</div>
							<div className="mt-3 space-y-1 px-2">
								<Disclosure.Button
									as="button"
									onClick={logout}
									data-analytics-ignore=""
									className="block w-full text-left rounded-md px-3 py-2 text-base font-medium text-red-400 hover:bg-gray-700 hover:text-white"
								>
									Logout
								</Disclosure.Button>
							</div>
						</div>
					</Disclosure.Panel>
				</>
			)}
		</Disclosure>
		<QRCodeModal
			isOpen={isSignupQROpen}
			onClose={() => setIsSignupQROpen(false)}
			url={signupQRUrl}
			title="Jetzy User Signup"
		/>
		{membershipDialog}
		</>
	)
}
