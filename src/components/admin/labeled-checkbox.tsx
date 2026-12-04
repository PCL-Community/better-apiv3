"use client";

import { Checkbox } from "@primer/react";
import React from "react";

export function LabeledCheckbox(
    {
        checked,
        disabled,
        onChange,
        children,
    }: {
        checked: boolean;
        disabled?: boolean;
        onChange: (checked: boolean) => void;
        children: React.ReactNode;
    },
) {
    return (
        <label
            style={{
                display: "inline-flex",
                alignItems: "center",
                gap: 6,
                cursor: disabled
                    ? "not-allowed"
                    : "pointer",
            }}
        >
            <Checkbox
                checked={checked}
                disabled={disabled}
                onChange={(event) => onChange(event.target.checked)}
            />
            <span>{children}</span>
        </label>
    );
}
