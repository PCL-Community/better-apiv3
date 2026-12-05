"use client";

import { AdminDataTable } from "@/components/admin/admin-data-table";
import { ConfirmDialog } from "@/components/admin/confirm-dialog";
import { useFlash } from "@/components/admin/flash";
import { FormDialog } from "@/components/admin/form-dialog";
import { ListToolbar } from "@/components/admin/list-toolbar";
import { localizeApiError } from "@/i18n/errors";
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
import { useLocale, useTranslations } from "next-intl";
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
    const t = useTranslations("Channels");
    const tApiErrors = useTranslations("ApiErrors");
    const locale = useLocale();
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
            showFlash(t("createdFlash"), "success");
            setCreateOpen(false);
            setSlug("");
            setName("");
            router.refresh();
        } catch (submitError) {
            setError(localizeApiError(submitError, tApiErrors, t("createFailed")));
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
            showFlash(t("updatedFlash"), "success");
            setEditChannel(null);
            router.refresh();
        } catch (submitError) {
            setError(localizeApiError(submitError, tApiErrors, t("updateFailed")));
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
            showFlash(t("deletedFlash"), "success");
            setDeleteChannel(null);
            router.refresh();
        } catch (submitError) {
            setError(localizeApiError(submitError, tApiErrors, t("deleteFailed")));
        } finally {
            setPending(false);
        }
    }

    const columns: Column<ChannelDto>[] = [
        {
            id: "slug",
            header: t("colSlug"),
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
            header: t("colName"),
            renderCell: (channel) => channel.name,
        },
        {
            id: "signature",
            header: t("colSignature"),
            renderCell: () => (
                <span style={{ display: "inline-flex", gap: 6 }}>
                    <Label variant="accent">ML-DSA-87</Label>
                    <Label variant="accent">RSA-4096</Label>
                </span>
            ),
        },
        {
            id: "deployment",
            header: t("colDeployment"),
            renderCell: (channel) =>
                channel.currentDeploymentId
                    ? (
                        <Label variant="success">{t("deployed")}</Label>
                    )
                    : (
                        <Text size="small" style={{ color: "var(--fgColor-muted)" }}>
                            {t("notDeployed")}
                        </Text>
                    ),
        },
        {
            id: "updatedAt",
            header: t("colUpdatedAt"),
            renderCell: (channel) => (
                <Text size="small" style={{ color: "var(--fgColor-muted)" }}>
                    {formatDateTime(channel.updatedAt, locale)}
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
              aria-label={t("editAriaLabel")}
              title={t("editAriaLabel")}
              icon={PencilIcon}
              variant="invisible"
              onClick={() => {
                  setEditChannel(channel);
                  setEditName(channel.name);
                  setError(null);
              }}
          />
          <IconButton
              aria-label={t("deleteAriaLabel")}
              title={t("deleteAriaLabel")}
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
                                    {t("newChannel")}
                                </Button>
                            )
                            : null
                    }
                />
                <AdminDataTable
                    ariaLabel={t("listAriaLabel")}
                    data={channels}
                    columns={columns}
                    emptyTitle={t("emptyTitle")}
                    emptyDescription={t("emptyDesc")}
                />
            </div>

            {createOpen
                ? (
                    <FormDialog
                        title={t("newChannel")}
                        subtitle={t("createSubtitle")}
                        confirmLabel={t("createConfirm")}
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
                                    <FormControl.Label>{t("slugLabel")}</FormControl.Label>
                                    <TextInput
                                        block
                                        value={slug}
                                        placeholder="beta"
                                        onChange={(event) => setSlug(event.target.value.toLowerCase())}
                                    />
                                    <FormControl.Caption>
                                        {t("slugCaption")}
                                    </FormControl.Caption>
                                </FormControl>
                                <FormControl disabled={pending} required>
                                    <FormControl.Label>{t("displayNameLabel")}</FormControl.Label>
                                    <TextInput
                                        block
                                        value={name}
                                        placeholder={t("displayNamePlaceholder")}
                                        onChange={(event) => setName(event.target.value)}
                                    />
                                    <FormControl.Caption>
                                        {t("displayNameCaption")}
                                    </FormControl.Caption>
                                </FormControl>
                            </div>
                            <div className="gh-dialog-preset-row">
                                <Text size="small" style={{ color: "var(--fgColor-muted)" }}>
                                    {t("presetsLabel")}
                                </Text>
                                {[
                                    { slug: "stable", name: t("presetStable") },
                                    { slug: "beta", name: t("presetBeta") },
                                    { slug: "nightly", name: t("presetNightly") },
                                    { slug: "canary", name: t("presetCanary") },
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
                                            <span className="gh-dialog-kv-label">{t(
                                                "publicManifestPath")}</span>
                                            <span className="gh-dialog-kv-value">
                                                <code className="gh-code">
                                                    updates/{slug.trim()}
                                                </code>
                                            </span>
                                        </div>
                                        <div className="gh-dialog-kv">
                                            <span className="gh-dialog-kv-label">{t(
                                                "defaultSignatureReq")}</span>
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
                        title={t("editTitle")}
                        subtitle={t("editSubtitle")}
                        confirmLabel={t("saveChanges")}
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
                                    <span
                                        className="gh-dialog-kv-label">{t("slugImmutableLabel")}</span>
                                    <span className="gh-dialog-kv-value">
                                        <code className="gh-code">{editChannel.slug}</code>
                                    </span>
                                </div>
                            </div>
                            <FormControl disabled={pending} required>
                                <FormControl.Label>{t("displayNameLabel")}</FormControl.Label>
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
                        title={t("deleteTitle")}
                        confirmLabel={t("deleteTitle")}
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
                            {t("deleteConfirmDesc")}
                        </Text>
                        <div className="gh-dialog-summary">
                            <div className="gh-dialog-kv">
                                <span className="gh-dialog-kv-label">{t("channelNameLabel")}</span>
                                <span className="gh-dialog-kv-value">{deleteChannel.name}</span>
                            </div>
                            <div className="gh-dialog-kv">
                                <span className="gh-dialog-kv-label">{t("channelSlugLabel")}</span>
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
