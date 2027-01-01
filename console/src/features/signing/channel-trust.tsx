import { Banner, Button, FormControl, Link, TextInput } from "@primer/react";
import { useMutation } from "@tanstack/react-query";
import { useState } from "react";
import { useLocale, useTranslations } from "use-intl";

import type { Payload } from "@/api/contract";
import { invalidateProject, refreshAfterWrite } from "@/app/query-client";
import { actionSignal } from "@/app/session-events";
import { useFlash } from "@/components/flash";
import { FormDialog } from "@/components/form-dialog";
import ConsoleLink from "@/components/router-link";
import { ExportDialog } from "@/features/releases/release-dialogs";
import type { settingsFor } from "@/features/releases/settings";
import { confirmAction } from "@/features/security/confirmation";
import { localizeApiError } from "@/i18n/errors";
import { formatDateTime } from "@/lib/format";

type Props = Pick<Awaited<ReturnType<typeof settingsFor>>, "delegation" | "policies"> & {
    project: string;
    projectId: string;
    orgId: string;
};

export function ChannelTrust({ project, projectId, orgId, delegation, policies }: Props) {
    const t = useTranslations("Automation");
    const errors = useTranslations("ApiErrors");
    const locale = useLocale();
    const { showFlash } = useFlash();

    const [action, setAction] = useState<"export" | "register" | null>(null);
    const [file, setFile] = useState<File>();
    const [pins, setPins] = useState(["", ""]);
    const [error, setError] = useState("");
    const [pending, setPending] = useState(false);
    const fingerprints = delegation?.fingerprints ?? pins;
    const stale = delegation?.staleSparkleChannels ?? [];

    function close() {
        if (pending) {
            return;
        }
        setAction(null);
        setFile(undefined);
        setPins(["", ""]);
        setError("");
    }

    const upload = useMutation({
        mutationFn: async (file: File) => {
            const signal = actionSignal();
            const bundle = JSON.parse(await file.text());

            await confirmAction<"editReleaseSettings">(
                `/control/projects/${projectId}/release-settings`,
                {
                    edit: { kind: "delegation", registration: { bundle, fingerprints } },
                } satisfies Payload<"editReleaseSettings">,
                { action: "delegation", labels: [project, ...fingerprints] },
                signal,
            );
        },
        onSettled: refreshAfterWrite(() =>
            invalidateProject({ orgId, projectId }, "release-settings", "overview", "summary"),
        ),
    });

    async function register() {
        if (!file || pending) {
            return;
        }
        if (file.size > 500 * 1024) {
            setError(t("invalidBundle"));
            return;
        }
        setPending(true);
        try {
            await upload.mutateAsync(file);
            close();
            showFlash(t("registered"), "success");
        } catch (e) {
            setError(localizeApiError(e, errors, t("invalidBundle")));
        } finally {
            setPending(false);
        }
    }

    return (
        <div className="gh-box gh-box-list">
            <div className="gh-box-row gh-list-row">
                <div className="gh-row-content">
                    <strong>{t("channelTrust")}</strong>
                    <span className="gh-muted">
                        {delegation
                            ? t("trustStatus", {
                                  revision: delegation.revision,
                                  expiry: formatDateTime(delegation.expiresAt, locale),
                              })
                            : t("trustStart")}
                    </span>
                </div>
                <div className="gh-row-actions">
                    <Button
                        disabled={stale.length > 0}
                        onClick={() => setAction("export")}
                    >
                        {t("exportAction")}
                    </Button>
                    <Button
                        disabled={stale.length > 0}
                        onClick={() => setAction("register")}
                    >
                        {t("register")}
                    </Button>
                </div>
            </div>
            {stale.length > 0 && (
                <div className="gh-box-row">
                    <Banner
                        variant="warning"
                        title={t("sparkleKeysChanged")}
                    >
                        <div className="gh-row-actions">
                            {stale.map(({ id, name }) => (
                                <Link
                                    as={ConsoleLink}
                                    key={id}
                                    href={`/admin/organizations/${orgId}/projects/${projectId}/channels/${id}?tab=settings#signing`}
                                >
                                    {name}
                                </Link>
                            ))}
                        </div>
                    </Banner>
                </div>
            )}
            {action === "export" && (
                <ExportDialog
                    policies={policies}
                    project={project}
                    projectId={projectId}
                    onClose={close}
                />
            )}
            {action === "register" && (
                <FormDialog
                    title={t("register")}
                    onCancel={close}
                    onConfirm={() => void register()}
                    confirmLabel={t("verifyRegister")}
                    pending={pending}
                    confirmDisabled={!file || fingerprints.some((v) => !/^[0-9a-f]{64}$/.test(v))}
                >
                    <div className="gh-dialog-stack">
                        {error && (
                            <Banner
                                title={error}
                                variant="critical"
                            />
                        )}
                        <p>{t(delegation ? "trustRenew" : "trustPin")}</p>
                        {!delegation
                            && ["ML-DSA-87", "RSA-4096"].map((scheme, i) => (
                                <FormControl
                                    key={scheme}
                                    required
                                >
                                    <FormControl.Label>
                                        {t("rootDigest", { scheme })}
                                    </FormControl.Label>
                                    <TextInput
                                        block
                                        value={pins[i]}
                                        onChange={(e) => {
                                            const value = e.target.value.trim().toLowerCase();
                                            setPins((old) =>
                                                old.map((v, j) => (i === j ? value : v)),
                                            );
                                        }}
                                    />
                                </FormControl>
                            ))}
                        <FormControl required>
                            <FormControl.Label>{t("signedBundle")}</FormControl.Label>
                            <input
                                type="file"
                                accept=".json,application/json"
                                onChange={(e) => setFile(e.target.files?.[0])}
                            />
                        </FormControl>
                    </div>
                </FormDialog>
            )}
        </div>
    );
}
