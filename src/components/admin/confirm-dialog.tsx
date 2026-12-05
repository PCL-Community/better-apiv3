"use client";

import { ConfirmationDialog } from "@primer/react";
import { useTranslations } from "next-intl";
import React from "react";

export function ConfirmDialog(
    {
        title,
        confirmLabel,
        cancelLabel,
        confirmButtonType = "danger",
        width = "large",
        pending = false,
        onCancel,
        onConfirm,
        children,
    }: {
        title: string;
        confirmLabel?: string;
        cancelLabel?: string;
        confirmButtonType?: "danger" | "primary" | "normal";
        width?: "small" | "medium" | "large" | "xlarge";
        pending?: boolean;
        onCancel: () => void;
        onConfirm: () => void;
        children: React.ReactNode;
    },
) {
    const t = useTranslations("Common");
    return (
        <ConfirmationDialog
            title={title}
            cancelButtonContent={cancelLabel ?? t("cancel")}
            confirmButtonContent={confirmLabel ?? t("confirm")}
            confirmButtonType={confirmButtonType}
            confirmButtonLoading={pending}
            width={width}
            onClose={(gesture) => {
                if (gesture === "confirm") {
                    onConfirm();
                } else {
                    onCancel();
                }
            }}
        >
            <div className="gh-dialog-confirm-body">{children}</div>
        </ConfirmationDialog>
    );
}
