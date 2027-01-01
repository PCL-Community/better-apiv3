import { DownloadIcon, KeyIcon } from "@primer/octicons-react";
import { Button } from "@primer/react";
import { useTranslations } from "use-intl";

import type { PublicationAccess } from "./access";
import type { usePublication } from "./use-publication";

type Tools = { access: NonNullable<PublicationAccess>; tools: ReturnType<typeof usePublication> };

export function PublicationTools({ access, tools }: Tools) {
    const t = useTranslations("Automation");
    return (
        <>
            <Button
                leadingVisual={KeyIcon}
                disabled={tools.pending}
                onClick={() => void tools.open("device")}
            >
                {t("devices")}
            </Button>
            {access.owner && access.channels.length > 0 && (
                <Button
                    leadingVisual={DownloadIcon}
                    disabled={tools.pending}
                    onClick={() => void tools.open("export")}
                >
                    {t("exportAction")}
                </Button>
            )}
        </>
    );
}
