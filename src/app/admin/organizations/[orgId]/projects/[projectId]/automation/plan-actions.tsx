import { ConfirmDialog } from "@/components/admin/confirm-dialog";
import type { settingsFor } from "@/modules/automation/service";
import { Button, Label } from "@primer/react";
import { useTranslations } from "next-intl";
import { useState } from "react";

type Dashboard = Awaited<ReturnType<typeof settingsFor>>;
type Plan = Dashboard["items"][number];

export function usePlanLabel(plan: Plan) {
    const t = useTranslations("Automation");
    if (plan.publishedAt && plan.state !== "published") {
        if (plan.operation === "pause") {
            return t(plan.state === "failed"
                ? "pauseFailed"
                : "pausing");
        }
        return t(plan.state === "failed"
            ? "renewFailed"
            : "renewing");
    }
    return t(plan.state);
}

export function PlanStatus({ plan }: { plan: Plan }) {
    const label = usePlanLabel(plan);
    const variant =
        plan.state === "published"
            ? "success"
            : plan.state === "failed"
                ? "danger"
                : plan.state === "cancelled"
                    ? "secondary"
                    : "attention";
    return <Label variant={variant}>{label}</Label>;
}

export function PlanActions({
                                plan,
                                channel,
                                pending,
                                onControl,
                            }: {
    plan: Plan;
    channel: { name: string; enabled: boolean; busy: boolean } | undefined;
    pending: boolean;
    onControl: (item: Plan, action: "retry" | "cancel") => Promise<void>;
}) {
    const t = useTranslations("Automation");
    const canRetry = plan.state === "failed" && channel?.enabled && !channel.busy && plan.retryable;
    const canCancel =
        !plan.activating &&
        !plan.publishedAt &&
        plan.signatureCount < 2 &&
        !["published", "cancelled"].includes(plan.state);
    const name = channel?.name || plan.channelId;
    const version =
        plan.versionCommit == null && plan.versionCode != null
            ? `${plan.version} (#${plan.versionCode})`
            : plan.version;

    const releaseNumber = plan.state === "failed" && !plan.signatureCount;
    return (
        <>
            {canRetry && <Button disabled={pending} onClick={() => void onControl(plan, "retry")}>
                {t(plan.prepared
                    ? "retry"
                    : "retryCommit")}
            </Button>}
            {canCancel && <CancelPlan
                pending={pending}
                label={t(releaseNumber
                    ? "cancelFailed"
                    : "cancel")}
                onCancel={() => void onControl(plan, "cancel")}
                message={t(releaseNumber
                    ? "confirmReleaseNumber"
                    : "confirmCancel", { channel: name, version })}
            />}
        </>
    );
}

function CancelPlan({
                        label,
                        pending,
                        message,
                        onCancel,
                    }: {
    pending: boolean;
    label: string;
    message: string;
    onCancel: () => void;
}) {
    const t = useTranslations("Automation");
    const [confirming, setConfirming] = useState(false);
    return (
        <>
            <Button variant="danger" disabled={pending} onClick={() => setConfirming(true)}>
                {label}
            </Button>
            {confirming && (
                <ConfirmDialog
                    title={label}
                    cancelLabel={t("keepPublishing")}
                    confirmLabel={t("stopPublishing")}
                    width="medium"
                    pending={pending}
                    onCancel={() => setConfirming(false)}
                    onConfirm={() => {
                        setConfirming(false);
                        onCancel();
                    }}
                >
                    <span style={{ overflowWrap: "anywhere" }}>{message}</span>
                </ConfirmDialog>
            )}
        </>
    );
}
