import { DownloadIcon } from "@primer/octicons-react";
import { Button, Dialog } from "@primer/react";
import { useLocale, useTranslations } from "use-intl";

import { formatDateTime } from "@/lib/format";

import type { Publication } from "./sparkle-manager";
import styles from "./sparkle.module.css";

export function PublicationDialog({
    projectId,
    row,
    summary,
    onClose,
}: {
    projectId: string;
    row: Publication;
    summary: string;
    onClose: () => void;
}) {
    const t = useTranslations("Sparkle");
    const common = useTranslations("Common");
    const locale = useLocale();
    const url = `/control/projects/${projectId}/distribution/sparkle/${row.id}`;

    return (
        <Dialog
            title={t("details")}
            width="large"
            onClose={onClose}
            footerButtons={[{ content: common("close"), onClick: onClose }]}
        >
            <div className={styles.details}>
                <strong>{summary}</strong>
                <div>
                    {t("colCreatedAt")} {formatDateTime(row.createdAt, locale)} UTC
                </div>
                <div>
                    {t("colExpiresAt")} {formatDateTime(row.expiresAt, locale)} UTC
                </div>
                <div>
                    SHA-256 <code>{row.sha256}</code>
                </div>
                <div>
                    <Button
                        as="a"
                        leadingVisual={DownloadIcon}
                        href={url}
                        download
                    >
                        {t("download")}
                    </Button>
                </div>
            </div>
        </Dialog>
    );
}
