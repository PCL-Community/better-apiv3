"use client";

import { copyText } from "@/lib/clipboard";
import { CheckIcon, CopyIcon } from "@primer/octicons-react";
import { Button } from "@primer/react";
import { useTranslations } from "next-intl";
import { useEffect, useId, useState } from "react";

const clipboardChange = new EventTarget();

export function CopyButton({ value, label }: { value: string; label?: string }) {
    const t = useTranslations("Common");
    const id = useId();
    const [result, setResult] = useState<{ value: string; copied: boolean } | null>(null);
    useEffect(() => {
        const reset = () => setResult(null);
        clipboardChange.addEventListener("copy", reset);
        return () => clipboardChange.removeEventListener("copy", reset);
    }, []);
    useEffect(() => {
        if (!result?.copied) {
            return;
        }
        const timer = setTimeout(() => setResult(null), 1800);
        return () => clearTimeout(timer);
    }, [result]);

    const copied = result?.value === value && result.copied;
    const failed = result?.value === value && !result.copied;
    const text = label ?? t("copyCommand");
    return (
        <>
            <Button
                leadingVisual={copied
                    ? CheckIcon
                    : CopyIcon}
                aria-live="polite"
                aria-describedby={failed
                    ? id
                    : undefined}
                onClick={async () => {
                    const success = await copyText(value);
                    clipboardChange.dispatchEvent(new Event("copy"));
                    setResult({ value, copied: success });
                }}
            >
                <span style={{ display: "inline-grid" }}>
                    <span style={{
                        gridArea: "1 / 1",
                        visibility: copied
                            ? "hidden"
                            : "visible",
                    }}>
                        {text}
                    </span>
                    <span style={{
                        gridArea: "1 / 1",
                        visibility: copied
                            ? "visible"
                            : "hidden",
                    }}>
                        {t("copied")}
                    </span>
                </span>
            </Button>
            {failed && (
                <span
                    id={id}
                    role="alert"
                    style={{ flexBasis: "100%", color: "var(--fgColor-danger)", fontSize: 13 }}
                >
                    {t("copyFailed")}
                </span>
            )}
        </>
    );
}
