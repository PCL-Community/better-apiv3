"use client";

import { AdminDataTable } from "@/components/admin/admin-data-table";
import { useFlash } from "@/components/admin/flash";
import { FormDialog } from "@/components/admin/form-dialog";
import { ListToolbar } from "@/components/admin/list-toolbar";
import { localizeApiError } from "@/i18n/errors";
import { apiFetch } from "@/lib/api";
import { formatDateTime } from "@/lib/format";
import type { ReleaseDto } from "@/modules/releases/schemas";
import { PlusIcon, SearchIcon } from "@primer/octicons-react";
import {
    Banner,
    Button,
    FormControl,
    Label,
    Link,
    SegmentedControl,
    Text,
    Textarea,
    TextInput,
} from "@primer/react";
import type { Column } from "@primer/react/experimental";
import { useLocale, useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { useState } from "react";

export function ReleaseManager(
    {
        organizationId,
        projectId,
        releases,
        canManage,
    }: {
        organizationId: string;
        projectId: string;
        releases: ReleaseDto[];
        canManage: boolean;
    },
) {
    const t = useTranslations("Releases");
    const tApiErrors = useTranslations("ApiErrors");
    const locale = useLocale();
    const router = useRouter();
    const { showFlash } = useFlash();
    const [createOpen, setCreateOpen] = useState(false);
    const [version, setVersion] = useState("");
    const [versionCode, setVersionCode] = useState("");
    const [notes, setNotes] = useState("");
    const [pending, setPending] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [stateFilter, setStateFilter] = useState<"all" | "draft" | "processing" | "ready" | "failed">(
        "all");
    const [query, setQuery] = useState("");

    const stateLabels: Record<string, string> = {
        draft: t("stateDraft"),
        processing: t("stateProcessing"),
        ready: t("stateReady"),
        failed: t("stateFailed"),
    };

    const filteredReleases = releases.filter((release) => {
        if (stateFilter !== "all" && release.state !== stateFilter) {
            return false;
        }
        const trimmed = query.trim().toLowerCase();
        if (!trimmed) {
            return true;
        }
        return (
            release.version.toLowerCase().includes(trimmed) ||
            String(release.versionCode).includes(trimmed)
        );
    });

    async function createRelease() {
        if (pending) {
            return;
        }
        setPending(true);
        setError(null);
        try {
            const release = await apiFetch<ReleaseDto>(
                `/api/v3/organizations/${organizationId}/projects/${projectId}/releases`,
                {
                    method: "POST",
                    body: JSON.stringify({
                        version: version.trim(),
                        versionCode: Number(versionCode),
                        notes,
                    }),
                },
            );
            showFlash(t("createdFlash"), "success");
            setCreateOpen(false);
            setVersion("");
            setVersionCode("");
            setNotes("");
            router.push(
                `/admin/organizations/${organizationId}/projects/${projectId}/releases/${release.id}`,
            );
            router.refresh();
        } catch (submitError) {
            setError(localizeApiError(submitError, tApiErrors, t("createFailed")));
        } finally {
            setPending(false);
        }
    }

    const columns: Column<ReleaseDto>[] = [
        {
            id: "version",
            header: t("colVersion"),
            rowHeader: true,
            renderCell: (release) => (
                <Link
                    href={`/admin/organizations/${organizationId}/projects/${projectId}/releases/${release.id}`}
                >
                    {release.version}
                </Link>
            ),
        },
        {
            id: "versionCode",
            header: t("colVersionCode"),
            renderCell: (release) => <code className="gh-code">{release.versionCode}</code>,
        },
        {
            id: "state",
            header: t("colState"),
            renderCell: (release) => (
                <Label
                    variant={
                        release.state === "ready"
                            ? "success"
                            : release.state === "failed"
                                ? "danger"
                                : release.state === "processing"
                                    ? "attention"
                                    : "secondary"
                    }
                >
                    {stateLabels[release.state] ?? release.state}
                </Label>
            ),
        },
        {
            id: "artifacts",
            header: t("colArtifacts"),
            renderCell: (release) => (
                <span>
                    {release.verifiedArtifactCount} / {release.artifactCount}
                </span>
            ),
        },
        {
            id: "updatedAt",
            header: t("colUpdatedAt"),
            renderCell: (release) => (
                <Text size="small" style={{ color: "var(--fgColor-muted)" }}>
                    {formatDateTime(release.updatedAt, locale)}
                </Text>
            ),
        },
    ];

    return (
        <div style={{ display: "grid", gap: 16 }}>
            <ListToolbar
                filters={
                    <>
                        <SegmentedControl
                            aria-label={t("stateFilterAriaLabel")}
                            onChange={(index) => {
                                const states = [
                                    "all",
                                    "draft",
                                    "processing",
                                    "ready",
                                    "failed",
                                ] as const;
                                const next = states[index];
                                if (next) {
                                    setStateFilter(next);
                                }
                            }}
                        >
                            <SegmentedControl.Button selected={stateFilter === "all"}>
                                {t("stateAll")}
                            </SegmentedControl.Button>
                            <SegmentedControl.Button selected={stateFilter === "draft"}>
                                {t("stateDraft")}
                            </SegmentedControl.Button>
                            <SegmentedControl.Button selected={stateFilter === "processing"}>
                                {t("stateProcessing")}
                            </SegmentedControl.Button>
                            <SegmentedControl.Button selected={stateFilter === "ready"}>
                                {t("stateReady")}
                            </SegmentedControl.Button>
                            <SegmentedControl.Button selected={stateFilter === "failed"}>
                                {t("stateFailed")}
                            </SegmentedControl.Button>
                        </SegmentedControl>
                        <div style={{ flex: 1, minWidth: 220 }}>
                            <TextInput
                                block
                                leadingVisual={SearchIcon}
                                placeholder={t("searchPlaceholder")}
                                value={query}
                                onChange={(event) => setQuery(event.target.value)}
                            />
                        </div>
                    </>
                }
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
                                {t("createButton")}
                            </Button>
                        )
                        : null
                }
            />
            <AdminDataTable
                ariaLabel={t("listAriaLabel")}
                data={filteredReleases}
                columns={columns}
                emptyTitle={releases.length === 0
                    ? t("emptyTitle")
                    : t("emptyFilteredTitle")}
                emptyDescription={
                    releases.length === 0
                        ? t("emptyDesc")
                        : t("emptyFilteredDesc")
                }
            />
            {createOpen
                ? (
                    <FormDialog
                        title={t("createDialogTitle")}
                        subtitle={t("createDialogSubtitle")}
                        confirmLabel={t("createConfirm")}
                        width="xlarge"
                        pending={pending}
                        confirmDisabled={
                            !version.trim() ||
                            !Number.isInteger(Number(versionCode)) ||
                            Number(versionCode) <= 0
                        }
                        onCancel={() => {
                            if (!pending) {
                                setCreateOpen(false);
                                setVersion("");
                                setVersionCode("");
                                setNotes("");
                                setError(null);
                            }
                        }}
                        onConfirm={() => {
                            void createRelease();
                        }}
                    >
                        <div className="gh-dialog-stack">
                            {error
                                ? <Banner variant="critical" title={error}/>
                                : null}
                            <div className="dialog-grid-2">
                                <FormControl disabled={pending}>
                                    <FormControl.Label>{t("versionLabel")}</FormControl.Label>
                                    <TextInput
                                        block
                                        value={version}
                                        placeholder="1.8.0"
                                        onChange={(event) => setVersion(event.target.value)}
                                    />
                                    <FormControl.Caption>
                                        {t.rich("versionCaption", {
                                            code1: (chunks) => (
                                                <code className="gh-code">{chunks}</code>
                                            ),
                                            code2: (chunks) => (
                                                <code className="gh-code">{chunks}</code>
                                            ),
                                        })}
                                    </FormControl.Caption>
                                </FormControl>
                                <FormControl disabled={pending}>
                                    <FormControl.Label>{t("versionCodeLabel")}</FormControl.Label>
                                    <TextInput
                                        block
                                        inputMode="numeric"
                                        value={versionCode}
                                        placeholder="524"
                                        onChange={(event) => setVersionCode(event.target.value)}
                                    />
                                    <FormControl.Caption>
                                        {t("versionCodeCaption")}
                                    </FormControl.Caption>
                                </FormControl>
                            </div>
                            <FormControl disabled={pending}>
                                <FormControl.Label>{t("notesOptionalLabel")}</FormControl.Label>
                                <Textarea
                                    block
                                    value={notes}
                                    rows={5}
                                    resize="vertical"
                                    placeholder={t("notesPlaceholder")}
                                    onChange={(event) => setNotes(event.target.value)}
                                />
                                <FormControl.Caption>
                                    {t("notesCaption")}
                                </FormControl.Caption>
                            </FormControl>
                        </div>
                    </FormDialog>
                )
                : null}
        </div>
    );
}
