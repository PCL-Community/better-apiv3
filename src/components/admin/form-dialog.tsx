"use client";

import { Dialog } from "@primer/react";
import { useTranslations } from "next-intl";
import React, { useCallback, useRef } from "react";

export function FormDialog(
    {
        title,
        subtitle,
        confirmLabel,
        cancelLabel,
        confirmButtonType = "primary",
        pending = false,
        confirmDisabled = false,
        onCancel,
        onConfirm,
        children,
        width = "large",
    }: {
        title: string;
        subtitle?: string;
        confirmLabel: string;
        cancelLabel?: string;
        confirmButtonType?: "primary" | "danger" | "normal";
        pending?: boolean;
        confirmDisabled?: boolean;
        onCancel: () => void;
        onConfirm: () => void;
        children: React.ReactNode;
        width?: "small" | "medium" | "large" | "xlarge";
    },
) {
    const t = useTranslations("Common");
    const firstFieldRef = useRef<HTMLElement | null>(null);
    const formRef = useCallback((node: HTMLFormElement | null) => {
        firstFieldRef.current =
            node?.querySelector<HTMLElement>(
                "input:not([disabled]):not([type=\"hidden\"]), select:not([disabled]), textarea:not([disabled])",
            ) ?? null;
    }, []);

    return (
        <Dialog
            title={title}
            {...(
                subtitle
                    ? { subtitle }
                    : {}
            )}
            width={width}
            onClose={onCancel}
            initialFocusRef={firstFieldRef}
            footerButtons={[
                {
                    content: cancelLabel ?? t("cancel"),
                    onClick: onCancel,
                    disabled: pending,
                },
                {
                    content: confirmLabel,
                    buttonType: confirmButtonType,
                    onClick: onConfirm,
                    disabled: pending || confirmDisabled,
                    loading: pending,
                },
            ]}
        >
            <form
                ref={formRef}
                onSubmit={(event) => {
                    event.preventDefault();
                    if (!pending && !confirmDisabled) {
                        onConfirm();
                    }
                }}
            >
                <button type="submit" hidden/>
                {children}
            </form>
        </Dialog>
    );
}
