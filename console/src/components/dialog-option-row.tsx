import { ToggleSwitch } from "@primer/react";
import React, { useId } from "react";
import { useTranslations } from "use-intl";

export function DialogOptionRow({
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
}) {
    const t = useTranslations("Common");
    const titleId = useId();
    return (
        <div
            className="gh-dialog-option-row"
            data-disabled={disabled ? "true" : undefined}
            onClick={(event) => {
                if (disabled || (event.target as HTMLElement).closest("button")) {
                    return;
                }
                onChange(!checked);
            }}
        >
            <span className="gh-dialog-option-copy">
                <span
                    id={titleId}
                    className="gh-dialog-option-title"
                >
                    {title}
                </span>
                <span className="gh-dialog-option-description">{description}</span>
            </span>
            <ToggleSwitch
                className="gh-toggle"
                aria-labelledby={titleId}
                checked={checked}
                disabled={disabled}
                buttonLabelOn={t("toggleOn")}
                buttonLabelOff={t("toggleOff")}
                onChange={onChange}
            />
        </div>
    );
}
