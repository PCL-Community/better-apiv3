import { Banner, Button } from "@primer/react";
import type { ReactNode } from "react";
import { useTranslations } from "use-intl";

import { ApiClientError } from "@/api/errors";
import { useCursorRecovery } from "@/app/use-cursor-recovery";
import { localizeApiError } from "@/i18n/errors";

export function ListResults({
    busy,
    error,
    retry,
    appendError = false,
    children,
}: {
    busy: boolean;
    error: Error | null;
    retry: () => void;
    appendError?: boolean;
    children: ReactNode;
}) {
    const t = useTranslations("Common");
    const errors = useTranslations("ApiErrors");
    const recovering = useCursorRecovery({ error });

    if (error instanceof ApiClientError && [401, 403, 404].includes(error.status)) {
        throw error;
    }

    const failed = error && !recovering;
    return (
        <div
            className="gh-list-results"
            aria-busy={busy || recovering}
            inert={busy || recovering}
        >
            {(!failed || appendError) && children}
            {failed && (
                <Banner
                    variant="critical"
                    title={localizeApiError(error, errors, t("loadFailed"))}
                    primaryAction={<Button onClick={retry}>{t("retry")}</Button>}
                />
            )}
        </div>
    );
}
