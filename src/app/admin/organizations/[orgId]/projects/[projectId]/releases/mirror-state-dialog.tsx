"use client";

import { EmptyState } from "@/components/admin/empty-state";
import { apiFetch } from "@/lib/api";
import type { ArtifactMirrorStateDto } from "@/modules/releases/schemas";
import { ServerIcon, SyncIcon } from "@primer/octicons-react";
import { Banner, Button, Dialog, Label, Spinner, Text } from "@primer/react";
import { useEffect, useState } from "react";

type MirrorState = ArtifactMirrorStateDto;

const STATE_LABELS: Record<string, string> = {
    pending: "等待同步",
    syncing: "同步中",
    ready: "已就绪",
    failed: "同步失败",
};

export function MirrorStateDialog(
    {
        organizationId,
        projectId,
        releaseId,
        artifactId,
        onClose,
    }: {
        organizationId: string;
        projectId: string;
        releaseId: string;
        artifactId: string;
        onClose: () => void;
    },
) {
    const [items, setItems] = useState<MirrorState[] | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [reload, setReload] = useState(0);
    const [resyncing, setResyncing] = useState<string | null>(null);

    useEffect(() => {
        void apiFetch<{ items: MirrorState[] }>(
            `/api/v3/organizations/${organizationId}/projects/${projectId}/releases/${releaseId}/artifacts/${artifactId}/mirrors`,
        )
            .then((result) => setItems(result.items))
            .catch((loadError) =>
                setError(loadError instanceof Error
                    ? loadError.message
                    : "加载镜像状态失败"),
            );
    }, [artifactId, organizationId, projectId, releaseId, reload]);

    async function resync(mirrorId: string) {
        setResyncing(mirrorId);
        setError(null);
        try {
            await apiFetch(
                `/api/v3/organizations/${organizationId}/projects/${projectId}/releases/${releaseId}/artifacts/${artifactId}/mirrors/${mirrorId}/resync`,
                { method: "POST" },
            );
            setReload((value) => value + 1);
        } catch (resyncError) {
            setError(resyncError instanceof Error
                ? resyncError.message
                : "重新同步失败");
        } finally {
            setResyncing(null);
        }
    }

    return (
        <Dialog
            title="镜像同步状态"
            subtitle="查看该产物在各启用镜像节点的分发状态，可对失败或待同步节点重新发起任务。"
            width="large"
            onClose={onClose}
            footerButtons={[{ content: "关闭", onClick: onClose }]}
        >
            <div className="gh-dialog-stack">
                {error
                    ? <Banner variant="critical" title={error}/>
                    : null}
                {items === null && !error
                    ? (
                        <div style={{
                            display: "flex",
                            alignItems: "center",
                            justifyContent: "center",
                            gap: 10,
                            padding: "24px 0",
                        }}>
                            <Spinner size="small"/>
                            <Text size="small" style={{ color: "var(--fgColor-muted)" }}>
                                正在加载各镜像节点的同步状态…
                            </Text>
                        </div>
                    )
                    : null}
                {items?.length === 0
                    ? (
                        <EmptyState
                            variant="plain"
                            icon={ServerIcon}
                            title="暂无启用的存储镜像"
                            description="请先在项目的存储镜像页面配置并启用镜像节点。"
                        />
                    )
                    : null}
                {items && items.length > 0
                    ? (
                        <section className="gh-box">
                            <div className="gh-box-list">
                                {items.map((item) => (
                                    <div key={item.mirrorId} className="gh-box-row">
                                        <div style={{ display: "grid", gap: 4, minWidth: 0 }}>
                                            <div style={{
                                                display: "flex",
                                                alignItems: "center",
                                                gap: 6,
                                                flexWrap: "wrap",
                                            }}>
                                                <Text weight="semibold">{item.name}</Text>
                                                <Label>{item.kind.toUpperCase()}</Label>
                                                {item.required
                                                    ? <Label variant="accent">必需</Label>
                                                    : null}
                                            </div>
                                            {item.errorCode
                                                ? (
                                                    <Text size="small"
                                                          style={{ color: "var(--fgColor-danger)" }}>
                                                        错误码：<code
                                                        className="gh-code">{item.errorCode}</code>
                                                    </Text>
                                                )
                                                : null}
                                        </div>
                                        <span style={{
                                            display: "inline-flex",
                                            alignItems: "center",
                                            gap: 6,
                                            flexShrink: 0,
                                        }}>
                                            <Label
                                                variant={
                                                    item.state === "ready"
                                                        ? "success"
                                                        : item.state === "failed"
                                                            ? "danger"
                                                            : item.state === "syncing"
                                                                ? "attention"
                                                                : "secondary"
                                                }
                                            >
                                                {STATE_LABELS[item.state] ?? item.state}
                                            </Label>
                                            {item.state === "failed" || item.state === "pending"
                                                ? (
                                                    <Button
                                                        size="small"
                                                        leadingVisual={SyncIcon}
                                                        loading={resyncing === item.mirrorId}
                                                        onClick={() => void resync(item.mirrorId)}
                                                    >
                                                        重新同步
                                                    </Button>
                                                )
                                                : null}
                                        </span>
                                    </div>
                                ))}
                            </div>
                        </section>
                    )
                    : null}
            </div>
        </Dialog>
    );
}
