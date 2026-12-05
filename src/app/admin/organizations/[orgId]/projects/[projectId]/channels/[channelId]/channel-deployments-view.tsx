"use client";

import { EmptyState } from "@/components/admin/empty-state";
import { useFlash } from "@/components/admin/flash";
import { apiFetch } from "@/lib/api";
import { formatDateTime } from "@/lib/format";
import type { ChannelDto } from "@/modules/projects/schemas";
import type { DeploymentDto } from "@/modules/publishing/schemas";
import { Button, Dialog, FormControl, Label, Select, Text, TextInput } from "@primer/react";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";

type PausePublication = {
    id: string;
    sha256: string;
    state: string;
    signaturePolicy: {
        required?: Array<{ scheme: "ml-dsa-87" | "rsa-4096"; keyId: string }>;
    };
};

export function ChannelDeploymentsView(
    {
        organizationId,
        projectId,
        channel,
        deployments,
        canManage,
    }: {
        organizationId: string;
        projectId: string;
        channel: ChannelDto;
        deployments: DeploymentDto[];
        canManage: boolean;
    },
) {
    const router = useRouter();
    const { showFlash } = useFlash();
    const [withdrawing, setWithdrawing] = useState<DeploymentDto | null>(null);
    const [replacementId, setReplacementId] = useState("");
    const [reason, setReason] = useState("");
    const [mode, setMode] = useState<"replace" | "pause">("replace");
    const [pausePreparation, setPausePreparation] = useState<{
        id: string;
        state: string;
        readyCount: number;
        targetCount: number;
        errorMessage: string | null;
    } | null>(null);
    const [pausePending, setPausePending] = useState(false);
    const [pauseSigningOpen, setPauseSigningOpen] = useState(false);
    const [pausePublications, setPausePublications] = useState<PausePublication[]>([]);
    const [pauseFiles, setPauseFiles] = useState<Record<string, File | null>>({});
    const [signPending, setSignPending] = useState(false);
    const [signError, setSignError] = useState<string | null>(null);
    const [pending, setPending] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const current = deployments.find((deployment) => deployment.id === channel.currentDeploymentId);
    const base = `/api/v3/organizations/${organizationId}/projects/${projectId}`;

    useEffect(() => {
        if (!pausePreparation || [
            "ready",
            "deployed",
            "failed",
            "stale",
            "awaiting_signature",
        ].includes(pausePreparation.state)) {
            return;
        }
        const timer = window.setInterval(() => {
            void apiFetch<{
                id: string;
                state: string;
                readyCount: number;
                targetCount: number;
                errorMessage: string | null;
            }>(`${base}/preparations/${pausePreparation.id}`)
                .then(setPausePreparation)
                .catch(() => undefined);
        }, 2000);
        return () => window.clearInterval(timer);
    }, [base, pausePreparation]);

    async function preparePause() {
        if (pausePending) {
            return;
        }
        setPausePending(true);
        setError(null);
        try {
            setPausePreparation(
                await apiFetch(`${base}/channels/${channel.id}/pause-preparations`, {
                    method: "POST",
                }),
            );
            showFlash("暂停清单准备已创建", "success");
        } catch (pauseError) {
            setError(pauseError instanceof Error
                ? pauseError.message
                : "创建暂停准备失败");
        } finally {
            setPausePending(false);
        }
    }

    async function openPauseSigning() {
        if (!pausePreparation) {
            return;
        }
        setSignError(null);
        try {
            const result = await apiFetch<{ items: PausePublication[] }>(
                `${base}/preparations/${pausePreparation.id}/publications`,
            );
            setPausePublications(result.items.filter((publication) => publication.state
                                                                      === "awaiting_signature"));
            setPauseFiles({});
            setPauseSigningOpen(true);
        } catch (loadError) {
            setError(loadError instanceof Error
                ? loadError.message
                : "加载暂停清单失败");
        }
    }

    async function submitPauseSignatures() {
        if (signPending) {
            return;
        }
        setSignPending(true);
        setSignError(null);
        try {
            for (const publication of pausePublications) {
                const signatures = [];
                for (const requirement of publication.signaturePolicy.required ?? []) {
                    const file = pauseFiles[`${publication.id}:${requirement.scheme}:${requirement.keyId}`];
                    if (!file) {
                        throw new Error(`缺少 ${requirement.scheme} 签名文件`);
                    }
                    const bytes = new Uint8Array(await file.arrayBuffer());
                    let binary = "";
                    for (const byte of bytes) {
                        binary += String.fromCharCode(byte);
                    }
                    signatures.push({
                        scheme: requirement.scheme,
                        keyId: requirement.keyId,
                        signature: btoa(binary),
                    });
                }
                await apiFetch(`${base}/publications/${publication.id}/signatures`, {
                    method: "POST",
                    body: JSON.stringify({ signatures }),
                });
            }
            const refreshed = await apiFetch<{
                id: string;
                state: string;
                readyCount: number;
                targetCount: number;
                errorMessage: string | null;
            }>(`${base}/preparations/${pausePreparation!.id}`);
            setPausePreparation(refreshed);
            setPauseSigningOpen(false);
            showFlash("暂停清单签名已验证", "success");
        } catch (submitError) {
            setSignError(submitError instanceof Error
                ? submitError.message
                : "提交签名失败");
        } finally {
            setSignPending(false);
        }
    }

    async function withdraw() {
        if (!withdrawing || pending) {
            return;
        }
        if (mode === "replace" && !replacementId) {
            return;
        }
        if (mode === "pause" && pausePreparation?.state !== "ready") {
            return;
        }
        setPending(true);
        setError(null);
        try {
            await apiFetch(
                `${base}/deployments/${withdrawing.id}/withdrawals`,
                {
                    method: "POST",
                    body: JSON.stringify(
                        mode === "pause"
                            ? { pausePreparationId: pausePreparation!.id, reason }
                            : { replacementDeploymentId: replacementId, reason },
                    ),
                },
            );
            showFlash("部署已撤回", "success");
            setWithdrawing(null);
            setReplacementId("");
            setReason("");
            router.refresh();
        } catch (withdrawError) {
            setError(withdrawError instanceof Error
                ? withdrawError.message
                : "撤回失败");
        } finally {
            setPending(false);
        }
    }

    return (
        <div style={{ display: "grid", gap: 16 }}>
            <div
                style={{
                    border: "1px solid var(--borderColor-default)",
                    borderRadius: "var(--borderRadius-medium)",
                    display: "grid",
                    gap: 8,
                    padding: 16,
                }}
            >
                <Text weight="semibold">当前部署</Text>
                {current
                    ? (
                        <div style={{
                            alignItems: "center",
                            display: "flex",
                            flexWrap: "wrap",
                            gap: 8,
                        }}>
                            <Label variant="success">序号 {current.sequence}</Label>
                            <Text size="small">版本 {current.releaseId ?? "暂停"}</Text>
                            <Text size="small" style={{ color: "var(--fgColor-muted)" }}>
                                {formatDateTime(current.createdAt)}
                            </Text>
                            {canManage
                                ? (
                                    <>
                                        {deployments.length > 1
                                            ? (
                                                <Button
                                                    size="small"
                                                    variant="danger"
                                                    onClick={() => {
                                                        setError(null);
                                                        setMode("replace");
                                                        setWithdrawing(current);
                                                    }}
                                                >
                                                    撤回并替换
                                                </Button>
                                            )
                                            : null}
                                        {pausePreparation?.state === "ready"
                                            ? (
                                                <Button
                                                    size="small"
                                                    variant="danger"
                                                    onClick={() => {
                                                        setError(null);
                                                        setMode("pause");
                                                        setWithdrawing(current);
                                                    }}
                                                >
                                                    暂停频道
                                                </Button>
                                            )
                                            : pausePreparation?.state === "awaiting_signature"
                                                ? (
                                                    <Button size="small"
                                                            onClick={() => void openPauseSigning()}>
                                                        提交暂停签名
                                                    </Button>
                                                )
                                                : (
                                                    <Button
                                                        size="small"
                                                        onClick={() => void preparePause()}
                                                        loading={pausePending}
                                                        disabled={pausePending
                                                                  || pausePreparation?.state
                                                                  === "processing"}
                                                    >
                                                        {pausePreparation?.state === "processing"
                                                            ? `准备暂停清单 ${pausePreparation.readyCount}/${pausePreparation.targetCount}`
                                                            : "准备暂停清单"}
                                                    </Button>
                                                )}
                                    </>
                                )
                                : null}
                        </div>
                    )
                    : (
                        <Text size="small"
                              style={{ color: "var(--fgColor-muted)" }}>频道还没有部署。</Text>
                    )}
            </div>

            {deployments.length === 0
                ? (
                    <EmptyState title="还没有部署"
                                description="从版本详情准备清单、提交签名后再部署。"/>
                )
                : (
                    <div style={{ display: "grid", gap: 8 }}>
                        {deployments.map((deployment) => (
                            <div
                                key={deployment.id}
                                style={{
                                    alignItems: "center",
                                    border: "1px solid var(--borderColor-default)",
                                    borderRadius: "var(--borderRadius-medium)",
                                    display: "flex",
                                    flexWrap: "wrap",
                                    gap: 8,
                                    justifyContent: "space-between",
                                    padding: 12,
                                }}
                            >
                            <span style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>
                                <Label variant="secondary">序号 {deployment.sequence}</Label>
                                <Text size="small">
                                    {deployment.kind === "pause"
                                        ? "暂停清单"
                                        : `版本 ${deployment.releaseId}`}
                                </Text>
                                {deployment.id === channel.currentDeploymentId
                                    ? (
                                        <Label variant="success">当前</Label>
                                    )
                                    : null}
                            </span>
                                <Text size="small" style={{ color: "var(--fgColor-muted)" }}>
                                    {formatDateTime(deployment.createdAt)}
                                </Text>
                            </div>
                        ))}
                    </div>
                )}

            {withdrawing
                ? (
                    <Dialog
                        title="撤回部署"
                        width="large"
                        onClose={() => setWithdrawing(null)}
                        footerButtons={[
                            {
                                content: "取消",
                                onClick: () => setWithdrawing(null),
                                disabled: pending,
                            },
                            {
                                content: mode === "pause"
                                    ? "暂停频道"
                                    : "撤回并替换",
                                buttonType: "danger",
                                onClick: () => void withdraw(),
                                disabled:
                                    pending ||
                                    (
                                        mode === "replace" && !replacementId
                                    ) ||
                                    (
                                        mode === "pause" && pausePreparation?.state !== "ready"
                                    ),
                                loading: pending,
                            },
                        ]}
                    >
                        <div style={{ display: "grid", gap: 16 }}>
                            {error
                                ? <Text size="small"
                                        style={{ color: "var(--fgColor-danger)" }}>{error}</Text>
                                : null}
                            <FormControl>
                                <FormControl.Label>处理方式</FormControl.Label>
                                <Select
                                    value={mode}
                                    onChange={(event) => setMode(event.target.value as "replace" | "pause")}
                                >
                                    <option value="replace">替换为其他部署</option>
                                    <option value="pause"
                                            disabled={pausePreparation?.state !== "ready"}>
                                        暂停频道（已签名清单）
                                    </option>
                                </Select>
                            </FormControl>
                            {mode === "replace"
                                ? (
                                    <FormControl>
                                        <FormControl.Label>替代部署</FormControl.Label>
                                        <Select
                                            value={replacementId}
                                            onChange={(event) => setReplacementId(event.target.value)}
                                        >
                                            <option value="">请选择</option>
                                            {deployments
                                                .filter((deployment) => deployment.id
                                                                        !== withdrawing.id)
                                                .map((deployment) => (
                                                    <option key={deployment.id}
                                                            value={deployment.id}>
                                                        序号 {deployment.sequence} · {deployment.kind
                                                                                      === "pause"
                                                        ? "暂停"
                                                        : deployment.releaseId}
                                                    </option>
                                                ))}
                                        </Select>
                                    </FormControl>
                                )
                                : (
                                    <Text size="small" style={{ color: "var(--fgColor-muted)" }}>
                                        暂停清单已完成签名，撤回后频道会返回签名过的暂停状态。
                                    </Text>
                                )}
                            <FormControl>
                                <FormControl.Label>原因</FormControl.Label>
                                <TextInput
                                    block
                                    value={reason}
                                    onChange={(event) => setReason(event.target.value)}
                                    placeholder="例如：回滚到上一个稳定版本"
                                />
                            </FormControl>
                        </div>
                    </Dialog>
                )
                : null}

            {pauseSigningOpen
                ? (
                    <Dialog
                        title="提交暂停清单签名"
                        width="large"
                        onClose={() => setPauseSigningOpen(false)}
                        footerButtons={[
                            {
                                content: "取消",
                                onClick: () => setPauseSigningOpen(false),
                                disabled: signPending,
                            },
                            {
                                content: "验证并保存",
                                buttonType: "primary",
                                onClick: () => void submitPauseSignatures(),
                                disabled: signPending || pausePublications.length === 0,
                                loading: signPending,
                            },
                        ]}
                    >
                        <div style={{ display: "grid", gap: 16 }}>
                            {signError
                                ? (
                                    <Text size="small"
                                          style={{ color: "var(--fgColor-danger)" }}>{signError}</Text>
                                )
                                : null}
                            {pausePublications.length === 0
                                ? (
                                    <Text size="small" style={{ color: "var(--fgColor-muted)" }}>
                                        没有等待签名的暂停清单。
                                    </Text>
                                )
                                : null}
                            {pausePublications.map((publication) => (
                                <div
                                    key={publication.id}
                                    style={{
                                        border: "1px solid var(--borderColor-default)",
                                        borderRadius: "var(--borderRadius-medium)",
                                        display: "grid",
                                        gap: 8,
                                        padding: 12,
                                    }}
                                >
                                    <Text size="small">清单 {publication.sha256.slice(
                                        0,
                                        16,
                                    )}…</Text>
                                    {(
                                        publication.signaturePolicy.required ?? []
                                    ).map((requirement) => (
                                        <FormControl
                                            key={`${publication.id}:${requirement.scheme}:${requirement.keyId}`}>
                                            <FormControl.Label>
                                                {requirement.scheme} · {requirement.keyId.slice(
                                                0,
                                                16,
                                            )}…
                                            </FormControl.Label>
                                            <input
                                                type="file"
                                                accept=".mldsa,.rsa,application/octet-stream"
                                                onChange={(event) => {
                                                    setPauseFiles((current) => (
                                                        {
                                                            ...current,
                                                            [`${publication.id}:${requirement.scheme}:${requirement.keyId}`]:
                                                                event.target.files?.[0] ?? null,
                                                        }
                                                    ));
                                                }}
                                            />
                                        </FormControl>
                                    ))}
                                </div>
                            ))}
                        </div>
                    </Dialog>
                )
                : null}
        </div>
    );
}
