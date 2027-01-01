import { StopIcon } from "@primer/octicons-react";
import { Heading, LinkButton, Text } from "@primer/react";
import { useTranslations } from "use-intl";

import ConsoleLink from "@/components/router-link";

export default function NotFoundPage() {
    const t = useTranslations("Errors");
    const tCommon = useTranslations("Common");

    return (
        <main className="gh-status-shell">
            <div className="gh-status-card">
                <span
                    className="gh-status-icon"
                    aria-hidden="true"
                >
                    <StopIcon size={22} />
                </span>
                <code className="gh-code">404</code>
                <Heading
                    as="h1"
                    variant="medium"
                >
                    {t("notFoundTitle")}
                </Heading>
                <Text
                    size="small"
                    style={{ color: "var(--fgColor-muted)" }}
                >
                    {t("notFoundDesc")}
                </Text>
                <div style={{ marginTop: 4 }}>
                    <LinkButton
                        as={ConsoleLink}
                        href="/admin"
                        variant="primary"
                    >
                        {tCommon("backToAdmin")}
                    </LinkButton>
                </div>
            </div>
        </main>
    );
}
