"use client";

import { ConfirmationDialog } from "@primer/react";

export function ConfirmDialog(
    {
        title,
        confirmLabel = "确认",
        confirmButtonType = "danger",
        pending = false,
        onCancel,
        onConfirm,
        children,
    }: {
        title: string;
        confirmLabel?: string;
        confirmButtonType?: "danger" | "primary" | "normal";
        pending?: boolean;
        onCancel: () => void;
        onConfirm: () => void;
        children: React.ReactNode;
    },
) {
    return (
        <ConfirmationDialog
            title={title}
            confirmButtonContent={confirmLabel}
            confirmButtonType={confirmButtonType}
            confirmButtonLoading={pending}
            onClose={(gesture) => {
                if (gesture === "confirm") {
                    onConfirm();
                } else {
                    onCancel();
                }
            }}
        >
            {children}
        </ConfirmationDialog>
    );
}
