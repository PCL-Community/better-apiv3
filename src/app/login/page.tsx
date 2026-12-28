import { FishLogo } from "@/components/fish-logo";
import { LanguageSwitcher } from "@/components/language-switcher";
import { getServerSession } from "@/infrastructure/auth/server";
import { Banner, Heading } from "@primer/react";
import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { redirect } from "next/navigation";

import { LoginForm } from "./login-form";

export const dynamic = "force-dynamic";

export async function generateMetadata(): Promise<Metadata> {
    const t = await getTranslations("Meta");
    return {
        title: t("loginTitle"),
    };
}

const KNOWN_AUTH_ERRORS = new Set([
    "LOGIN_NOT_ELIGIBLE",
    "GITHUB_ACCOUNT_REQUIRED",
    "GITHUB_TOKEN_INVALID",
    "GITHUB_ORG_ACCESS_RESTRICTED",
    "GITHUB_TEAM_ACCESS_RESTRICTED",
    "GITHUB_UNAVAILABLE",
    "GITHUB_RATE_LIMITED",
    "SERVICE_UNAVAILABLE",
    "account_not_linked",
    "state_not_found",
    "state_mismatch",
    "invalid_callback_request",
    "no_code",
    "access_denied",
    "unable_to_create_session",
    "signup_disabled",
]);

export default async function LoginPage({
    searchParams,
}: {
    searchParams: Promise<{ error?: string; error_description?: string }>;
}) {
    const session = await getServerSession();
    if (session) {
        redirect("/admin");
    }

    const [params, t] = await Promise.all([searchParams, getTranslations("Auth")]);

    const message = params.error
        ? KNOWN_AUTH_ERRORS.has(params.error)
            ? t(`errors.${params.error}` as Parameters<typeof t>[0])
            : t("errors.default")
        : null;

    return (
        <main className="gh-auth-shell">
            <div className="gh-auth-topbar">
                <LanguageSwitcher />
            </div>
            <div className="gh-auth-container">
                <div className="gh-auth-card">
                    <div className="gh-auth-header">
                        <span
                            className="gh-auth-logo"
                            aria-hidden="true"
                        >
                            <FishLogo size={40} />
                        </span>
                        <Heading
                            as="h1"
                            variant="medium"
                            style={{ fontWeight: 400 }}
                        >
                            {t("signInHeading")}
                        </Heading>
                    </div>

                    {message ? (
                        <Banner
                            variant="critical"
                            title={t("cannotSignIn")}
                            description={message}
                        />
                    ) : null}

                    <LoginForm />
                </div>
            </div>
        </main>
    );
}
