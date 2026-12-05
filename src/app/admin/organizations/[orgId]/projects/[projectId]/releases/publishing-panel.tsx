"use client";

import { EmptyState } from "@/components/admin/empty-state";
import { FileDropzone } from "@/components/admin/file-dropzone";
import { useFlash } from "@/components/admin/flash";
import { apiFetch } from "@/lib/api";
import { copyText } from "@/lib/clipboard";
import { formatDateTime } from "@/lib/format";
import type { ChannelDto, TargetDto } from "@/modules/projects/schemas";
import {
    CheckIcon,
    CopyIcon,
    DownloadIcon,
    KeyIcon,
    RocketIcon,
    SyncIcon,
} from "@primer/octicons-react";
import {
    Banner,
    Button,
    CounterLabel,
    Dialog,
    FormControl,
    IconButton,
    Label,
    Select,
    Text,
} from "@primer/react";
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

export type PublishingSummary = {
    loaded: boolean;
    preparationCount: number;
    hasReadyOrDeployed: boolean;
    deployedCount: number;
    awaitingSignatureCount: number;
};

const PREPARATION_LABELS: Record<Preparation["state"], string> = {
    processing: "准备中",
    awaiting_signature: "等待签名",
    ready: "可部署",
    failed: "失败",
    stale: "已过期",
    deployed: "已部署",
};

const PUBLICATION_LABELS: Record<Publication["state"], string> = {
    draft: "草稿",
    awaiting_signature: "等待签名",
    verified: "已验证",
    rejected: "已拒绝",
    superseded: "已被替代",
};

export function PublishingPanel(
    {
        organizationId,
        projectId,
        releaseId,
        channels,
        targets,
        missingTargets,
        canManage,
        onSummaryChange,
    }: {
        organizationId: string;
        projectId: string;
        releaseId: string;
        channels: ChannelDto[];
        targets: TargetDto[];
        missingTargets: TargetDto[];
        canManage: boolean;
        onSummaryChange?: (summary: PublishingSummary) => void;
    },
) {
    const { showFlash } = useFlash();
    const [preparations, setPreparations] = useState<Preparation[]>([]);
    const [publications, setPublications] = useState<Record<string, Publication[]>>({});
    const [channelId, setChannelId] = useState(channels[0]?.id ?? "");
    const [loaded, setLoaded] = useState(false);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [signing, setSigning] = useState<Publication | null>(null);

    const base = `/api/v3/organizations/${organizationId}/projects/${projectId}`;

    useEffect(() => {
        onSummaryChange?.({
            loaded,
            preparationCount: preparations.length,
            hasReadyOrDeployed: preparations.some(
                (item) => item.state === "ready" || item.state === "deployed",
            ),
            deployedCount: preparations.filter((item) => item.state === "deployed").length,
            awaitingSignatureCount: preparations.filter(
                (item) => item.state === "awaiting_signature",
            ).length,
        });
    }, [loaded, onSummaryChange, preparations]);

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
            setLoaded(true);
        } catch (loadError) {
            setError(loadError instanceof Error
                ? loadError.message
                : "加载发布状态失败");
            setLoaded(true);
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
        <section className="gh-box" id="release-publishing">
            <div className="gh-box-header">
                <span className="gh-box-title">
                    <RocketIcon size={16}/>
                    <span>渠道发布与部署</span>
                    <CounterLabel>{preparations.length}</CounterLabel>
                </span>
                <Button
                    size="small"
                    variant="invisible"
                    leadingVisual={SyncIcon}
                    onClick={() => void load()}
                    disabled={busy}
                >
                    刷新状态
                </Button>
            </div>

            {canManage
                ? (
                    <div className="gh-release-publish-bar">
                        <div style={{
                            alignItems: "center",
                            display: "flex",
                            flexWrap: "wrap",
                            gap: 8,
                        }}>
                            <Text size="small" weight="semibold">
                                目标频道
                            </Text>
                            {channels.length > 0
                                ? (
                                    <Select
                                        aria-label="发布频道"
                                        size="small"
                                        value={channelId}
                                        onChange={(event) => setChannelId(event.target.value)}
                                    >
                                        {channels.map((channel) => (
                                            <Select.Option key={channel.id} value={channel.id}>
                                                {channel.name} ({channel.slug})
                                            </Select.Option>
                                        ))}
                                    </Select>
                                )
                                : (
                                    <Text size="small" style={{ color: "var(--fgColor-muted)" }}>
                                        项目尚未创建发布频道
                                    </Text>
                                )}
                        </div>
                        <Button
                            variant="primary"
                            size="small"
                            leadingVisual={RocketIcon}
                            onClick={() => void prepare()}
                            loading={busy}
                            disabled={!channelId || missingTargets.length > 0}
                        >
                            准备发布
                        </Button>
                    </div>
                )
                : null}

            {(
                error || missingTargets.length > 0
            )
                ? (
                    <div className="gh-box-body"
                         style={{ borderBottom: "1px solid var(--borderColor-muted)" }}>
                        {error
                            ? <Banner variant="critical" title={error}
                                      onDismiss={() => setError(null)}/>
                            : null}
                        {missingTargets.length > 0
                            ? (
                                <Banner
                                    variant="warning"
                                    title={`尚有 ${missingTargets.length} 个直接分发目标缺少已验证产物`}
                                    description={
                                        <span>
                                            完成以下目标上传并通过校验后即可准备发布：
                                            {missingTargets
                                                .map((target) => ` ${target.platform}/${target.arch}/${target.packageFormat}`)
                                                .join("、")}
                                        </span>
                                    }
                                />
                            )
                            : null}
                    </div>
                )
                : null}

            {preparations.length === 0
                ? (
                    <div className="gh-box-body">
                        <EmptyState
                            variant="plain"
                            icon={RocketIcon}
                            title="尚未创建发布准备"
                            description="所有直接分发目标产物校验通过后，选择目标频道并点击“准备发布”以生成待签清单。"
                        />
                    </div>
                )
                : (
                    <div>
                        {preparations.map((preparation) => {
                            const pubs = publications[preparation.id] ?? [];
                            const channelObj = channels.find(
                                (channel) => channel.id === preparation.channelId,
                            );
                            return (
                                <div key={preparation.id} className="gh-prep-block">
                                    <div className="gh-prep-header">
                                        <div className="gh-prep-title">
                                            <Text size="small" weight="semibold">
                                                {channelObj?.name ?? preparation.channelId}
                                            </Text>
                                            {channelObj
                                                ? <code className="gh-code">{channelObj.slug}</code>
                                                : null}
                                            <Label
                                                variant={
                                                    preparation.state === "ready"
                                                    || preparation.state === "deployed"
                                                        ? "success"
                                                        : preparation.state === "failed"
                                                          || preparation.state === "stale"
                                                            ? "danger"
                                                            : "attention"
                                                }
                                            >
                                                {PREPARATION_LABELS[preparation.state]}
                                            </Label>
                                            <Text size="small"
                                                  style={{ color: "var(--fgColor-muted)" }}>
                                                #{preparation.deploymentSequence} · {preparation.readyCount}/{preparation.targetCount} 已验签
                                                · {formatDateTime(preparation.createdAt)}
                                            </Text>
                                        </div>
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
                                            <div className="gh-box-body"
                                                 style={{ paddingTop: 12, paddingBottom: 12 }}>
                                                <Banner
                                                    variant="critical"
                                                    title={`准备失败（${preparation.errorCode}）`}
                                                    description={preparation.errorMessage
                                                                 ?? undefined}
                                                />
                                            </div>
                                        )
                                        : null}
                                    {pubs.length > 0
                                        ? (
                                            <div>
                                                {pubs.map((publication) => (
                                                    <div key={publication.id}
                                                         className="gh-pub-row">
                                                        <div style={{
                                                            display: "grid",
                                                            gap: 4,
                                                            minWidth: 0,
                                                        }}>
                                                            <Text size="small" weight="semibold">
                                                                {targetLabel(publication.targetId)}
                                                            </Text>
                                                            <span
                                                                style={{
                                                                    alignItems: "center",
                                                                    display: "inline-flex",
                                                                    flexWrap: "wrap",
                                                                    gap: 6,
                                                                }}
                                                            >
                                                                <code
                                                                    className="gh-code"
                                                                    title={publication.sha256}
                                                                    style={{ fontSize: 11 }}
                                                                >
                                                                    {publication.sha256.slice(
                                                                        0,
                                                                        14,
                                                                    )}…{publication.sha256.slice(-8)}
                                                                </code>
                                                                <IconButton
                                                                    aria-label="复制清单 SHA-256"
                                                                    title="复制完整 SHA-256"
                                                                    icon={CopyIcon}
                                                                    size="small"
                                                                    variant="invisible"
                                                                    onClick={async () => {
                                                                        if (await copyText(
                                                                            publication.sha256)) {
                                                                            showFlash(
                                                                                "清单 SHA-256 已复制",
                                                                                "success",
                                                                            );
                                                                        } else {
                                                                            showFlash(
                                                                                "复制失败，请允许剪贴板权限后重试",
                                                                                "danger",
                                                                            );
                                                                        }
                                                                    }}
                                                                />
                                                                <Text size="small" style={{
                                                                    color: "var(--fgColor-muted)",
                                                                    fontSize: 11,
                                                                }}>
                                                                    有效期至 {formatDateTime(
                                                                    publication.expiresAt)}
                                                                </Text>
                                                            </span>
                                                        </div>
                                                        <div
                                                            style={{
                                                                alignItems: "center",
                                                                display: "flex",
                                                                flexWrap: "wrap",
                                                                gap: 8,
                                                            }}
                                                        >
                                                            <Label
                                                                variant={
                                                                    publication.state === "verified"
                                                                        ? "success"
                                                                        : publication.state
                                                                          === "awaiting_signature"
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
                                                            {canManage && publication.state
                                                             === "awaiting_signature"
                                                                ? (
                                                                    <Button
                                                                        size="small"
                                                                        variant="primary"
                                                                        leadingVisual={KeyIcon}
                                                                        onClick={() => setSigning(
                                                                            publication)}
                                                                    >
                                                                        提交签名
                                                                    </Button>
                                                                )
                                                                : null}
                                                            {canManage && publication.state
                                                             === "verified" && publication.kind
                                                             !== "pause"
                                                                ? (
                                                                    <Button
                                                                        size="small"
                                                                        onClick={() => void renew(
                                                                            publication)}
                                                                    >
                                                                        续签
                                                                    </Button>
                                                                )
                                                                : null}
                                                        </div>
                                                    </div>
                                                ))}
                                            </div>
                                        )
                                        : null}
                                </div>
                            );
                        })}
                    </div>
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
        </section>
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
            subtitle="上传与清单 SHA-256 对应的离线签名文件，服务端将使用已登记公钥进行验签。"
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
            <div className="gh-dialog-stack">
                {error
                    ? <Banner variant="critical" title={error}/>
                    : null}
                <div className="gh-dialog-summary">
                    <div className="gh-dialog-kv">
                        <span className="gh-dialog-kv-label">清单 SHA-256</span>
                        <span className="gh-dialog-kv-value">
                            <code className="gh-code">{publication.sha256}</code>
                        </span>
                    </div>
                </div>
                {required.map((requirement) => {
                    const key = `${requirement.scheme}:${requirement.keyId}`;
                    return (
                        <FormControl key={key} disabled={pending}>
                            <FormControl.Label>
                                <span style={{
                                    display: "inline-flex",
                                    alignItems: "center",
                                    gap: 6,
                                }}>
                                    <Label variant="accent">{requirement.scheme}</Label>
                                    <code className="gh-code">{requirement.keyId.slice(
                                        0,
                                        16,
                                    )}…</code>
                                </span>
                            </FormControl.Label>
                            <FileDropzone
                                file={files[key] ?? null}
                                accept=".mldsa,.rsa,.sig,application/octet-stream"
                                disabled={pending}
                                placeholder={`选择 ${requirement.scheme} 签名文件`}
                                hint="支持 .mldsa / .rsa / .sig 二进制签名文件"
                                onChange={(file) => {
                                    setFiles((current) => (
                                        { ...current, [key]: file }
                                    ));
                                }}
                            />
                        </FormControl>
                    );
                })}
            </div>
        </Dialog>
    );
}
