import { ToggleSwitch } from "@primer/react";
import { useTranslations } from "use-intl";

export function LabeledToggle({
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
}) {
    const t = useTranslations("Common");
    return (
        <>
            <span
                id={id}
                style={{ display: "none" }}
            >
                {label}
            </span>
            <ToggleSwitch
                className="gh-toggle"
                aria-labelledby={id}
                checked={checked}
                disabled={disabled || pending}
                aria-busy={pending || undefined}
                buttonLabelOn={t("toggleOn")}
                buttonLabelOff={t("toggleOff")}
                onChange={onChange}
            />
        </>
    );
}
