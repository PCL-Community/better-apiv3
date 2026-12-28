"use client";

import { useCallback, useSyncExternalStore } from "react";

export function useMobileLayout(maxWidth = 768) {
    const mobileLayout = `(max-width: ${maxWidth}px)`;
    const subscribeToLayout = useCallback(
        (onChange: () => void) => {
            const query = window.matchMedia(mobileLayout);
            query.addEventListener("change", onChange);
            return () => query.removeEventListener("change", onChange);
        },
        [mobileLayout],
    );
    return useSyncExternalStore(
        subscribeToLayout,
        () => window.matchMedia(mobileLayout).matches,
        () => false,
    );
}
