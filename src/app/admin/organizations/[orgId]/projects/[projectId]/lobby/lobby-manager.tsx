"use client";

import { AdminDataTable } from "@/components/admin/admin-data-table";
import { ConfirmDialog } from "@/components/admin/confirm-dialog";
import { DialogOptionRow } from "@/components/admin/dialog-option-row";
import { useFlash } from "@/components/admin/flash";
import { FormDialog } from "@/components/admin/form-dialog";
import { LabeledToggle } from "@/components/admin/labeled-toggle";
import { ListToolbar } from "@/components/admin/list-toolbar";
import { localizeApiError } from "@/i18n/errors";
import { apiFetch } from "@/lib/api";
import type { LobbyServiceDto, PublicLobbyStatusDto } from "@/modules/lobby/schemas";
import { KeyIcon, PlusIcon, TrashIcon } from "@primer/octicons-react";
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
import { useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { startTransition, useOptimistic, useState } from "react";

import { HealthLabel, useLobbyRefresh } from "./health";

export function LobbyManager(
    {
        organizationId,
        projectId,
        services,
        health,
        canManage,
        canManageCredentials,
    }: {
        organizationId: string;
        projectId: string;
        services: LobbyServiceDto[];
        health: PublicLobbyStatusDto;
        canManage: boolean;
        canManageCredentials: boolean;
    },
) {
    useLobbyRefresh();
    const bySlug = new Map(health.services.map(s => [s.slug, s]));
    const t = useTranslations("Lobby");
    const tCommon = useTranslations("Common");
    const tApiErrors = useTranslations("ApiErrors");
    const router = useRouter();
    const { showFlash } = useFlash();
    const [createOpen, setCreateOpen] = useState(false);
    const [slug, setSlug] = useState("");
    const [name, setName] = useState("");
    const [critical, setCritical] = useState(true);
    const [staleAfterSeconds, setStaleAfterSeconds] = useState(90);
    const [deleteTarget, setDeleteTarget] = useState<LobbyServiceDto | null>(null);
    const [pending, setPending] = useState(false);
    const [toggleValues, setToggleValues] = useOptimistic<Record<string, boolean>>({});
    const [error, setError] = useState<string | null>(null);

    async function createService() {
        if (pending) {
            return;
        }
        setPending(true);
        setError(null);
        try {
            await apiFetch(
                `/api/v3/organizations/${organizationId}/projects/${projectId}/lobby/services`,
                {
                    method: "POST",
                    body: JSON.stringify({
                        slug: slug.trim(),
                        name: name.trim(),
                        critical,
                        staleAfterSeconds,
                    }),
                },
            );
            showFlash(t("serviceCreatedFlash"), "success");
            setCreateOpen(false);
            setSlug("");
            setName("");
            router.refresh();
        } catch (submitError) {
            setError(localizeApiError(submitError, tApiErrors, t("serviceCreateFailed")));
        } finally {
            setPending(false);
        }
    }

    function toggleMaintenance(service: LobbyServiceDto) {
        if (Object.hasOwn(toggleValues, service.id)) {
            return;
        }
        const next = !service.maintenance;
        startTransition(async () => {
            setToggleValues(current => (
                { ...current, [service.id]: next }
            ));
            try {
                await apiFetch(
                    `/api/v3/organizations/${organizationId}/projects/${projectId}/lobby/services/${service.id}`,
                    {
                        method: "PATCH",
                        body: JSON.stringify({ maintenance: next }),
                    },
                );
                showFlash(t("maintenanceUpdatedFlash"), "success");
                startTransition(() => router.refresh());
            } catch (submitError) {
                showFlash(localizeApiError(submitError, tApiErrors, t("updateFailed")), "danger");
            }
        });
    }

    async function deleteService() {
        if (!deleteTarget || pending) {
            return;
        }
        setPending(true);
        setError(null);
        try {
            await apiFetch(
                `/api/v3/organizations/${organizationId}/projects/${projectId}/lobby/services/${deleteTarget.id}`,
                { method: "DELETE" },
            );
            showFlash(t("serviceDeletedFlash"), "success");
            setDeleteTarget(null);
            router.refresh();
        } catch (submitError) {
            setError(localizeApiError(submitError, tApiErrors, t("serviceDeleteFailed")));
        } finally {
            setPending(false);
        }
    }

    const columns: Column<LobbyServiceDto>[] = [
        {
            id: "name",
            header: t("colService"),
            rowHeader: true,
            renderCell: (service) => (
                <div style={{ display: "grid", gap: 2 }}>
                    <Link
                        href={`/admin/organizations/${organizationId}/projects/${projectId}/lobby/${service.id}`}>
                        {service.name}
                    </Link>
                    <Text size="small"
                          style={{ color: "var(--fgColor-muted)" }}>{service.slug}</Text>
                </div>
            ),
        },
        {
            id: "status",
            header: t("currentStatus"),
            renderCell: (service) => <HealthLabel status={bySlug.get(service.slug)?.status}/>,
        },
        {
            id: "critical",
            header: t("colCritical"),
            renderCell: (service) =>
                service.critical
                    ? <Label variant="attention">{t("criticalLabel")}</Label>
                    : <Label>{t("normalLabel")}</Label>,
        },
        {
            id: "maintenance",
            header: t("colMaintenance"),
            renderCell: (service) => (
                <LabeledToggle
                    id={`service-maintenance-${service.id}`}
                    label={t("maintenanceToggleLabel", { name: service.name })}
                    checked={toggleValues[service.id] ?? service.maintenance}
                    disabled={!canManage}
                    pending={Object.hasOwn(toggleValues, service.id)}
                    onChange={() => {
                        void toggleMaintenance(service);
                    }}
                />
            ),
        },
        {
            id: "staleAfterSeconds",
            header: t("colStaleThreshold"),
            renderCell: (service) => `${service.staleAfterSeconds}s`,
        },
    ];

    if (canManage) {
        columns.push({
            id: "actions",
            header: "",
            renderCell: (service) => (
                <span style={{ display: "inline-flex", gap: 4 }}>
          <IconButton
              aria-label={t("manageCredentialsAriaLabel")}
              title={t("manageCredentialsAriaLabel")}
              icon={KeyIcon}
              variant="invisible"
              disabled={!canManageCredentials}
              onClick={() => {
                  router.push(
                      `/admin/organizations/${organizationId}/projects/${projectId}/lobby/${service.id}`,
                  );
              }}
          />
          <IconButton
              aria-label={t("deleteServiceAriaLabel")}
              title={t("deleteServiceAriaLabel")}
              icon={TrashIcon}
              variant="invisible"
              onClick={() => {
                  setError(null);
                  setDeleteTarget(service);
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
                    filters={services.length
                        ? (
                            <>
                                <Text weight="semibold">{t("overallStatus")}</Text>
                                <HealthLabel status={health.status}/>
                                {health.status === "unavailable" || health.status === "maintenance"
                                    ? <Text size="small">{t("connectionsPaused")}</Text>
                                    : null}
                            </>
                        )
                        : null}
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
                                    {t("addService")}
                                </Button>
                            )
                            : null
                    }
                />
                <AdminDataTable
                    ariaLabel={t("listAriaLabel")}
                    data={services}
                    columns={columns}
                    emptyTitle={t("emptyTitle")}
                    emptyDescription={t("emptyDesc")}
                />
            </div>

            {createOpen
                ? (
                    <FormDialog
                        title={t("createDialogTitle")}
                        subtitle={t("createDialogSubtitle")}
                        confirmLabel={t("addService")}
                        pending={pending}
                        confirmDisabled={!slug.trim() || !name.trim()}
                        onCancel={() => {
                            if (!pending) {
                                setCreateOpen(false);
                                setSlug("");
                                setName("");
                                setCritical(true);
                                setStaleAfterSeconds(90);
                                setError(null);
                            }
                        }}
                        onConfirm={() => {
                            void createService();
                        }}
                    >
                        <div className="gh-dialog-stack">
                            {error
                                ? <Banner variant="critical" title={error}/>
                                : null}
                            <div className="dialog-grid-2">
                                <FormControl disabled={pending}>
                                    <FormControl.Label>{t("slugLabel")}</FormControl.Label>
                                    <TextInput
                                        block
                                        value={slug}
                                        placeholder="auth"
                                        onChange={(event) => setSlug(event.target.value.toLowerCase())}
                                    />
                                    <FormControl.Caption>
                                        {t("slugCaption")}
                                    </FormControl.Caption>
                                </FormControl>
                                <FormControl disabled={pending}>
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
                            <FormControl disabled={pending}>
                                <FormControl.Label>{t("staleThresholdSecondsLabel")}</FormControl.Label>
                                <TextInput
                                    block
                                    type="number"
                                    min={10}
                                    value={String(staleAfterSeconds)}
                                    onChange={(event) => setStaleAfterSeconds(Number(event.target.value))}
                                />
                                <FormControl.Caption>
                                    {t("staleThresholdCaption")}
                                </FormControl.Caption>
                            </FormControl>
                            <div className="gh-dialog-option-list">
                                <DialogOptionRow
                                    title={t("criticalOptionTitle")}
                                    description={t("criticalOptionDesc")}
                                    checked={critical}
                                    disabled={pending}
                                    onChange={setCritical}
                                />
                            </div>
                        </div>
                    </FormDialog>
                )
                : null}

            {deleteTarget
                ? (
                    <ConfirmDialog
                        title={t("deleteServiceTitle")}
                        confirmLabel={tCommon("delete")}
                        pending={pending}
                        onCancel={() => {
                            if (!pending) {
                                setDeleteTarget(null);
                                setError(null);
                            }
                        }}
                        onConfirm={() => {
                            void deleteService();
                        }}
                    >
                        {error
                            ? <Banner variant="critical" title={error}/>
                            : null}
                        <div className="gh-dialog-summary">
                            <div className="gh-dialog-kv">
                                <span className="gh-dialog-kv-label">{t("serviceNameLabel")}</span>
                                <span className="gh-dialog-kv-value">{deleteTarget.name}</span>
                            </div>
                            <div className="gh-dialog-kv">
                                <span className="gh-dialog-kv-label">{t("serviceSlugLabel")}</span>
                                <span className="gh-dialog-kv-value">
                                    <code className="gh-code">{deleteTarget.slug}</code>
                                </span>
                            </div>
                        </div>
                        <Text>
                            {t("deleteServiceConfirmDesc")}
                        </Text>
                    </ConfirmDialog>
                )
                : null}
        </>
    );
}
