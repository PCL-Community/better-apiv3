"use client";

import { useFlash } from "@/components/admin/flash";
import { apiFetch } from "@/lib/api";
import type { ChannelDto, TargetDto } from "@/modules/projects/schemas";
import { CheckIcon, DownloadIcon, KeyIcon, RocketIcon } from "@primer/octicons-react";
import { Button, Dialog, FormControl, Label, Select, Text } from "@primer/react";
import { useCallback, useEffect, useState } from "react";

type Preparation = {
    id: string;
    releaseId: string | null;
    channelId: string;
    kind: "release" | "pause";
    state: "processing" | "awaiting_signature" | "ready" | "failed" | "stale" | "deployed";
    deploymentId: string;
    deploymentSequence: number;
    targetCount: number;
    readyCount: number;
    errorCode: string | null;
    errorMessage: string | null;
    createdAt: string;
};

type Publication = {
    id: string;
    channelId: string;
    targetId: string;
    releaseId: string | null;
    preparationId: string;
    deploymentId: string | null;
    kind: "release" | "pause" | "renewal";
    publicationSequence: number;
    objectKey: string;
    sha256: string;
    signaturePolicy: {
        required?: Array<{ scheme: "ml-dsa-87" | "rsa-4096"; keyId: string }>;
    };
    expiresAt: string;
    state: "draft" | "awaiting_signature" | "verified" | "rejected" | "superseded";
    source: "prepared" | "imported" | "pause" | "renewal";
    verifiedAt: string | null;
    publishedAt: string | null;
    createdAt: string;
};

const PREPARATION_LABELS: Record<Preparation["state"], string> = {
    processing: "准备中",
    awaiting_signature: "等待签名",
    ready: "可部署",
    failed: "失败",
    stale: "已过期",
    deployed: "已部署",
};

const RELEASE_STATE_LABELS: Record<string, string> = {
    draft: "草稿",
    processing: "处理中",
    ready: "已就绪",
    failed: "失败",
};

const PUBLICATION_LABELS: Record<Publication["state"], string> = {
    draft: "草稿",
    awaiting_signature: "等待签名",
    verified: "已验证",
    rejected: "已拒绝",
    superseded: "已被替代",
};

export function PublishingPanel({
                                    organizationId,
                                    projectId,
                                    releaseId,
                                    releaseState,
                                    channels,
                                    targets,
                                    missingTargets,
                                    canManage,
                                }: {
    organizationId: string;
    projectId: string;
    releaseId: string;
    releaseState: string;
    channels: ChannelDto[];
    targets: TargetDto[];
    missingTargets: TargetDto[];
    canManage: boolean;
}) {
    const { showFlash } = useFlash();
    const [preparations, setPreparations] = useState<Preparation[]>([]);
    const [publications, setPublications] = useState<Record<string, Publication[]>>({});
    const [channelId, setChannelId] = useState(channels[0]?.id ?? "");
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [signing, setSigning] = useState<Publication | null>(null);

    const base = `/api/v3/organizations/${organizationId}/projects/${projectId}`;
    const effectiveReleaseState = preparations.length > 0
        ? preparations[0]!.state === "ready" || preparations[0]!.state === "deployed"
            ? "ready"
            : preparations[0]!.state === "failed"
                ? "failed"
                : "processing"
        : releaseState;

    const load = useCallback(async () => {
        try {
            const result = await apiFetch<{ items: Preparation[] }>(
                `${base}/releases/${releaseId}/preparations`,
            );
            setPreparations(result.items);
            const next: Record<string, Publication[]> = {};
            for (const preparation of result.items) {
                const pubs = await apiFetch<{ items: Publication[] }>(
                    `${base}/preparations/${preparation.id}/publications`,
                );
                next[preparation.id] = pubs.items;
            }
            setPublications(next);
        } catch (loadError) {
            setError(loadError instanceof Error
                ? loadError.message
                : "加载发布状态失败");
        }
    }, [base, releaseId]);

    useEffect(() => {
        const timer = window.setTimeout(() => {
            void load();
        }, 0);
        return () => window.clearTimeout(timer);
    }, [load]);

    useEffect(() => {
        if (!preparations.some((preparation) => preparation.state === "processing")) {
            return;
        }
        const timer = window.setInterval(() => {
            void load();
        }, 2_000);
        return () => window.clearInterval(timer);
    }, [load, preparations]);

    async function prepare() {
        if (!channelId || busy) {
            return;
        }
        setBusy(true);
        setError(null);
        try {
            await apiFetch(`${base}/releases/${releaseId}/preparations`, {
                method: "POST",
                body: JSON.stringify({ channelId }),
            });
            showFlash("发布准备已创建", "success");
            await load();
        } catch (prepareError) {
            setError(prepareError instanceof Error
                ? prepareError.message
                : "创建发布准备失败");
        } finally {
            setBusy(false);
        }
    }

    async function renew(publication: Publication) {
        if (busy) {
            return;
        }
        setBusy(true);
        setError(null);
        try {
            await apiFetch(`${base}/publications/${publication.id}/renewals`, {
                method: "POST",
            });
            showFlash("续签清单已创建，请提交签名", "success");
            await load();
        } catch (renewError) {
            setError(renewError instanceof Error
                ? renewError.message
                : "创建续签失败");
        } finally {
            setBusy(false);
        }
    }

    async function deploy(preparation: Preparation) {
        if (busy) {
            return;
        }
        setBusy(true);
        setError(null);
        try {
            await apiFetch(`${base}/channels/${preparation.channelId}/deployments`, {
                method: "POST",
                body: JSON.stringify({ releaseId, preparationId: preparation.id }),
            });
            showFlash("部署已创建", "success");
            await load();
        } catch (deployError) {
            setError(deployError instanceof Error
                ? deployError.message
                : "部署失败");
        } finally {
            setBusy(false);
        }
    }

    function targetLabel(targetId: string) {
        const target = targets.find((item) => item.id === targetId);
        return target
            ? `${target.platform} / ${target.arch} / ${target.packageFormat}`
            : targetId.slice(0, 8);
    }

    return (
        <div
            style={{
                border: "1px solid var(--borderColor-default)",
                borderRadius: "var(--borderRadius-medium)",
                display: "grid",
                gap: 12,
                padding: 16,
            }}
        >
            <div style={{
                alignItems: "center",
                display: "flex",
                gap: 8,
                justifyContent: "space-between",
            }}>
                <div style={{ alignItems: "center", display: "flex", gap: 8 }}>
                    <RocketIcon/>
                    <Text weight="semibold">发布</Text>
                    <Label variant={effectiveReleaseState === "ready"
                        ? "success"
                        : "secondary"}>
                        {RELEASE_STATE_LABELS[effectiveReleaseState] ?? effectiveReleaseState}
                    </Label>
                </div>
                {canManage
                    ? (
                        <div style={{ alignItems: "center", display: "flex", gap: 8 }}>
                            <Select
                                aria-label="发布频道"
                                value={channelId}
                                onChange={(event) => setChannelId(event.target.value)}
                            >
                                {channels.map((channel) => (
                                    <option key={channel.id} value={channel.id}>
                                        {channel.name}
                                    </option>
                                ))}
                            </Select>
                            <Button
                                variant="primary"
                                onClick={() => void prepare()}
                                loading={busy}
                                disabled={!channelId || missingTargets.length > 0}
                            >
                                准备发布
                            </Button>
                        </div>
                    )
                    : null}
            </div>

            {error
                ? <Text size="small" style={{ color: "var(--fgColor-danger)" }}>{error}</Text>
                : null}
            {missingTargets.length > 0
                ? (
                    <Text size="small" style={{ color: "var(--fgColor-muted)" }}>
                        以下 direct 目标还没有已验证产物：
                        {missingTargets.map((target) => ` ${target.packageFormat}`).join("、")}
                    </Text>
                )
                : null}

            {preparations.length === 0
                ? (
                    <Text size="small" style={{ color: "var(--fgColor-muted)" }}>
                        还没有发布准备。选择频道后点击“准备发布”。
                    </Text>
                )
                : (
                    preparations.map((preparation) => {
                        const pubs = publications[preparation.id] ?? [];
                        return (
                            <div
                                key={preparation.id}
                                style={{
                                    border: "1px solid var(--borderColor-muted)",
                                    borderRadius: "var(--borderRadius-medium)",
                                    display: "grid",
                                    gap: 8,
                                    padding: 12,
                                }}
                            >
                                <div style={{
                                    alignItems: "center",
                                    display: "flex",
                                    flexWrap: "wrap",
                                    gap: 8,
                                }}>
                                    <Text weight="semibold">
                                        {channels.find((channel) => channel.id
                                                                    === preparation.channelId)?.name
                                         ?? preparation.channelId}
                                    </Text>
                                    <Label
                                        variant={
                                            preparation.state === "ready" || preparation.state
                                            === "deployed"
                                                ? "success"
                                                : preparation.state === "failed"
                                                  || preparation.state === "stale"
                                                    ? "danger"
                                                    : "attention"
                                        }
                                    >
                                        {PREPARATION_LABELS[preparation.state]}
                                    </Label>
                                    <Text size="small" style={{ color: "var(--fgColor-muted)" }}>
                                        序号 {preparation.deploymentSequence} · {preparation.readyCount} / {preparation.targetCount}
                                    </Text>
                                    {canManage && preparation.state === "ready"
                                        ? (
                                            <Button
                                                size="small"
                                                variant="primary"
                                                leadingVisual={CheckIcon}
                                                onClick={() => void deploy(preparation)}
                                                loading={busy}
                                            >
                                                部署
                                            </Button>
                                        )
                                        : null}
                                </div>
                                {preparation.errorCode
                                    ? (
                                        <Text size="small"
                                              style={{ color: "var(--fgColor-danger)" }}>
                                            {preparation.errorCode} {preparation.errorMessage ?? ""}
                                        </Text>
                                    )
                                    : null}
                                {pubs.map((publication) => (
                                    <div
                                        key={publication.id}
                                        style={{
                                            alignItems: "center",
                                            borderTop: "1px solid var(--borderColor-muted)",
                                            display: "flex",
                                            flexWrap: "wrap",
                                            gap: 8,
                                            justifyContent: "space-between",
                                            paddingTop: 8,
                                        }}
                                    >
                                        <div style={{ display: "grid", gap: 2 }}>
                                            <Text
                                                size="small">{targetLabel(publication.targetId)}</Text>
                                            <code style={{
                                                fontSize: 11,
                                                color: "var(--fgColor-muted)",
                                            }}>
                                                {publication.sha256}
                                            </code>
                                        </div>
                                        <div style={{
                                            alignItems: "center",
                                            display: "flex",
                                            gap: 8,
                                        }}>
                                            <Label
                                                variant={
                                                    publication.state === "verified"
                                                        ? "success"
                                                        : publication.state === "awaiting_signature"
                                                            ? "attention"
                                                            : "secondary"
                                                }
                                            >
                                                {PUBLICATION_LABELS[publication.state]}
                                            </Label>
                                            <Button
                                                as="a"
                                                href={`${base}/publications/${publication.id}/content`}
                                                target="_blank"
                                                size="small"
                                                leadingVisual={DownloadIcon}
                                            >
                                                清单
                                            </Button>
                                            {canManage && publication.state === "awaiting_signature"
                                                ? (
                                                    <Button
                                                        size="small"
                                                        leadingVisual={KeyIcon}
                                                        onClick={() => setSigning(publication)}
                                                    >
                                                        提交签名
                                                    </Button>
                                                )
                                                : null}
                                            {canManage && publication.state === "verified"
                                             && publication.kind !== "pause"
                                                ? (
                                                    <Button size="small"
                                                            onClick={() => void renew(publication)}>
                                                        续签
                                                    </Button>
                                                )
                                                : null}
                                        </div>
                                    </div>
                                ))}
                            </div>
                        );
                    })
                )}

            {signing
                ? (
                    <SignatureDialog
                        organizationId={organizationId}
                        projectId={projectId}
                        publication={signing}
                        onClose={() => setSigning(null)}
                        onSaved={() => {
                            setSigning(null);
                            void load();
                        }}
                    />
                )
                : null}
        </div>
    );
}

function SignatureDialog(
    {
        organizationId,
        projectId,
        publication,
        onClose,
        onSaved,
    }: {
        organizationId: string;
        projectId: string;
        publication: Publication;
        onClose: () => void;
        onSaved: () => void;
    },
) {
    const { showFlash } = useFlash();
    const required = publication.signaturePolicy.required ?? [];
    const [files, setFiles] = useState<Record<string, File | null>>({});
    const [pending, setPending] = useState(false);
    const [error, setError] = useState<string | null>(null);

    async function submit() {
        setPending(true);
        setError(null);
        try {
            const signatures = [];
            for (const requirement of required) {
                const file = files[`${requirement.scheme}:${requirement.keyId}`];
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
            await apiFetch(
                `/api/v3/organizations/${organizationId}/projects/${projectId}/publications/${publication.id}/signatures`,
                { method: "POST", body: JSON.stringify({ signatures }) },
            );
            showFlash("清单签名已验证", "success");
            onSaved();
        } catch (submitError) {
            setError(submitError instanceof Error
                ? submitError.message
                : "提交签名失败");
        } finally {
            setPending(false);
        }
    }

    return (
        <Dialog
            title="提交清单签名"
            width="large"
            onClose={onClose}
            footerButtons={[
                { content: "取消", onClick: onClose, disabled: pending },
                {
                    content: "验证并保存",
                    buttonType: "primary",
                    onClick: () => void submit(),
                    disabled: pending || required.length === 0,
                    loading: pending,
                },
            ]}
        >
            <div style={{ display: "grid", gap: 16 }}>
                {error
                    ? <Text size="small" style={{ color: "var(--fgColor-danger)" }}>{error}</Text>
                    : null}
                <Text size="small" style={{ color: "var(--fgColor-muted)" }}>
                    清单 SHA-256：{publication.sha256}
                </Text>
                {required.map((requirement) => (
                    <FormControl key={`${requirement.scheme}:${requirement.keyId}`}>
                        <FormControl.Label>
                            {requirement.scheme} · {requirement.keyId.slice(0, 16)}…
                        </FormControl.Label>
                        <input
                            type="file"
                            accept=".mldsa,.rsa,.sig,application/octet-stream"
                            onChange={(event) => {
                                setFiles((current) => (
                                    {
                                        ...current,
                                        [`${requirement.scheme}:${requirement.keyId}`]:
                                            event.target.files?.[0] ?? null,
                                    }
                                ));
                            }}
                        />
                    </FormControl>
                ))}
            </div>
        </Dialog>
    );
}
