"use client";

import { Banner } from "@primer/react";
import { createContext, useCallback, useContext, useMemo, useState } from "react";

type FlashVariant = "default" | "success" | "warning" | "danger";

type FlashState = {
    message: string;
    variant: FlashVariant;
};

type FlashContextValue = {
    showFlash: (message: string, variant?: FlashVariant) => void;
};

const FlashContext = createContext<FlashContextValue | null>(null);

const bannerVariant: Record<FlashVariant, "info" | "success" | "warning" | "critical"> = {
    default: "info",
    success: "success",
    warning: "warning",
    danger: "critical",
};

export function FlashProvider({ children }: { children: React.ReactNode }) {
    const [flash, setFlash] = useState<FlashState | null>(null);

    const showFlash = useCallback((message: string, variant: FlashVariant = "default") => {
        setFlash({ message, variant });
    }, []);

    const value = useMemo(() => (
        { showFlash }
    ), [showFlash]);

    return (
        <FlashContext.Provider value={value}>
            {flash
                ? (
                    <div
                        className="admin-flash"
                        role={flash.variant === "danger"
                            ? "alert"
                            : "status"}
                        aria-live={flash.variant === "danger"
                            ? "assertive"
                            : "polite"}
                    >
                        <Banner
                            variant={bannerVariant[flash.variant]}
                            title={flash.message}
                            onDismiss={() => setFlash(null)}
                        />
                    </div>
                )
                : null}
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
