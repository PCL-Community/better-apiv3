"use client";

import { EmptyState } from "@/components/admin/empty-state";
import { FileDropzone } from "@/components/admin/file-dropzone";
import { useFlash } from "@/components/admin/flash";
import { apiFetch } from "@/lib/api";
import { formatDateTime } from "@/lib/format";
import type { ChannelDto } from "@/modules/projects/schemas";
import type { DeploymentDto } from "@/modules/publishing/schemas";
import { GitBranchIcon, HistoryIcon } from "@primer/octicons-react";
import {
    Banner,
    Button,
    CounterLabel,
    Dialog,
    FormControl,
    Label,
    SegmentedControl,
    Select,
    Text,
    TextInput,
} from "@primer/react";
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
            <section className="gh-box">
                <div className="gh-box-header">
                    <span className="gh-box-title">
                        <GitBranchIcon size={16}/>
                        <span>当前部署</span>
                        {current
                            ? <Label variant="success">序号 {current.sequence}</Label>
                            : <Label variant="secondary">未部署</Label>}
                    </span>
                    {current && canManage
                        ? (
                            <div style={{ display: "inline-flex", flexWrap: "wrap", gap: 8 }}>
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
                                            <Button
                                                size="small"
                                                onClick={() => void openPauseSigning()}
                                            >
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
                            </div>
                        )
                        : null}
                </div>
                <div className="gh-box-body">
                    {current
                        ? (
                            <div className="gh-meta-strip">
                                <span>
                                    版本{" "}
                                    {current.releaseId
                                        ? <code className="gh-code">{current.releaseId}</code>
                                        : "暂停"}
                                </span>
                                <span>部署于 {formatDateTime(current.createdAt)}</span>
                            </div>
                        )
                        : (
                            <Text size="small" style={{ color: "var(--fgColor-muted)" }}>
                                频道还没有部署。
                            </Text>
                        )}
                </div>
            </section>

            {deployments.length === 0
                ? (
                    <EmptyState
                        title="还没有部署"
                        description="从版本详情准备清单、提交签名后再部署。"
                    />
                )
                : (
                    <section className="gh-box">
                        <div className="gh-box-header">
                            <span className="gh-box-title">
                                <HistoryIcon size={16}/>
                                <span>部署历史</span>
                                <CounterLabel>{deployments.length}</CounterLabel>
                            </span>
                        </div>
                        <div className="gh-box-list">
                            {deployments.map((deployment) => (
                                <div key={deployment.id} className="gh-box-row">
                                    <span style={{
                                        display: "inline-flex",
                                        alignItems: "center",
                                        flexWrap: "wrap",
                                        gap: 8,
                                    }}>
                                        <Label
                                            variant="secondary">序号 {deployment.sequence}</Label>
                                        <Text size="small">
                                            {deployment.kind === "pause"
                                                ? "暂停清单"
                                                : (
                                                    <span>
                                                        版本{" "}
                                                        <code className="gh-code">
                                                            {deployment.releaseId}
                                                        </code>
                                                    </span>
                                                )}
                                        </Text>
                                        {deployment.id === channel.currentDeploymentId
                                            ? <Label variant="success">当前</Label>
                                            : null}
                                    </span>
                                    <Text size="small" style={{ color: "var(--fgColor-muted)" }}>
                                        {formatDateTime(deployment.createdAt)}
                                    </Text>
                                </div>
                            ))}
                        </div>
                    </section>
                )}

            {withdrawing
                ? (
                    <Dialog
                        title="撤回部署"
                        subtitle="将当前频道切换至替代部署或已签名的暂停状态，操作将记录到审计日志。"
                        width="large"
                        onClose={() => {
                            if (!pending) {
                                setWithdrawing(null);
                                setError(null);
                            }
                        }}
                        footerButtons={[
                            {
                                content: "取消",
                                onClick: () => {
                                    setWithdrawing(null);
                                    setError(null);
                                },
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
                        <div className="gh-dialog-stack">
                            {error
                                ? <Banner variant="critical" title={error}/>
                                : null}
                            <div className="gh-dialog-summary">
                                <div className="gh-dialog-kv">
                                    <span className="gh-dialog-kv-label">目标频道</span>
                                    <span className="gh-dialog-kv-value">
                                        {channel.name} (<code
                                        className="gh-code">{channel.slug}</code>)
                                    </span>
                                </div>
                                <div className="gh-dialog-kv">
                                    <span className="gh-dialog-kv-label">待撤回部署</span>
                                    <span className="gh-dialog-kv-value">
                                        序号 #{withdrawing.sequence}
                                    </span>
                                </div>
                            </div>
                            <FormControl disabled={pending}>
                                <FormControl.Label>处理方式</FormControl.Label>
                                <SegmentedControl
                                    aria-label="处理方式"
                                    fullWidth
                                    onChange={(index) => {
                                        if (pending) {
                                            return;
                                        }
                                        if (index === 0) {
                                            setMode("replace");
                                        } else if (pausePreparation?.state === "ready") {
                                            setMode("pause");
                                        }
                                    }}
                                >
                                    <SegmentedControl.Button selected={mode === "replace"}>
                                        替换为其他部署
                                    </SegmentedControl.Button>
                                    <SegmentedControl.Button
                                        selected={mode === "pause"}
                                        disabled={pausePreparation?.state !== "ready"}
                                    >
                                        暂停频道（已签名）
                                    </SegmentedControl.Button>
                                </SegmentedControl>
                                <FormControl.Caption>
                                    {pausePreparation?.state === "ready"
                                        ? "已检测到就绪的暂停清单，可随时切换为暂停状态。"
                                        : "如需暂停频道，请先在页面上方准备并签署暂停清单。"}
                                </FormControl.Caption>
                            </FormControl>
                            {mode === "replace"
                                ? (
                                    <FormControl disabled={pending}>
                                        <FormControl.Label>替代部署</FormControl.Label>
                                        <Select
                                            block
                                            value={replacementId}
                                            onChange={(event) => setReplacementId(event.target.value)}
                                        >
                                            <Select.Option value="">请选择替代部署…</Select.Option>
                                            {deployments
                                                .filter((deployment) => deployment.id
                                                                        !== withdrawing.id)
                                                .map((deployment) => (
                                                    <Select.Option
                                                        key={deployment.id}
                                                        value={deployment.id}
                                                    >
                                                        序号 #{deployment.sequence} ·{" "}
                                                        {deployment.kind === "pause"
                                                            ? "暂停状态"
                                                            : deployment.releaseId}
                                                    </Select.Option>
                                                ))}
                                        </Select>
                                    </FormControl>
                                )
                                : (
                                    <Banner
                                        variant="warning"
                                        title="暂停清单已就绪"
                                        description="撤回后客户端更新接口将返回已签名的暂停清单，不再下发更新包。"
                                    />
                                )}
                            <FormControl disabled={pending}>
                                <FormControl.Label>撤回原因</FormControl.Label>
                                <TextInput
                                    block
                                    value={reason}
                                    onChange={(event) => setReason(event.target.value)}
                                    placeholder="例如：回滚到上一个稳定版本"
                                />
                                <FormControl.Caption>
                                    将写入操作历史与审计日志，便于后续排查。
                                </FormControl.Caption>
                            </FormControl>
                        </div>
                    </Dialog>
                )
                : null}

            {pauseSigningOpen
                ? (
                    <Dialog
                        title="提交暂停清单签名"
                        subtitle="为待生效的频道暂停清单上传离线签名，验签通过后即可用于撤回暂停。"
                        width="large"
                        onClose={() => {
                            if (!signPending) {
                                setPauseSigningOpen(false);
                                setSignError(null);
                            }
                        }}
                        footerButtons={[
                            {
                                content: "取消",
                                onClick: () => {
                                    setPauseSigningOpen(false);
                                    setSignError(null);
                                },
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
                        <div className="gh-dialog-stack">
                            {signError
                                ? <Banner variant="critical" title={signError}/>
                                : null}
                            {pausePublications.length === 0
                                ? (
                                    <Text size="small" style={{ color: "var(--fgColor-muted)" }}>
                                        当前没有等待签名的暂停清单。
                                    </Text>
                                )
                                : null}
                            {pausePublications.map((publication) => (
                                <section key={publication.id} className="gh-box">
                                    <div className="gh-box-header">
                                        <span className="gh-box-title">暂停清单</span>
                                        <code className="gh-code">
                                            {publication.sha256.slice(0, 16)}…
                                        </code>
                                    </div>
                                    <div className="gh-box-body"
                                         style={{ display: "grid", gap: 12 }}>
                                        {(
                                            publication.signaturePolicy.required ?? []
                                        ).map((requirement) => {
                                            const fileKey = `${publication.id}:${requirement.scheme}:${requirement.keyId}`;
                                            return (
                                                <FormControl key={fileKey} disabled={signPending}>
                                                    <FormControl.Label>
                                                        <span style={{
                                                            display: "inline-flex",
                                                            alignItems: "center",
                                                            gap: 6,
                                                        }}>
                                                            <Label
                                                                variant="accent">{requirement.scheme}</Label>
                                                            <code className="gh-code">
                                                                {requirement.keyId.slice(0, 16)}…
                                                            </code>
                                                        </span>
                                                    </FormControl.Label>
                                                    <FileDropzone
                                                        file={pauseFiles[fileKey] ?? null}
                                                        accept=".mldsa,.rsa,.sig,application/octet-stream"
                                                        disabled={signPending}
                                                        placeholder={`选择 ${requirement.scheme} 签名文件`}
                                                        hint="支持 .mldsa / .rsa / .sig 二进制签名文件"
                                                        onChange={(file) => {
                                                            setPauseFiles((current) => (
                                                                {
                                                                    ...current,
                                                                    [fileKey]: file,
                                                                }
                                                            ));
                                                        }}
                                                    />
                                                </FormControl>
                                            );
                                        })}
                                    </div>
                                </section>
                            ))}
                        </div>
                    </Dialog>
                )
                : null}
        </div>
    );
}
