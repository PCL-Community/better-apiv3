import {
    Banner,
    Button,
    Dialog,
    FormControl,
    Label,
    Link,
    Textarea,
    TextInput,
} from "@primer/react";
import { useMutation } from "@tanstack/react-query";
import { useState, type ReactNode } from "react";
import { useLocale, useTranslations } from "use-intl";

import { post } from "@/api/client";
import type { Payload, ResultOf } from "@/api/contract";
import { CopyButton } from "@/components/copy-button";
import { FormDialog } from "@/components/form-dialog";
import type { TargetDto } from "@/features/projects/queries";
import { localizeApiError } from "@/i18n/errors";
import { formatDateTime } from "@/lib/format";
import { githubUrl } from "@/lib/github-url";

import type { settingsFor } from "./settings";

type Dashboard = Awaited<ReturnType<typeof settingsFor>>;
export type Channel = Dashboard["channels"][number];
type ActionProps = { onClose: () => void; pending: boolean; error: string };

function SummaryRow({ label, children }: { label: string; children: ReactNode }) {
    return (
        <div className="gh-dialog-kv">
            <span className="gh-dialog-kv-label">{label}</span>
            <span className="gh-dialog-kv-value">{children}</span>
        </div>
    );
}

export function ChannelSummary({ channel, targets }: { channel: Channel; targets: TargetDto[] }) {
    const tApiErrors = useTranslations("ApiErrors");
    const t = useTranslations("Automation");
    const locale = useLocale();
    const config = channel.settings;
    if (!config) {
        return null;
    }
    const { repository, ref, workflow, targetIds, schedule } = config;
    const selected = targets.filter((target) => targetIds.includes(target.id));
    return (
        <div className="gh-dialog-stack">
            {channel.lastError && (
                <Banner
                    variant="critical"
                    title={
                        channel.lastError === "HEAD_EXPIRED"
                            ? t("headExpired")
                            : channel.lastError === "BASELINE_ROTATING"
                              ? tApiErrors("BASELINE_ROTATING")
                              : channel.lastError
                    }
                />
            )}
            <div className="gh-dialog-summary">
                <SummaryRow label={t("source")}>
                    <Link
                        href={githubUrl(`${repository}/tree/${ref}`)}
                        target="_blank"
                        rel="noopener noreferrer"
                    >
                        {repository} ({ref})
                    </Link>
                    <br />
                    {workflow}
                </SummaryRow>
                <SummaryRow label={t("targets")}>
                    {selected
                        .map((target) =>
                            [target.platform, target.arch, target.packageFormat].join(" "),
                        )
                        .join(", ")}
                </SummaryRow>
                <SummaryRow label={t("destination")}>
                    {config.github ? t("public") : t("internal")}
                </SummaryRow>
                <SummaryRow label={t("policySettings")}>
                    {t("policy", { epoch: config.epoch, version: config.policyVersion })}
                </SummaryRow>
                {schedule && (
                    <SummaryRow label={t("scheduledCheck")}>
                        <code>{schedule.cron}</code> ({schedule.timezone})
                        {channel.nextCheck && (
                            <>
                                <br />
                                {t("next", { time: formatDateTime(channel.nextCheck, locale) })}
                            </>
                        )}
                    </SummaryRow>
                )}
                {schedule && channel.lastCommit && (
                    <SummaryRow label={t("lastCommit")}>
                        <code>{channel.lastCommit.slice(0, 12)}</code>
                    </SummaryRow>
                )}
            </div>
            {schedule && (
                <span className="gh-meta-strip">
                    {t("scheduledVersion", { file: schedule.versionFile })}
                </span>
            )}
        </div>
    );
}

export function DeviceDialog({
    device,
    channels,
    onCreate,
    onClose,
    pending,
    error,
}: ActionProps & {
    device: string;
    channels: Channel[];
    onCreate: () => void;
}) {
    const t = useTranslations("Automation");
    const authorized = channels.filter((c) => device && c.settings?.approvalKeys.includes(device));
    return (
        <Dialog
            title={t("devices")}
            width="large"
            onClose={onClose}
        >
            <div className="gh-dialog-stack">
                {error && (
                    <Banner
                        variant="critical"
                        title={error}
                    />
                )}
                <span>{t("deviceHint")}</span>
                {device ? (
                    <>
                        <FormControl>
                            <FormControl.Label>{t("devicePublicKey")}</FormControl.Label>
                            <Textarea
                                readOnly
                                block
                                resize="none"
                                rows={4}
                                value={device}
                                onFocus={(event) => event.target.select()}
                            />
                        </FormControl>
                        <div className="gh-meta-strip">
                            {authorized.length ? t("deviceChannels") : t("noDeviceChannels")}
                            {authorized.map((c) => (
                                <Label
                                    key={c.channelId}
                                    variant="success"
                                >
                                    {c.name}
                                </Label>
                            ))}
                        </div>
                        <div>
                            <CopyButton
                                value={device}
                                label={t("copy")}
                            />
                        </div>
                    </>
                ) : (
                    <div>
                        <Button
                            variant="primary"
                            loading={pending}
                            disabled={pending}
                            onClick={onCreate}
                        >
                            {t("createDevice")}
                        </Button>
                    </div>
                )}
            </div>
        </Dialog>
    );
}

export function ExportDialog({
    policies,
    project,
    onClose,
    projectId,
}: {
    projectId: string;
    policies: Dashboard["policies"];
    project: string;
    onClose: () => void;
}) {
    const t = useTranslations("Automation");
    const [expires, setExpires] = useState("");
    const [invalid, setInvalid] = useState(false);

    const errors = useTranslations("ApiErrors");
    const request = useMutation({
        mutationFn: (payload: Payload<"delegation">) =>
            post<ResultOf<"delegation">>(`/control/projects/${projectId}/delegation`, payload),
        onSuccess: (policy) => {
            const link = document.createElement("a");
            link.href = URL.createObjectURL(
                new Blob([JSON.stringify(policy)], { type: "application/json" }),
            );
            link.download = `${project}-policies.json`;
            link.click();
            setTimeout(() => URL.revokeObjectURL(link.href), 1000);
            onClose();
        },
    });
    const error = request.error ? localizeApiError(request.error, errors, t("failedAction")) : "";

    function download() {
        const expiresAt = new Date(`${expires}T23:59:59.000Z`);
        if (!(expiresAt.getTime() > Date.now())) {
            setInvalid(true);
            return;
        }
        request.mutate({ expiresAt: expiresAt.toISOString() });
    }

    return (
        <FormDialog
            title={t("exportTitle")}
            width="medium"
            confirmLabel={t("download")}
            onCancel={onClose}
            onConfirm={download}
            pending={request.isPending}
            confirmDisabled={!expires}
        >
            <div className="gh-dialog-stack">
                {error && (
                    <Banner
                        title={error}
                        variant="critical"
                    />
                )}
                <span>{t("exportHint", { count: policies.length })}</span>
                <FormControl required>
                    <FormControl.Label>{t("expires")}</FormControl.Label>
                    <TextInput
                        type="date"
                        block
                        value={expires}
                        min={new Date().toISOString().slice(0, 10)}
                        onChange={(event) => {
                            setInvalid(false);
                            setExpires(event.target.value);
                        }}
                    />
                    {invalid && (
                        <FormControl.Validation variant="error">
                            {t("expiryError")}
                        </FormControl.Validation>
                    )}
                </FormControl>
            </div>
        </FormDialog>
    );
}
