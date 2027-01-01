import { Button, Label } from "@primer/react";
import { useState } from "react";
import { useTranslations } from "use-intl";

import { ConfirmDialog } from "@/components/confirm-dialog";

import type { Plan } from "./model";

type Status = Pick<Plan, "state" | "operation" | "publishedAt">;

export function usePlanLabel(plan: Status) {
    const t = useTranslations("Automation");
    if (plan.publishedAt && plan.state !== "published") {
        if (plan.operation === "pause") {
            return t(plan.state === "failed" ? "pauseFailed" : "pausing");
        }
        return t(plan.state === "failed" ? "renewFailed" : "renewing");
    }
    return t(plan.state);
}

export function PlanStatus({ plan }: { plan: Status }) {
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
    const canRetry =
        plan.state === "failed"
        && channel?.enabled
        && (!channel.busy || plan.recovery)
        && plan.retryable;
    const canCancel = plan.cancellable;
    const name = channel?.name || plan.channelId;
    const version =
        plan.versionCommit == null && plan.versionCode != null
            ? `${plan.version} (#${plan.versionCode})`
            : plan.version;

    const releaseNumber = plan.state === "failed" && !plan.signatureCount;
    return (
        <>
            {canRetry && (
                <Button
                    disabled={pending}
                    onClick={() => void onControl(plan, "retry")}
                >
                    {t(plan.prepared ? "retry" : "retryCommit")}
                </Button>
            )}
            {canCancel && (
                <CancelPlan
                    pending={pending}
                    label={t(releaseNumber ? "cancelFailed" : "cancel")}
                    onCancel={() => void onControl(plan, "cancel")}
                    message={t(releaseNumber ? "confirmReleaseNumber" : "confirmCancel", {
                        channel: name,
                        version,
                    })}
                />
            )}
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
            <Button
                variant="danger"
                disabled={pending}
                onClick={() => setConfirming(true)}
            >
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
