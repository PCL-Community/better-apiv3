"use client";

import { AdminDataTable } from "@/components/admin/admin-data-table";
import { ConfirmDialog } from "@/components/admin/confirm-dialog";
import { useFlash } from "@/components/admin/flash";
import { FormDialog } from "@/components/admin/form-dialog";
import { ListToolbar } from "@/components/admin/list-toolbar";
import { apiFetch } from "@/lib/api";
import { formatDateTime } from "@/lib/format";
import type { ChannelDto } from "@/modules/projects/schemas";
import { PencilIcon, PlusIcon, TrashIcon } from "@primer/octicons-react";
import {
    Banner,
    Button,
    FormControl,
    IconButton,
    Label,
    Link,
    Text,
    TextInput,
} from "@primer/react";
import type { Column } from "@primer/react/experimental";
import { useRouter } from "next/navigation";
import { useState } from "react";

export function ChannelManager(
    {
        organizationId,
        projectId,
        channels,
        canManage,
    }: {
        organizationId: string;
        projectId: string;
        channels: ChannelDto[];
        canManage: boolean;
    },
) {
    const router = useRouter();
    const { showFlash } = useFlash();
    const [createOpen, setCreateOpen] = useState(false);
    const [slug, setSlug] = useState("");
    const [name, setName] = useState("");
    const [editChannel, setEditChannel] = useState<ChannelDto | null>(null);
    const [editName, setEditName] = useState("");
    const [deleteChannel, setDeleteChannel] = useState<ChannelDto | null>(null);
    const [pending, setPending] = useState(false);
    const [error, setError] = useState<string | null>(null);

    async function createChannel() {
        if (pending) {
            return;
        }
        setPending(true);
        setError(null);
        try {
            await apiFetch(
                `/api/v3/organizations/${organizationId}/projects/${projectId}/channels`,
                {
                    method: "POST",
                    body: JSON.stringify({ slug: slug.trim(), name: name.trim() }),
                },
            );
            showFlash("频道已创建", "success");
            setCreateOpen(false);
            setSlug("");
            setName("");
            router.refresh();
        } catch (submitError) {
            setError(submitError instanceof Error
                ? submitError.message
                : "创建频道失败");
        } finally {
            setPending(false);
        }
    }

    async function updateChannel() {
        if (!editChannel || pending) {
            return;
        }
        setPending(true);
        setError(null);
        try {
            await apiFetch(
                `/api/v3/organizations/${organizationId}/projects/${projectId}/channels/${editChannel.id}`,
                {
                    method: "PATCH",
                    body: JSON.stringify({ name: editName.trim() }),
                },
            );
            showFlash("频道已更新", "success");
            setEditChannel(null);
            router.refresh();
        } catch (submitError) {
            setError(submitError instanceof Error
                ? submitError.message
                : "更新频道失败");
        } finally {
            setPending(false);
        }
    }

    async function deleteChannelAction() {
        if (!deleteChannel || pending) {
            return;
        }
        setPending(true);
        setError(null);
        try {
            await apiFetch(
                `/api/v3/organizations/${organizationId}/projects/${projectId}/channels/${deleteChannel.id}`,
                { method: "DELETE" },
            );
            showFlash("频道已删除", "success");
            setDeleteChannel(null);
            router.refresh();
        } catch (submitError) {
            setError(submitError instanceof Error
                ? submitError.message
                : "删除频道失败");
        } finally {
            setPending(false);
        }
    }

    const columns: Column<ChannelDto>[] = [
        {
            id: "slug",
            header: "slug",
            rowHeader: true,
            renderCell: (channel) => (
                <Link
                    href={`/admin/organizations/${organizationId}/projects/${projectId}/channels/${channel.id}`}
                >
                    <code className="gh-code">{channel.slug}</code>
                </Link>
            ),
        },
        {
            id: "name",
            header: "名称",
            renderCell: (channel) => channel.name,
        },
        {
            id: "signature",
            header: "必需签名",
            renderCell: () => (
                <span style={{ display: "inline-flex", gap: 6 }}>
                    <Label variant="accent">ML-DSA-87</Label>
                    <Label variant="accent">RSA-4096</Label>
                </span>
            ),
        },
        {
            id: "deployment",
            header: "部署",
            renderCell: (channel) =>
                channel.currentDeploymentId
                    ? (
                        <Label variant="success">已部署</Label>
                    )
                    : (
                        <Text size="small" style={{ color: "var(--fgColor-muted)" }}>
                            未部署
                        </Text>
                    ),
        },
        {
            id: "updatedAt",
            header: "更新时间",
            renderCell: (channel) => (
                <Text size="small" style={{ color: "var(--fgColor-muted)" }}>
                    {formatDateTime(channel.updatedAt)}
                </Text>
            ),
        },
    ];

    if (canManage) {
        columns.push({
            id: "actions",
            header: "",
            renderCell: (channel) => (
                <span style={{ display: "inline-flex", gap: 4 }}>
          <IconButton
              aria-label="修改频道"
              title="修改频道"
              icon={PencilIcon}
              variant="invisible"
              onClick={() => {
                  setEditChannel(channel);
                  setEditName(channel.name);
                  setError(null);
              }}
          />
          <IconButton
              aria-label="删除频道"
              title="删除频道"
              icon={TrashIcon}
              variant="invisible"
              disabled={channels.length <= 1 || Boolean(channel.currentDeploymentId)}
              onClick={() => {
                  setDeleteChannel(channel);
                  setError(null);
              }}
          />
        </span>
            ),
        });
    }

    return (
        <>
            <div style={{ display: "grid", gap: 16 }}>
                <ListToolbar
                    action={
                        canManage
                            ? (
                                <Button
                                    variant="primary"
                                    leadingVisual={PlusIcon}
                                    onClick={() => {
                                        setError(null);
                                        setCreateOpen(true);
                                    }}
                                >
                                    新建频道
                                </Button>
                            )
                            : null
                    }
                />
                <AdminDataTable
                    ariaLabel="频道列表"
                    data={channels}
                    columns={columns}
                    emptyTitle="还没有频道"
                    emptyDescription="项目至少需要一个频道。"
                />
            </div>

            {createOpen
                ? (
                    <FormDialog
                        title="新建频道"
                        subtitle="用于区分不同发布轨道（如稳定版、测试版），创建后标识符不可更改。"
                        confirmLabel="创建频道"
                        pending={pending}
                        confirmDisabled={!slug.trim() || !name.trim()}
                        onCancel={() => {
                            if (!pending) {
                                setCreateOpen(false);
                                setSlug("");
                                setName("");
                                setError(null);
                            }
                        }}
                        onConfirm={() => {
                            void createChannel();
                        }}
                    >
                        <div className="gh-dialog-stack">
                            {error
                                ? <Banner variant="critical" title={error}/>
                                : null}
                            <div className="dialog-grid-2">
                                <FormControl disabled={pending} required>
                                    <FormControl.Label>频道标识（slug）</FormControl.Label>
                                    <TextInput
                                        block
                                        value={slug}
                                        placeholder="beta"
                                        onChange={(event) => setSlug(event.target.value.toLowerCase())}
                                    />
                                    <FormControl.Caption>
                                        仅支持小写字母、数字和连字符。
                                    </FormControl.Caption>
                                </FormControl>
                                <FormControl disabled={pending} required>
                                    <FormControl.Label>显示名称</FormControl.Label>
                                    <TextInput
                                        block
                                        value={name}
                                        placeholder="测试版"
                                        onChange={(event) => setName(event.target.value)}
                                    />
                                    <FormControl.Caption>
                                        展示在管理后台与频道列表中。
                                    </FormControl.Caption>
                                </FormControl>
                            </div>
                            <div className="gh-dialog-preset-row">
                                <Text size="small" style={{ color: "var(--fgColor-muted)" }}>
                                    常用预设：
                                </Text>
                                {[
                                    { slug: "stable", name: "稳定版" },
                                    { slug: "beta", name: "测试版" },
                                    { slug: "nightly", name: "每日构建" },
                                    { slug: "canary", name: "预览版" },
                                ].map((preset) => (
                                    <button
                                        key={preset.slug}
                                        type="button"
                                        className="gh-dialog-preset-chip"
                                        data-active={slug === preset.slug
                                            ? "true"
                                            : undefined}
                                        disabled={pending}
                                        onClick={() => {
                                            setSlug(preset.slug);
                                            setName(preset.name);
                                        }}
                                    >
                                        {preset.name} ({preset.slug})
                                    </button>
                                ))}
                            </div>
                            {slug.trim()
                                ? (
                                    <div className="gh-dialog-summary">
                                        <div className="gh-dialog-kv">
                                            <span className="gh-dialog-kv-label">公开清单路径</span>
                                            <span className="gh-dialog-kv-value">
                                                <code className="gh-code">
                                                    updates/{slug.trim()}
                                                </code>
                                            </span>
                                        </div>
                                        <div className="gh-dialog-kv">
                                            <span className="gh-dialog-kv-label">默认签名要求</span>
                                            <span className="gh-dialog-kv-value">
                                                ML-DSA-87 + RSA-4096
                                            </span>
                                        </div>
                                    </div>
                                )
                                : null}
                        </div>
                    </FormDialog>
                )
                : null}

            {editChannel
                ? (
                    <FormDialog
                        title="修改频道"
                        subtitle="更新频道的显示名称，不会影响已有的公开接口路径。"
                        confirmLabel="保存修改"
                        pending={pending}
                        confirmDisabled={!editName.trim()}
                        onCancel={() => {
                            if (!pending) {
                                setEditChannel(null);
                                setError(null);
                            }
                        }}
                        onConfirm={() => {
                            void updateChannel();
                        }}
                    >
                        <div className="gh-dialog-stack">
                            {error
                                ? <Banner variant="critical" title={error}/>
                                : null}
                            <div className="gh-dialog-summary">
                                <div className="gh-dialog-kv">
                                    <span className="gh-dialog-kv-label">频道标识（不可修改）</span>
                                    <span className="gh-dialog-kv-value">
                                        <code className="gh-code">{editChannel.slug}</code>
                                    </span>
                                </div>
                            </div>
                            <FormControl disabled={pending} required>
                                <FormControl.Label>显示名称</FormControl.Label>
                                <TextInput
                                    block
                                    value={editName}
                                    onChange={(event) => setEditName(event.target.value)}
                                />
                            </FormControl>
                        </div>
                    </FormDialog>
                )
                : null}

            {deleteChannel
                ? (
                    <ConfirmDialog
                        title="删除频道"
                        confirmLabel="删除频道"
                        pending={pending}
                        onCancel={() => {
                            if (!pending) {
                                setDeleteChannel(null);
                            }
                        }}
                        onConfirm={() => {
                            void deleteChannelAction();
                        }}
                    >
                        {error
                            ? <Banner variant="critical" title={error}/>
                            : null}
                        <Text>
                            确认删除此频道？已存在部署记录的频道，以及项目中最后一个频道均不可删除。
                        </Text>
                        <div className="gh-dialog-summary">
                            <div className="gh-dialog-kv">
                                <span className="gh-dialog-kv-label">频道名称</span>
                                <span className="gh-dialog-kv-value">{deleteChannel.name}</span>
                            </div>
                            <div className="gh-dialog-kv">
                                <span className="gh-dialog-kv-label">频道标识</span>
                                <span className="gh-dialog-kv-value">
                                    <code className="gh-code">{deleteChannel.slug}</code>
                                </span>
                            </div>
                        </div>
                    </ConfirmDialog>
                )
                : null}
        </>
    );
}
