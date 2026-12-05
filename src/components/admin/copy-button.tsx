"use client";

import { useFlash } from "@/components/admin/flash";
import { copyText } from "@/lib/clipboard";
import { CopyIcon } from "@primer/octicons-react";
import { Button } from "@primer/react";
import { useTranslations } from "next-intl";

export function CopyButton(
    {
        value,
        label,
    }: {
        value: string;
        label?: string;
    },
) {
    const t = useTranslations("Common");
    const { showFlash } = useFlash();

    return (
        <Button
            leadingVisual={CopyIcon}
            onClick={async () => {
                if (await copyText(value)) {
                    showFlash(t("copiedToClipboard"), "success");
                } else {
                    showFlash(t("copyFailed"), "danger");
                }
            }}
        >
            {label ?? t("copyCommand")}
        </Button>
    );
}
