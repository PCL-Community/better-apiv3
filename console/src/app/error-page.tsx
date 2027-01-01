import { AlertIcon, SyncIcon } from "@primer/octicons-react";
import { Button, Heading, Text } from "@primer/react";
import { useNavigate } from "@tanstack/react-router";
import { useEffect } from "react";
import { useTranslations } from "use-intl";

export default function GlobalError({
    error,
    reset,
}: {
    error: Error & { digest?: string };
    reset: () => void;
}) {
    const navigate = useNavigate();
    const t = useTranslations("Errors");
    const tCommon = useTranslations("Common");

    useEffect(() => {
        console.error(error);
    }, [error]);

    return (
        <main className="gh-status-shell">
            <div className="gh-status-card">
                <span
                    className="gh-status-icon"
                    aria-hidden="true"
                >
                    <AlertIcon size={22} />
                </span>
                <code className="gh-code">{error.digest ?? "ERROR"}</code>
                <Heading
                    as="h1"
                    variant="medium"
                >
                    {t("pageLoadFailed")}
                </Heading>
                <Text
                    size="small"
                    style={{ color: "var(--fgColor-muted)" }}
                >
                    {t("pageLoadFailedDesc")}
                </Text>
                <div style={{ display: "flex", gap: 8, justifyContent: "center", marginTop: 4 }}>
                    <Button
                        variant="primary"
                        leadingVisual={SyncIcon}
                        onClick={reset}
                    >
                        {tCommon("retry")}
                    </Button>
                    <Button onClick={() => navigate({ to: "/admin" })}>
                        {tCommon("backToAdmin")}
                    </Button>
                </div>
            </div>
        </main>
    );
}
