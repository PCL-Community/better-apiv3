"use client";

import { AdminDataTable } from "@/components/admin/admin-data-table";
import { ConfirmDialog } from "@/components/admin/confirm-dialog";
import { DialogOptionRow } from "@/components/admin/dialog-option-row";
import { useFlash } from "@/components/admin/flash";
import { FormDialog } from "@/components/admin/form-dialog";
import { ListToolbar } from "@/components/admin/list-toolbar";
import { localizeApiError } from "@/i18n/errors";
import { archValues, platformValues } from "@/infrastructure/db/schema/enums";
import { apiFetch } from "@/lib/api";
import { formatDateTime } from "@/lib/format";
import { isRepoPackage, packagePresets, supportsPackageRepo } from "@/modules/projects/packages";
import type { TargetDto } from "@/modules/projects/schemas";
import { PencilIcon, PlusIcon, TrashIcon } from "@primer/octicons-react";
import {
    Banner,
    Button,
    FormControl,
    IconButton,
    Label,
    SegmentedControl,
    Text,
    TextInput,
} from "@primer/react";
import type { Column } from "@primer/react/experimental";
import { useLocale, useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { useState } from "react";

const PLATFORM_LABELS: Record<TargetDto["platform"], string> = {
    windows: "Windows",
    linux: "Linux",
    macos: "macOS",
};

const ARCH_LABELS: Record<TargetDto["arch"], string> = {
    x64: "x64",
    arm64: "ARM64",
    universal: "Universal",
};

export function TargetManager(
    {
        organizationId,
        projectId,
        targets,
        canManage,
    }: {
        organizationId: string;
        projectId: string;
        targets: TargetDto[];
        canManage: boolean;
    },
) {
    const t = useTranslations("Targets");
    const tApiErrors = useTranslations("ApiErrors");
    const locale = useLocale();
    const router = useRouter();
    const { showFlash } = useFlash();
    const [createOpen, setCreateOpen] = useState(false);
    const [platform, setPlatform] = useState<TargetDto["platform"]>("windows");
    const [arch, setArch] = useState<TargetDto["arch"]>("x64");
    const [packageName, setPackageName] = useState("portable");
    const [patchSupported, setPatchSupported] = useState(true);
    const [label, setLabel] = useState("");
    const [editTarget, setEditTarget] = useState<TargetDto | null>(null);
    const [editLabel, setEditLabel] = useState("");
    const [deleteTarget, setDeleteTarget] = useState<TargetDto | null>(null);
    const [pending, setPending] = useState(false);
    const [error, setError] = useState<string | null>(null);

    const repo = isRepoPackage(packageName.trim());
    const repoSupported = supportsPackageRepo(platform, arch);
    const invalidRepo = repo && !repoSupported;
    const presets = packagePresets[platform].filter((name) => repoSupported
                                                              || !isRepoPackage(name));

    function selectPreset(name: string) {
        setPackageName(name);
        setPatchSupported(name === "portable");
    }

    function selectPlatform(next: TargetDto["platform"], nextArch: TargetDto["arch"]) {
        if ((
                next !== platform && packagePresets[platform].includes(packageName.trim())
            )
            || (
                repo && !supportsPackageRepo(next, nextArch)
            )) {
            selectPreset(packagePresets[next][0]);
        }
        setPlatform(next);
        setArch(nextArch);
    }

    async function createTarget() {
        if (pending || invalidRepo) {
            return;
        }
        setPending(true);
        setError(null);
        try {
            await apiFetch(
                `/api/v3/organizations/${organizationId}/projects/${projectId}/targets`,
                {
                    method: "POST",
                    body: JSON.stringify({
                        platform,
                        arch,
                        packageFormat: packageName.trim(),
                        delivery: repo
                            ? "package_repo"
                            : "direct",
                        patchSupported: !repo && patchSupported,
                        ...(
                            label.trim()
                                ? { label: label.trim() }
                                : {}
                        ),
                    }),
                },
            );
            showFlash(t("createdFlash"), "success");
            setCreateOpen(false);
            setLabel("");
            router.refresh();
        } catch (submitError) {
            setError(localizeApiError(submitError, tApiErrors, t("createFailed")));
        } finally {
            setPending(false);
        }
    }

    async function updateTarget() {
        if (!editTarget || pending) {
            return;
        }
        setPending(true);
        setError(null);
        try {
            await apiFetch(
                `/api/v3/organizations/${organizationId}/projects/${projectId}/targets/${editTarget.id}`,
                { method: "PATCH", body: JSON.stringify({ label: editLabel.trim() || null }) },
            );
            showFlash(t("updatedFlash"), "success");
            setEditTarget(null);
            router.refresh();
        } catch (submitError) {
            setError(localizeApiError(submitError, tApiErrors, t("updateFailed")));
        } finally {
            setPending(false);
        }
    }

    async function removeTarget() {
        if (!deleteTarget || pending) {
            return;
        }
        setPending(true);
        setError(null);
        try {
            await apiFetch(
                `/api/v3/organizations/${organizationId}/projects/${projectId}/targets/${deleteTarget.id}`,
                { method: "DELETE" },
            );
            showFlash(t("deletedFlash"), "success");
            setDeleteTarget(null);
            router.refresh();
        } catch (submitError) {
            setError(localizeApiError(submitError, tApiErrors, t("deleteFailed")));
        } finally {
            setPending(false);
        }
    }

    const columns: Column<TargetDto>[] = [
        {
            id: "platform",
            header: t("colPlatform"),
            rowHeader: true,
            renderCell: (target) => PLATFORM_LABELS[target.platform] ?? target.platform,
        },
        {
            id: "arch",
            header: t("colArch"),
            renderCell: (target) => ARCH_LABELS[target.arch] ?? target.arch,
        },
        {
            id: "packageFormat",
            header: t("colPackageFormat"),
            renderCell: (target) => <code style={{ fontSize: 12 }}>{target.packageFormat}</code>,
        },
        {
            id: "delivery",
            header: t("colDelivery"),
            renderCell: (target) =>
                target.delivery === "package_repo"
                    ? (
                        <Label variant="secondary">{t("deliveryPackageRepo")}</Label>
                    )
                    : (
                        <Label variant="accent">{t("deliveryDirect")}</Label>
                    ),
        },
        {
            id: "label",
            header: t("colLabel"),
            renderCell: (target) => target.label ?? "—",
        },
        {
            id: "createdAt",
            header: t("colCreatedAt"),
            renderCell: (target) => (
                <Text size="small" style={{ color: "var(--fgColor-muted)" }}>
                    {formatDateTime(target.createdAt, locale)}
                </Text>
            ),
        },
    ];

    if (canManage) {
        columns.push({
            id: "actions",
            header: "",
            renderCell: (target) => (
                <span style={{ display: "inline-flex", gap: 4 }}>
          <IconButton
              aria-label={t("editAriaLabel")}
              title={t("editAriaLabel")}
              icon={PencilIcon}
              variant="invisible"
              onClick={() => {
                  setEditTarget(target);
                  setEditLabel(target.label ?? "");
                  setError(null);
              }}
          />
          <IconButton
              aria-label={t("deleteAriaLabel")}
              title={t("deleteAriaLabel")}
              icon={TrashIcon}
              variant="invisible"
              onClick={() => {
                  setDeleteTarget(target);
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
                                    {t("addTarget")}
                                </Button>
                            )
                            : null
                    }
                />
                <AdminDataTable
                    ariaLabel={t("listAriaLabel")}
                    data={targets}
                    columns={columns}
                    emptyTitle={t("emptyTitle")}
                    emptyDescription={t("emptyDesc")}
                />
            </div>

            {createOpen
                ? (
                    <FormDialog
                        title={t("addTarget")}
                        subtitle={t("createSubtitle")}
                        confirmLabel={t("addTarget")}
                        width="xlarge"
                        pending={pending}
                        confirmDisabled={!packageName.trim() || invalidRepo}
                        onCancel={() => {
                            if (!pending) {
                                setCreateOpen(false);
                                setPlatform("windows");
                                setArch("x64");
                                selectPreset("portable");
                                setLabel("");
                                setError(null);
                            }
                        }}
                        onConfirm={() => {
                            void createTarget();
                        }}
                    >
                        <div className="gh-dialog-stack">
                            {error
                                ? <Banner variant="critical" title={error}/>
                                : null}

                            <div className="gh-dialog-section">
                                <span
                                    className="gh-dialog-section-title">{t("sectionPlatformArch")}</span>
                                <div className="dialog-grid-2">
                                    <FormControl disabled={pending}>
                                        <FormControl.Label>{t("osLabel")}</FormControl.Label>
                                        <SegmentedControl aria-label={t("osLabel")} fullWidth>
                                            {platformValues.map((value) => (
                                                <SegmentedControl.Button
                                                    key={value}
                                                    selected={platform === value}
                                                    disabled={pending}
                                                    onClick={() => selectPlatform(value, arch)}
                                                >
                                                    {PLATFORM_LABELS[value]}
                                                </SegmentedControl.Button>
                                            ))}
                                        </SegmentedControl>
                                    </FormControl>
                                    <FormControl disabled={pending}>
                                        <FormControl.Label>{t("archLabel")}</FormControl.Label>
                                        <SegmentedControl aria-label={t("archLabel")} fullWidth>
                                            {archValues.map((value) => (
                                                <SegmentedControl.Button
                                                    key={value}
                                                    selected={arch === value}
                                                    disabled={pending}
                                                    onClick={() => selectPlatform(platform, value)}
                                                >
                                                    {ARCH_LABELS[value]}
                                                </SegmentedControl.Button>
                                            ))}
                                        </SegmentedControl>
                                    </FormControl>
                                </div>
                            </div>

                            <div className="gh-dialog-section">
                                <span
                                    className="gh-dialog-section-title">{t("sectionPackage")}</span>
                                <div className="dialog-grid-2">
                                    <FormControl disabled={pending} required>
                                        <FormControl.Label>{t("colPackageFormat")}</FormControl.Label>
                                        <TextInput
                                            block
                                            value={packageName}
                                            onChange={(event) => setPackageName(event.target.value.toLowerCase())}
                                            placeholder={packagePresets[platform][0]}
                                        />
                                        {invalidRepo
                                            ? <FormControl.Validation variant="error">{t(
                                                "repoPlatforms")}</FormControl.Validation>
                                            :
                                            <FormControl.Caption>{t("packageCaption")}</FormControl.Caption>}
                                    </FormControl>
                                    <FormControl disabled={pending}>
                                        <FormControl.Label>{t("displayNameOptional")}</FormControl.Label>
                                        <TextInput
                                            block
                                            value={label}
                                            onChange={(event) => setLabel(event.target.value)}
                                            placeholder={t("displayNamePlaceholder")}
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
                                    {presets.map((preset) => (
                                        <button
                                            key={preset}
                                            type="button"
                                            className="gh-dialog-preset-chip"
                                            data-active={packageName === preset
                                                ? "true"
                                                : undefined}
                                            disabled={pending}
                                            onClick={() => selectPreset(preset)}
                                        >
                                            {preset}
                                        </button>
                                    ))}
                                </div>
                            </div>

                            <div className="gh-dialog-option-list">
                                <DialogOptionRow
                                    title={t("patchSupportedTitle")}
                                    description={t("patchSupportedDesc")}
                                    checked={!repo && patchSupported}
                                    disabled={pending || repo}
                                    onChange={setPatchSupported}
                                />
                            </div>

                            <div className="gh-dialog-summary">
                                <div className="gh-dialog-kv">
                                    <span className="gh-dialog-kv-label">{t("targetComboId")}</span>
                                    <span className="gh-dialog-kv-value">
                                        <code className="gh-code">
                                            {platform} / {arch} / {packageName.trim() || "—"}
                                        </code>
                                    </span>
                                </div>
                            </div>
                        </div>
                    </FormDialog>
                )
                : null}

            {editTarget
                ? (
                    <FormDialog
                        title={t("editTitle")}
                        subtitle={t("editSubtitle")}
                        confirmLabel={t("saveChanges")}
                        pending={pending}
                        onCancel={() => {
                            if (!pending) {
                                setEditTarget(null);
                                setEditLabel("");
                                setError(null);
                            }
                        }}
                        onConfirm={() => {
                            void updateTarget();
                        }}
                    >
                        <div className="gh-dialog-stack">
                            {error
                                ? <Banner variant="critical" title={error}/>
                                : null}
                            <div className="gh-dialog-summary">
                                <div className="gh-dialog-kv">
                                    <span className="gh-dialog-kv-label">{t("targetCombo")}</span>
                                    <span className="gh-dialog-kv-value">
                                        <code className="gh-code">
                                            {editTarget.platform} / {editTarget.arch} / {editTarget.packageFormat}
                                        </code>
                                    </span>
                                </div>
                            </div>
                            <FormControl disabled={pending}>
                                <FormControl.Label>{t("displayNameLabel")}</FormControl.Label>
                                <TextInput
                                    block
                                    value={editLabel}
                                    placeholder={t("displayNameEditPlaceholder")}
                                    onChange={(event) => setEditLabel(event.target.value)}
                                />
                            </FormControl>
                        </div>
                    </FormDialog>
                )
                : null}

            {deleteTarget
                ? (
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
                            void removeTarget();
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
                                <span className="gh-dialog-kv-label">{t("targetCombo")}</span>
                                <span className="gh-dialog-kv-value">
                                    <code className="gh-code">
                                        {deleteTarget.platform} / {deleteTarget.arch} / {deleteTarget.packageFormat}
                                    </code>
                                </span>
                            </div>
                            {deleteTarget.label
                                ? (
                                    <div className="gh-dialog-kv">
                                        <span
                                            className="gh-dialog-kv-label">{t("displayNameLabel")}</span>
                                        <span
                                            className="gh-dialog-kv-value">{deleteTarget.label}</span>
                                    </div>
                                )
                                : null}
                        </div>
                    </ConfirmDialog>
                )
                : null}
        </>
    );
}
