"use client";

import { authClient } from "@/infrastructure/auth/client";
import { MarkGithubIcon } from "@primer/octicons-react";
import { Banner, Button } from "@primer/react";
import { useTranslations } from "next-intl";
import { useState } from "react";

export function LoginForm() {
    const t = useTranslations("Auth");
    const [pending, setPending] = useState(false);
    const [error, setError] = useState<string | null>(null);

    return (
        <div style={{ display: "grid", gap: 12 }}>
            {error ? (
                <Banner
                    variant="critical"
                    title={error}
                    onDismiss={() => setError(null)}
                />
            ) : null}
            <Button
                type="button"
                variant="primary"
                size="medium"
                block
                leadingVisual={MarkGithubIcon}
                loading={pending}
                onClick={async () => {
                    setPending(true);
                    setError(null);
                    try {
                        const { error: authError } = await authClient.signIn.social({
                            provider: "github",
                            callbackURL: "/admin",
                            errorCallbackURL: "/login",
                        });
                        if (authError) {
                            setError(authError.message ?? t("githubSignInFailed"));
                        }
                    } catch {
                        setError(t("githubSignInRetry"));
                    } finally {
                        setPending(false);
                    }
                }}
            >
                {pending ? t("redirecting") : t("signInWithGithub")}
            </Button>
        </div>
    );
}
