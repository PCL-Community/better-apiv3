"use client";

import { ToggleSwitch } from "@primer/react";

export function LabeledToggle(
    {
        id,
        label,
        checked,
        disabled,
        pending,
        onChange,
    }: {
        id: string;
        label: string;
        checked: boolean;
        disabled?: boolean;
        pending?: boolean;
        onChange: (checked: boolean) => void;
    },
) {
    return (
        <>
      <span id={id} style={{ display: "none" }}>
        {label}
      </span>
            <ToggleSwitch
                aria-labelledby={id}
                checked={checked}
                disabled={disabled || pending}
                aria-busy={pending || undefined}
                buttonLabelOn="开"
                buttonLabelOff="关"
                onChange={onChange}
            />
        </>
    );
}
