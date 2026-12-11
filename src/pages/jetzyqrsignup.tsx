import React, { useState } from "react"
import Head from "next/head"
import Image from "next/image"
import Link from "next/link"
import { GetServerSideProps } from "next"
import { useAnalytics } from "@/contexts/AnalyticsContext"
import EmailCodeSignIn from "@/components/auth/EmailCodeSignIn"
import { QR_SIGNUP_SOURCE } from "@/lib/qrSignups"

// Image Assets
import BgImage from "@Jetzy/assets/qrscanner signup/Rectangle background.png"
import HeroImage from "@Jetzy/assets/qrscanner signup/Rectangle 6002.png"
import LogoImage from "@Jetzy/assets/qrscanner signup/jetzy logo 2.png"
import SuccessIllustration from "@Jetzy/assets/qrscanner signup/Email campaign-pana 1.png"

type ViewState = "SIGNUP" | "SUCCESS"

// Same store links the welcome email uses.
const APP_STORE_LINK = "https://apps.apple.com/us/app/jetzy-connect-travel-enjoy/id1019546379"
const PLAY_STORE_LINK = "https://play.google.com/store/apps/details?id=com.icreon.travelconnect"

/**
 * The QR landing page. Since 2026-12-02 it is the portal's one sign-in form (`EmailCodeSignIn`):
 * email + optional phone → 6-digit code by email → signed in (location field removed 2026-12-03). A NEW account is recorded as a QR
 * signup server-side (`verify-login-otp` writes the `EventUsers` row every QR report counts); an
 * existing member who scans is simply signed in.
 */
export default function JetzyQRSignup() {
    const { sessionId } = useAnalytics()

    const [view, setView] = useState<ViewState>("SIGNUP")
    const [isNewAccount, setIsNewAccount] = useState(false)
    // Marks a NEW account as a QR signup server-side (the QR reports count that row).
    const qrPayload = { ...(sessionId && { signupSessionId: sessionId }) }

    return (
        <div className="relative min-h-screen w-full font-sans text-gray-900 overflow-hidden flex flex-col items-center bg-gradient-to-br from-[#fdf2f8] via-[#f5f3ff] to-[#f0f9ff]">
            <Head>
                <title>Welcome to Jetzy | Signup</title>
            </Head>

            {/* Background Image (Subtle overlay) */}
            <div className="absolute inset-0 z-0 opacity-10 pointer-events-none">
                <Image src={BgImage} alt="Background" fill className="object-cover" priority />
            </div>

            {/* Header with Logo */}
            <header className="relative z-20 w-full bg-white pt-[13px] pb-[13px] shadow-sm flex justify-center items-center border-b border-gray-50">
                <div className="relative h-[89px] w-[90px]">
                    <Image src={LogoImage} alt="Jetzy Logo" fill className="object-contain" priority />
                </div>
            </header>

            {/* Main Container */}
            <main className="relative z-10 flex flex-col items-center justify-center p-4 sm:p-6 w-full max-w-none flex-1 mb-10">
                {view === "SIGNUP" ? (
                    <div className="bg-white rounded-[20px] shadow-xl overflow-hidden w-full max-w-[648px] md:min-h-[828px] transition-all duration-500 animate-in fade-in slide-in-from-bottom-4 flex flex-col">
                        {/* Hero Image */}
                        <div className="p-2 w-full pb-0">
                            <div className="relative w-full aspect-[632/245] max-w-[632px] overflow-hidden rounded-[10px] mx-auto">
                                <Image src={HeroImage} alt="Travel Destinations" fill className="object-cover" priority />
                            </div>
                        </div>

                        {/* Form Content */}
                        <div className="px-6 sm:px-12 py-8 flex flex-col items-center flex-1">
                            <h1 className="text-2xl sm:text-3xl font-bold text-center mb-2 text-[#1A1A1A]">Welcome to Jetzy</h1>
                            <p className="text-center text-[22px] sm:text-[28px] font-extrabold leading-tight tracking-[-0.01em] text-[#1A1A1A] mb-3 px-2">
                                Join Jetzy and get up to <span className="text-[#F79432]">70% discount</span>
                            </p>
                            <p className="text-gray-500 text-center text-[16px] sm:text-[18px] mb-8 px-2 sm:px-6 leading-relaxed">
                                Jetzy is an &quot;invite-only&quot; social club where you can access VIP perks and exclusive discounts of up to 70% for travel &amp; leisure.
                            </p>

                            <div className="w-full max-w-[559px] mb-8">
                                <EmailCodeSignIn
                                    theme="light"
                                    requireTerms={false}
                                    qr={qrPayload}
                                    ssoAttribution={{ signupSource: QR_SIGNUP_SOURCE, ...(sessionId && { signupSessionId: sessionId }) }}
                                    onSignedIn={({ isNewUser }) => {
                                        setIsNewAccount(isNewUser === true)
                                        setView("SUCCESS")
                                    }}
                                />
                            </div>
                        </div>
                    </div>
                ) : (
                    <div className="bg-white rounded-[20px] shadow-xl p-6 sm:p-14 flex flex-col items-center w-full max-w-[648px] md:min-h-[828px] transition-all duration-500 animate-in zoom-in-95 flex-1">
                        <h1 className="text-[28px] sm:text-[32px] font-semibold text-center mb-4 text-[#1A1A1A] tracking-[-0.02em] leading-tight">
                            {isNewAccount ? "Welcome to Jetzy!" : "Welcome back!"}
                        </h1>
                        <p className="text-gray-500 text-center text-[16px] sm:text-[18px] font-normal tracking-[-0.01em] mb-8 max-w-[480px] leading-relaxed px-2 sm:px-4">
                            {isNewAccount
                                ? <>Your Jetzy account is ready and you&apos;re signed in. Download the Jetzy app and log in with this email address &mdash; the first time, use &quot;Forgot Password&quot; to set a password for the app.</>
                                : <>You&apos;re signed in. Download the Jetzy app and log in with the same email address.</>}
                        </p>

                        {/* Success Illustration */}
                        <div className="relative w-full max-w-[577px] aspect-[577/385] h-auto mb-8">
                            <Image src={SuccessIllustration} alt="" fill className="object-contain" />
                        </div>

                        <div className="w-full flex flex-col items-center mt-auto mb-6 gap-4">
                            <a
                                id="download-ios"
                                href={APP_STORE_LINK}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="w-full max-w-[558px] h-[64px] rounded-full bg-[#f99839] text-[18px] font-bold text-white shadow-lg shadow-orange-100 hover:bg-[#faac5a] transition-all active:scale-[0.98] flex items-center justify-center"
                            >
                                Download for iPhone
                            </a>
                            <a
                                id="download-android"
                                href={PLAY_STORE_LINK}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="w-full max-w-[558px] h-[64px] rounded-full border border-[#161616] text-[18px] font-bold text-gray-700 hover:bg-gray-50 transition-all active:scale-[0.98] flex items-center justify-center"
                            >
                                Download for Android
                            </a>
                            <Link href="/" className="text-sm text-gray-500 hover:text-[#f99839] underline mt-2">
                                Browse events
                            </Link>
                        </div>
                    </div>
                )}
            </main>

            <footer className="relative z-10 mt-auto py-8 text-center w-full">
                <p className="text-xs text-gray-500">
                    By creating an account, you agree to our Terms of Service and Privacy Policy.
                </p>
            </footer>
        </div>
    )
}

export const getServerSideProps: GetServerSideProps<any, any> = async (context) => {
    return { props: {} }
}
