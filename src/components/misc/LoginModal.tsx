import React from "react"
import { Dialog, Transition } from "@headlessui/react"
import { XMarkIcon } from "@heroicons/react/24/outline"
import { useRouter } from "next/router"
import { Success } from "@Jetzy/lib/_toaster"
import EmailCodeSignIn from "@/components/auth/EmailCodeSignIn"

interface LoginModalProps {
	isOpen: boolean
	onClose: () => void
	/** Kept for callers; signup and login are one form now, so nothing calls it. */
	onSwitchToSignup?: () => void
	onLoginSuccess?: () => void
}

/**
 * The sign-in pop-up on the discussion pages — the same one email + optional phone + code form as `/login`
 * (CEO, 2026-12-02). No password, no separate signup.
 *
 * After signing in the person STAYS on the page they were reading (the props are reloaded so
 * anything session-dependent re-renders). It used to send them to the home page or the console.
 */
const LoginModal: React.FC<LoginModalProps> = ({ isOpen, onClose, onLoginSuccess }) => {
	const router = useRouter()

	const handleSignedIn = ({ isNewUser }: { isNewUser?: boolean }) => {
		if (isNewUser) Success("Welcome to Jetzy!", "Your account is created and you're signed in.")
		else Success("Welcome back!", "You're signed in to your Jetzy account.")
		onClose()
		if (onLoginSuccess) {
			onLoginSuccess()
			return
		}
		router.replace(router.asPath, undefined, { scroll: false })
	}

	return (
		<Transition appear show={isOpen}>
			<Dialog as="div" className="relative z-[60]" onClose={onClose}>
				<Transition.Child
					as="div"
					className="fixed inset-0 bg-black/40 backdrop-blur-sm"
					enter="ease-out duration-300"
					enterFrom="opacity-0"
					enterTo="opacity-100"
					leave="ease-in duration-200"
					leaveFrom="opacity-100"
					leaveTo="opacity-0"
				/>

				<div className="fixed inset-0 overflow-y-auto">
					<div className="flex min-h-full items-center justify-center p-4">
						<Transition.Child
							as="div"
							className="w-full max-w-md"
							enter="ease-out duration-300"
							enterFrom="opacity-0 scale-95"
							enterTo="opacity-100 scale-100"
							leave="ease-in duration-200"
							leaveFrom="opacity-100 scale-100"
							leaveTo="opacity-0 scale-95"
						>
							<Dialog.Panel className="relative transform overflow-hidden rounded-2xl bg-[#1E1E1E] border border-[#434343] p-6 sm:p-8 shadow-2xl transition-all">
								<button
									type="button"
									onClick={onClose}
									aria-label="Close"
									className="absolute top-4 right-4 text-gray-400 hover:text-white transition-colors"
								>
									<XMarkIcon className="h-6 w-6" />
								</button>

								<Dialog.Title as="h3" className="text-2xl font-bold text-white text-center mb-6">
									Sign in or create an account
								</Dialog.Title>

								<EmailCodeSignIn onSignedIn={handleSignedIn} />
							</Dialog.Panel>
						</Transition.Child>
					</div>
				</div>
			</Dialog>
		</Transition>
	)
}

export default LoginModal
