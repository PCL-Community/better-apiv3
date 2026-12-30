"use client";

import { removeMirror, saveMirror } from "@/client/mirrors";
import { useRouter } from "@/client/navigation";
import type { StorageMirrorDto } from "@/client/types";
import { AdminDataTable } from "@/components/admin/admin-data-table";
import { ConfirmDialog } from "@/components/admin/confirm-dialog";
import { DialogOptionRow } from "@/components/admin/dialog-option-row";
import { useFlash } from "@/components/admin/flash";
import { FormDialog } from "@/components/admin/form-dialog";
import { LabeledToggle } from "@/components/admin/labeled-toggle";
import { ListToolbar } from "@/components/admin/list-toolbar";
import { localizeApiError } from "@/i18n/errors";
import { apiFetch } from "@/lib/api";
import { copyText } from "@/lib/clipboard";
import { CopyIcon, PencilIcon, PlusIcon, TrashIcon } from "@primer/octicons-react";
import {
    Banner,
    Button,
    FormControl,
    IconButton,
    Label,
    Link,
    SegmentedControl,
    Text,
    TextInput,
} from "@primer/react";
import type { Column } from "@primer/react/experimental";
import { useTranslations } from "next-intl";
import { useState } from "react";
import { MirrorHistory } from "./mirror-history";

type MirrorKind = "ftp" | "http";

type FormState = {
    name: string;
    kind: MirrorKind;
    endpoint: string;
    hostKey: string;
    username: string;
    password: string;
    publicBaseUrl: string;
    groupName: string;
    priority: number;
    required: boolean;
    enabled: boolean;
};

const EMPTY_FORM: FormState = {
    name: "",
    kind: "ftp",
    endpoint: "",
    hostKey: "",
    username: "",
    password: "",
    publicBaseUrl: "",
    groupName: "global",
    priority: 100,
    required: false,
    enabled: true,
};

function toForm(mirror: StorageMirrorDto): FormState {
    return {
        name: mirror.name,
        kind: mirror.kind,
        endpoint: mirror.endpoint ?? "",
        hostKey: mirror.hostKey ?? "",
        username: "",
        password: "",
        publicBaseUrl: mirror.publicBaseUrl,
        groupName: mirror.groupName,
        priority: mirror.priority,
        required: mirror.required,
        enabled: mirror.enabled,
    };
}

export function MirrorManager({
    projectId,
    mirrors,
    canManage,
}: {
    projectId: string;
    mirrors: StorageMirrorDto[];
    canManage: boolean;
}) {
    const t = useTranslations("Mirrors");
    const tCommon = useTranslations("Common");
    const tApiErrors = useTranslations("ApiErrors");
    const router = useRouter();
    const { showFlash } = useFlash();

    const [history, setHistory] = useState<string>();
    const current = mirrors.find((m) => m.id === history);

    const [formOpen, setFormOpen] = useState(false);
    const [editing, setEditing] = useState<StorageMirrorDto | null>(null);
    const [form, setForm] = useState<FormState>(EMPTY_FORM);
    const [deleteTarget, setDeleteTarget] = useState<StorageMirrorDto | null>(null);
    const [pending, setPending] = useState(false);
    const [pendingToggles, setPendingToggles] = useState<Record<string, boolean>>({});
    const [toggleValues, setToggleValues] = useState<Record<string, boolean>>({});
    const [probe, setProbe] = useState<{ url: string; result: string; ok: boolean } | null>(null);
    const [probing, setProbing] = useState(false);
    const [error, setError] = useState<string | null>(null);

    function openCreate() {
        setEditing(null);
        setProbe(null);
        setForm(EMPTY_FORM);
        setError(null);
        setFormOpen(true);
    }

    function openEdit(mirror: StorageMirrorDto) {
        setEditing(mirror);
        setProbe(null);
        setForm(toForm(mirror));
        setError(null);
        setFormOpen(true);
    }

    async function checkUrl() {
        const url = form.publicBaseUrl.trim();
        setProbing(true);
        setProbe(null);
        try {
            const { status } = await apiFetch<{ status: number }>(
                `/control/projects/${projectId}/mirrors/probe`,
                { method: "POST", body: JSON.stringify({ url }) },
            );
            const ok = status >= 200 && status < 300;
            setProbe({
                url,
                ok,
                result: t(ok ? "reachable" : "checkResponse", { status }),
            });
        } catch (error) {
            setProbe({
                url,
                ok: false,
                result: localizeApiError(error, tApiErrors, tApiErrors("MIRROR_PROBE_FAILED")),
            });
        } finally {
            setProbing(false);
        }
    }

    async function submitForm() {
        if (pending) {
            return;
        }
        setPending(true);
        setError(null);
        try {
            await saveMirror(projectId, form, editing);

            showFlash(t(editing ? "updatedFlash" : "createdFlash"), "success");
            setFormOpen(false);
            setForm(EMPTY_FORM);
            setEditing(null);
            router.refresh();
        } catch (submitError) {
            setError(localizeApiError(submitError, tApiErrors, t("saveFailed")));
        } finally {
            setPending(false);
        }
    }

    async function toggleMirror(
        mirror: StorageMirrorDto,
        patch: { required?: boolean; enabled?: boolean },
    ) {
        const key = patch.required === undefined ? `${mirror.id}:enabled` : `${mirror.id}:required`;
        if (pendingToggles[key]) {
            return;
        }
        const next = patch.required ?? patch.enabled ?? false;
        setToggleValues((current) => ({ ...current, [key]: next }));
        setPendingToggles((current) => ({ ...current, [key]: true }));
        try {
            await saveMirror(projectId, { ...mirror, ...patch }, mirror);

            router.refresh();
        } catch (submitError) {
            setToggleValues((current) => {
                const nextValues = { ...current };
                delete nextValues[key];
                return nextValues;
            });
            showFlash(localizeApiError(submitError, tApiErrors, t("updateFailed")), "danger");
        } finally {
            setPendingToggles((current) => {
                const nextPending = { ...current };
                delete nextPending[key];
                return nextPending;
            });
        }
    }

    async function deleteMirror() {
        if (!deleteTarget || pending) {
            return;
        }
        setPending(true);
        setError(null);
        try {
            await removeMirror(projectId, deleteTarget);

            showFlash(t("deletedFlash"), "success");
            setDeleteTarget(null);
            router.refresh();
        } catch (submitError) {
            setError(localizeApiError(submitError, tApiErrors, t("deleteFailed")));
        } finally {
            setPending(false);
        }
    }

    const upload = form.kind === "ftp";
    const sftp = upload && form.endpoint.trim().startsWith("sftp://");

    const needsCredentials =
        upload
        && (!editing?.hasCredentials
            || editing.endpoint !== form.endpoint.trim()
            || (editing.hostKey ?? "") !== form.hostKey.trim()
            || !!form.password
            || !!form.username);

    const columns: Column<StorageMirrorDto>[] = [
        {
            id: "name",
            header: t("colName"),
            rowHeader: true,
            renderCell: (mirror) => (
                <div>
                    <Link
                        as="button"
                        type="button"
                        style={{ color: "inherit", textAlign: "left" }}
                        onClick={() => setHistory(mirror.id)}
                    >
                        {mirror.name}
                    </Link>
                    {mirror.syncStatus && mirror.syncStatus !== "idle" && (
                        <Label
                            variant={
                                mirror.syncStatus === "failed"
                                    ? "danger"
                                    : mirror.syncStatus === "retrying"
                                      ? "attention"
                                      : mirror.syncStatus === "ready"
                                        ? "success"
                                        : "secondary"
                            }
                        >
                            {t(`sync.${mirror.syncStatus}`)}
                        </Label>
                    )}
                </div>
            ),
        },
        {
            id: "kind",
            header: t("colKind"),
            renderCell: (mirror) => <code style={{ fontSize: 12 }}>{mirror.kind}</code>,
        },
        {
            id: "endpoint",
            header: t("colEndpoint"),
            renderCell: (mirror) => (
                <Text
                    size="small"
                    title={mirror.endpoint ?? undefined}
                    style={{
                        color: "var(--fgColor-muted)",
                        display: "block",
                        maxWidth: "min(100%, 220px)",
                        overflow: "hidden",
                        textOverflow: "ellipsis",
                        whiteSpace: "nowrap",
                    }}
                >
                    {mirror.kind === "http" ? t("externalSync") : (mirror.endpoint ?? "—")}
                </Text>
            ),
        },
        {
            id: "publicBaseUrl",
            header: t("colPublicBaseUrl"),
            renderCell: (mirror) => (
                <span
                    style={{
                        display: "inline-flex",
                        alignItems: "center",
                        gap: 4,
                        maxWidth: "min(100%, 280px)",
                    }}
                >
                    <Text
                        size="small"
                        title={mirror.publicBaseUrl}
                        style={{
                            minWidth: 0,
                            color: "var(--fgColor-muted)",
                            overflow: "hidden",
                            textOverflow: "ellipsis",
                            whiteSpace: "nowrap",
                        }}
                    >
                        {mirror.publicBaseUrl}
                    </Text>
                    <IconButton
                        style={{ flexShrink: 0 }}
                        aria-label={t("copyPublicUrlAriaLabel")}
                        title={t("copyPublicUrlAriaLabel")}
                        icon={CopyIcon}
                        variant="invisible"
                        onClick={async () => {
                            if (await copyText(mirror.publicBaseUrl)) {
                                showFlash(t("urlCopiedFlash"), "success");
                            } else {
                                showFlash(tCommon("copyFailed"), "danger");
                            }
                        }}
                    />
                </span>
            ),
        },
        {
            id: "groupName",
            header: t("colGroup"),
            renderCell: (mirror) => <code style={{ fontSize: 12 }}>{mirror.groupName}</code>,
        },
        {
            id: "priority",
            header: t("colPriority"),
            renderCell: (mirror) => mirror.priority,
        },
        {
            id: "required",
            header: t("colRequired"),
            renderCell: (mirror) => (
                <LabeledToggle
                    id={`mirror-required-${mirror.id}`}
                    label={t("requiredToggleLabel", { name: mirror.name })}
                    checked={toggleValues[`${mirror.id}:required`] ?? mirror.required}
                    disabled={!canManage}
                    pending={pendingToggles[`${mirror.id}:required`]}
                    onChange={(checked) => {
                        void toggleMirror(mirror, { required: checked });
                    }}
                />
            ),
        },
        {
            id: "enabled",
            header: t("colEnabled"),
            renderCell: (mirror) => (
                <LabeledToggle
                    id={`mirror-enabled-${mirror.id}`}
                    label={t("enabledToggleLabel", { name: mirror.name })}
                    checked={toggleValues[`${mirror.id}:enabled`] ?? mirror.enabled}
                    disabled={!canManage}
                    pending={pendingToggles[`${mirror.id}:enabled`]}
                    onChange={(checked) => {
                        void toggleMirror(mirror, { enabled: checked });
                    }}
                />
            ),
        },
    ];

    if (canManage) {
        columns.push({
            id: "actions",
            header: "",
            renderCell: (mirror) => (
                <span style={{ display: "inline-flex", gap: 4 }}>
                    <IconButton
                        aria-label={t("editAriaLabel")}
                        title={t("editAriaLabel")}
                        icon={PencilIcon}
                        variant="invisible"
                        onClick={() => openEdit(mirror)}
                    />
                    <IconButton
                        aria-label={t("deleteAriaLabel")}
                        title={t("deleteAriaLabel")}
                        icon={TrashIcon}
                        variant="invisible"
                        onClick={() => {
                            setError(null);
                            setDeleteTarget(mirror);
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
                        canManage ? (
                            <Button
                                variant="primary"
                                leadingVisual={PlusIcon}
                                onClick={openCreate}
                            >
                                {t("addMirror")}
                            </Button>
                        ) : null
                    }
                />
                <AdminDataTable
                    cardBreakpoint={1360}
                    ariaLabel={t("listAriaLabel")}
                    data={mirrors}
                    columns={columns}
                    emptyTitle={t("emptyTitle")}
                    emptyDescription={t("emptyDesc")}
                />
            </div>

            {current && (
                <MirrorHistory
                    mirror={current}
                    projectId={projectId}
                    canManage={canManage}
                    onClose={() => setHistory(undefined)}
                />
            )}

            {formOpen ? (
                <FormDialog
                    title={editing ? t("editTitle") : t("addMirror")}
                    subtitle={t("dialogSubtitle")}
                    confirmLabel={editing ? t("saveChanges") : t("addMirror")}
                    pending={pending}
                    confirmDisabled={
                        !form.name.trim()
                        || !/^https:\/\//.test(form.publicBaseUrl.trim())
                        || !form.groupName.trim()
                        || (upload && !/^(ftps|sftp):\/\/[^@]+$/.test(form.endpoint.trim()))
                        || (sftp && !/^[A-Za-z0-9+/]{43}=$/.test(form.hostKey.trim()))
                        || (needsCredentials && (!form.username || !form.password))
                    }
                    width="xlarge"
                    onCancel={() => {
                        if (!pending) {
                            setFormOpen(false);
                            setEditing(null);
                            setForm(EMPTY_FORM);
                            setError(null);
                        }
                    }}
                    onConfirm={() => {
                        void submitForm();
                    }}
                >
                    <div className="gh-dialog-stack">
                        {error ? (
                            <Banner
                                variant="critical"
                                title={error}
                            />
                        ) : null}

                        <div className="gh-dialog-section">
                            <span className="gh-dialog-section-title">{t("sectionBasic")}</span>
                            <div className="dialog-grid-2">
                                <FormControl
                                    disabled={pending}
                                    required
                                >
                                    <FormControl.Label>{t("nameLabel")}</FormControl.Label>
                                    <TextInput
                                        block
                                        placeholder={t("namePlaceholder")}
                                        value={form.name}
                                        onChange={(event) =>
                                            setForm({
                                                ...form,
                                                name: event.target.value,
                                            })
                                        }
                                    />
                                </FormControl>
                                <FormControl disabled={pending || Boolean(editing)}>
                                    <FormControl.Label>{t("protocolLabel")}</FormControl.Label>
                                    <SegmentedControl
                                        aria-label={t("protocolLabel")}
                                        fullWidth
                                    >
                                        <SegmentedControl.Button
                                            selected={form.kind === "ftp"}
                                            disabled={pending || Boolean(editing)}
                                            onClick={() => setForm({ ...form, kind: "ftp" })}
                                        >
                                            FTPS / SFTP
                                        </SegmentedControl.Button>
                                        <SegmentedControl.Button
                                            selected={form.kind === "http"}
                                            disabled={pending || Boolean(editing)}
                                            onClick={() => setForm({ ...form, kind: "http" })}
                                        >
                                            HTTPS
                                        </SegmentedControl.Button>
                                    </SegmentedControl>
                                </FormControl>
                            </div>
                        </div>

                        <div className="gh-dialog-section">
                            <span className="gh-dialog-section-title">{t("sectionEndpoint")}</span>
                            {form.kind === "ftp" && (
                                <FormControl
                                    disabled={pending}
                                    required
                                >
                                    <FormControl.Label>
                                        {t("uploadEndpointLabel")}
                                    </FormControl.Label>
                                    <TextInput
                                        block
                                        value={form.endpoint}
                                        placeholder="sftp://mirror.example.com/releases"
                                        onChange={(event) =>
                                            setForm({
                                                ...form,
                                                endpoint: event.target.value,
                                            })
                                        }
                                    />
                                    <FormControl.Caption>
                                        {t("ftpEndpointCaption")}
                                    </FormControl.Caption>
                                </FormControl>
                            )}
                            {sftp && (
                                <FormControl
                                    disabled={pending}
                                    required
                                >
                                    <FormControl.Label>{t("hostKey")}</FormControl.Label>
                                    <TextInput
                                        block
                                        value={form.hostKey}
                                        onChange={(e) =>
                                            setForm({ ...form, hostKey: e.target.value })
                                        }
                                    />
                                    <FormControl.Caption>{t("hostHint")}</FormControl.Caption>
                                </FormControl>
                            )}
                            {upload && (
                                <div className="gh-form-grid">
                                    <FormControl
                                        disabled={pending}
                                        required={needsCredentials}
                                    >
                                        <FormControl.Label>{t("username")}</FormControl.Label>
                                        <TextInput
                                            block
                                            autoComplete="off"
                                            value={form.username}
                                            onChange={(e) =>
                                                setForm({ ...form, username: e.target.value })
                                            }
                                        />
                                    </FormControl>
                                    <FormControl
                                        disabled={pending}
                                        required={needsCredentials}
                                    >
                                        <FormControl.Label>{t("password")}</FormControl.Label>
                                        <TextInput
                                            type="password"
                                            block
                                            autoComplete="new-password"
                                            value={form.password}
                                            onChange={(e) =>
                                                setForm({ ...form, password: e.target.value })
                                            }
                                        />
                                        {editing?.hasCredentials && (
                                            <FormControl.Caption>{t("reuse")}</FormControl.Caption>
                                        )}
                                    </FormControl>
                                </div>
                            )}
                            <FormControl
                                disabled={pending}
                                required
                            >
                                <FormControl.Label>{t("publicDownloadUrlLabel")}</FormControl.Label>
                                <TextInput
                                    block
                                    value={form.publicBaseUrl}
                                    placeholder="https://cdn.example.com/releases"
                                    onChange={(event) =>
                                        setForm({
                                            ...form,
                                            publicBaseUrl: event.target.value,
                                        })
                                    }
                                />
                                <FormControl.Caption>
                                    {t(
                                        form.kind === "ftp"
                                            ? "publicDownloadUrlCaption"
                                            : "httpEndpointCaption",
                                    )}
                                </FormControl.Caption>
                            </FormControl>
                            {form.kind === "http" && (
                                <div
                                    style={{
                                        display: "flex",
                                        alignItems: "center",
                                        flexWrap: "wrap",
                                        gap: 8,
                                    }}
                                >
                                    <Button
                                        size="small"
                                        disabled={
                                            pending
                                            || probing
                                            || !form.publicBaseUrl.trim().startsWith("https://")
                                        }
                                        onClick={() => void checkUrl()}
                                    >
                                        {t(probing ? "checking" : "checkUrl")}
                                    </Button>
                                    <Text
                                        size="small"
                                        role="status"
                                        style={{
                                            color: probe?.ok
                                                ? "var(--fgColor-success)"
                                                : "var(--fgColor-attention)",
                                        }}
                                    >
                                        {probe?.url === form.publicBaseUrl.trim()
                                            ? probe.result
                                            : ""}
                                    </Text>
                                </div>
                            )}
                            <div className="dialog-grid-2">
                                <FormControl
                                    disabled={pending}
                                    required
                                >
                                    <FormControl.Label>{t("groupLabel")}</FormControl.Label>
                                    <TextInput
                                        block
                                        placeholder="global"
                                        value={form.groupName}
                                        onChange={(event) =>
                                            setForm({
                                                ...form,
                                                groupName: event.target.value,
                                            })
                                        }
                                    />
                                    <FormControl.Caption>{t("groupCaption")}</FormControl.Caption>
                                </FormControl>
                                <FormControl disabled={pending}>
                                    <FormControl.Label>{t("priorityLabel")}</FormControl.Label>
                                    <TextInput
                                        block
                                        type="number"
                                        value={String(form.priority)}
                                        onChange={(event) =>
                                            setForm({
                                                ...form,
                                                priority: Number(event.target.value),
                                            })
                                        }
                                    />
                                    <FormControl.Caption>
                                        {t("priorityCaption")}
                                    </FormControl.Caption>
                                </FormControl>
                            </div>
                        </div>

                        <div className="gh-dialog-section">
                            <span className="gh-dialog-section-title">{t("sectionPolicy")}</span>
                            <div className="gh-dialog-option-list">
                                <DialogOptionRow
                                    title={t("requiredTitle")}
                                    description={t("requiredDesc")}
                                    checked={form.required}
                                    disabled={pending}
                                    onChange={(checked) =>
                                        setForm({
                                            ...form,
                                            required: checked,
                                        })
                                    }
                                />
                                <DialogOptionRow
                                    title={t("enabledTitle")}
                                    description={t("enabledDesc")}
                                    checked={form.enabled}
                                    disabled={pending}
                                    onChange={(checked) =>
                                        setForm({
                                            ...form,
                                            enabled: checked,
                                        })
                                    }
                                />
                            </div>
                        </div>
                    </div>
                </FormDialog>
            ) : null}

            {deleteTarget ? (
                <ConfirmDialog
                    title={t("deleteTitle")}
                    confirmLabel={t("deleteTitle")}
                    pending={pending}
                    onCancel={() => {
                        if (!pending) {
                            setDeleteTarget(null);
                        }
                    }}
                    onConfirm={() => {
                        void deleteMirror();
                    }}
                >
                    {error ? (
                        <Banner
                            variant="critical"
                            title={error}
                        />
                    ) : null}
                    <Text>{t("deleteConfirmDesc")}</Text>
                    <div className="gh-dialog-summary">
                        <div className="gh-dialog-kv">
                            <span className="gh-dialog-kv-label">{t("nameLabel")}</span>
                            <span className="gh-dialog-kv-value">{deleteTarget.name}</span>
                        </div>
                        <div className="gh-dialog-kv">
                            <span className="gh-dialog-kv-label">{t("colPublicBaseUrl")}</span>
                            <span className="gh-dialog-kv-value">
                                <code className="gh-code">{deleteTarget.publicBaseUrl}</code>
                            </span>
                        </div>
                    </div>
                </ConfirmDialog>
            ) : null}
        </>
    );
}
