import type { PublicLobbyStatusDto } from "@/client/types";
import { Label } from "@primer/react";
import { useTranslations } from "use-intl";
import { useRefresh } from "@/client/navigation";
import { useEffect } from "react";

export function useLobbyRefresh() {
    const refreshData = useRefresh();
    useEffect(() => {
        const refresh = () => {
            if (!document.hidden) {
                void refreshData("lobby");
            }
        };
        const id = setInterval(refresh, 15_000);
        document.addEventListener("visibilitychange", refresh);
        return () => {
            clearInterval(id);
            document.removeEventListener("visibilitychange", refresh);
        };
    }, [refreshData]);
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
