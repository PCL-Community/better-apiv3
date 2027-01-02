import { AlertIcon, CheckCircleIcon, InfoIcon, XCircleIcon, XIcon } from "@primer/octicons-react";
import { IconButton } from "@primer/react";
import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from "react";
import { useTranslations } from "use-intl";

type FlashVariant = "default" | "success" | "warning" | "danger";

type FlashState = {
    id: number;
    message: string;
    variant: FlashVariant;
};

type FlashContextValue = {
    showFlash: (message: string, variant?: FlashVariant) => void;
};

const FlashContext = createContext<FlashContextValue | null>(null);

const flashIcons = {
    default: InfoIcon,
    success: CheckCircleIcon,
    warning: AlertIcon,
    danger: XCircleIcon,
} as const;

export function FlashProvider({ children }: { children: React.ReactNode }) {
    const t = useTranslations("Common");
    const [flash, setFlash] = useState<FlashState | null>(null);
    const [closing, setClosing] = useState(false);

    const showFlash = useCallback((message: string, variant: FlashVariant = "default") => {
        setClosing(false);
        setFlash({ id: Date.now(), message, variant });
    }, []);

    const dismiss = useCallback(() => {
        setClosing(true);
    }, []);

    useEffect(() => {
        if (!flash || closing || flash.variant === "danger" || flash.variant === "warning") {
            return;
        }
        const timer = window.setTimeout(() => {
            setClosing(true);
        }, 6000);
        return () => window.clearTimeout(timer);
    }, [flash, closing]);

    useEffect(() => {
        if (!closing) {
            return;
        }
        const timer = window.setTimeout(() => {
            setFlash(null);
            setClosing(false);
        }, 180);
        return () => window.clearTimeout(timer);
    }, [closing]);

    const value = useMemo(() => ({ showFlash }), [showFlash]);
    const FlashIcon = flash ? flashIcons[flash.variant] : InfoIcon;

    return (
        <FlashContext.Provider value={value}>
            {flash ? (
                <div
                    key={flash.id}
                    className="admin-flash"
                    role={flash.variant === "danger" ? "alert" : "status"}
                    aria-live={flash.variant === "danger" ? "assertive" : "polite"}
                    data-variant={flash.variant}
                    data-closing={closing ? "true" : undefined}
                >
                    <span
                        className="admin-flash-icon"
                        aria-hidden="true"
                    >
                        <FlashIcon size={16} />
                    </span>
                    <span className="admin-flash-message">{flash.message}</span>
                    <IconButton
                        icon={XIcon}
                        variant="invisible"
                        size="small"
                        aria-label={t("dismissBanner")}
                        onClick={dismiss}
                    />
                </div>
            ) : null}
            {children}
        </FlashContext.Provider>
    );
}

export function useFlash() {
    const context = useContext(FlashContext);
    if (!context) {
        throw new Error("useFlash must be used inside FlashProvider");
    }
    return context;
}
