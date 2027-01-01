import { Label } from "@primer/react";
import { useTranslations } from "use-intl";

import type { PublicLobbyStatusDto } from "./queries";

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
