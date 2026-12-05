"use client";

import { Checkbox } from "@primer/react";
import React from "react";

export function DialogOptionRow(
    {
        title,
        description,
        checked,
        disabled = false,
        onChange,
    }: {
        title: string;
        description: string;
        checked: boolean;
        disabled?: boolean;
        onChange: (checked: boolean) => void;
    },
) {
    return (
        <label
            className="gh-dialog-option-row"
            data-disabled={disabled
                ? "true"
                : undefined}
        >
            <span className="gh-dialog-option-copy">
                <span className="gh-dialog-option-title">{title}</span>
                <span className="gh-dialog-option-description">{description}</span>
            </span>
            <Checkbox
                checked={checked}
                disabled={disabled}
                onChange={(event) => onChange(event.target.checked)}
            />
        </label>
    );
}
