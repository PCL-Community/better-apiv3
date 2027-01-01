import { FishLogo } from "@/components/fish-logo";
import { LanguageSwitcher } from "@/components/language-switcher";
import { Banner, Heading } from "@primer/react";
import { getTranslations } from "@/client/language";

import { LoginForm } from "./login-form";

import { useSearchParams } from "@/client/navigation";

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

export default function LoginPage() {
    const error = useSearchParams().get("error");
    const t = getTranslations("Auth");
    const message = error
        ? KNOWN_AUTH_ERRORS.has(error)
            ? t(`errors.${error}` as Parameters<typeof t>[0])
            : t("errors.default")
        : null;

    return (
        <main className="gh-auth-shell">
            <title>{`${getTranslations("Meta")("loginTitle")} | better-apiv3`}</title>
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
