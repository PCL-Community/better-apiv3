"use client";

import type { PublicLobbyStatusDto } from "@/modules/lobby/schemas";
import { Label } from "@primer/react";
import { useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { useEffect } from "react";

export function useLobbyRefresh() {
    const router = useRouter();
    useEffect(() => {
        const refresh = () => {
            if (!document.hidden) {
                router.refresh();
            }
        };
        const id = setInterval(refresh, 15_000);
        document.addEventListener("visibilitychange", refresh);
        return () => {
            clearInterval(id);
            document.removeEventListener("visibilitychange", refresh);
        };
    }, [router]);
}

const labels = {
    operational: ["statusOperational", "success"],
    degraded: ["statusDegraded", "attention"],
    unavailable: ["statusUnavailable", "danger"],
    maintenance: ["statusMaintenance", "attention"],
    unknown: ["statusUnknown", "secondary"],
} as const;

export function HealthLabel({ status = "unknown" }: { status?: PublicLobbyStatusDto["status"] }) {
    const t = useTranslations("Lobby");
    const [key, variant] = labels[status];
    return <Label variant={variant}>{t(key)}</Label>;
}
