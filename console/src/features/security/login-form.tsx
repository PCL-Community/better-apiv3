import { MarkGithubIcon } from "@primer/octicons-react";
import { Banner, Button } from "@primer/react";
import { useState } from "react";
import { useTranslations } from "use-intl";

import { signIn } from "./accounts";

export function LoginForm({ destination }: { destination?: string }) {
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
                        signIn(destination);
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
