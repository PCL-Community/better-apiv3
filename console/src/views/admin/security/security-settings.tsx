"use client";

import { ConfirmDialog } from "@/components/admin/confirm-dialog";
import { useFlash } from "@/components/admin/flash";
import { FormDialog } from "@/components/admin/form-dialog";
import { localizeApiError } from "@/i18n/errors";
import { actionSignal, post, confirmAction, notifySecurityChange } from "@/lib/api";
import { demo } from "@/lib/browser-settings";
import { formatDateTime } from "@/lib/format";
import type { securitySummary } from "@/client/accounts";
import { DeviceDesktopIcon, KeyIcon } from "@primer/octicons-react";
import { Banner, Button, FormControl, Label, TextInput } from "@primer/react";
import type { PublicKeyCredentialCreationOptionsJSON } from "@simplewebauthn/browser";
import { useLocale, useTranslations } from "next-intl";
import { useRouter } from "@/client/navigation";
import { useState } from "react";

type Summary = Awaited<ReturnType<typeof securitySummary>>;

const endpoint = "/control/security";

function browser(agent: string | null) {
    const ua = agent ?? "";
    const browser = /Edg\//.test(ua) ? "Edge" : /(Firefox|Chrome|Safari)\//.exec(ua)?.[1];
    const os = /(Android|Windows|iPhone|iPad|Macintosh|Linux)/.exec(ua)?.[1];
    return [browser, os === "Macintosh" ? "macOS" : os].filter(Boolean).join(" / ");
}

export function SecuritySettings({ summary }: { summary: Summary }) {
    const t = useTranslations("Security");
    const errors = useTranslations("ApiErrors");
    const locale = useLocale();
    const router = useRouter();
    const { showFlash } = useFlash();
    const [pending, setPending] = useState(false);
    const [adding, setAdding] = useState(false);
    const [code, setCode] = useState("");
    const [label, setLabel] = useState("");
    const [issue, setIssue] = useState("");
    const [logout, setLogout] = useState<string>();
    const first = summary.keys.length === 0;
    const otherCount = summary.sessions.filter((s) => !s.current).length;

    async function add() {
        if (pending) {
            return;
        }
        setPending(true);
        setIssue("");
        try {
            const signal = actionSignal();
            const { startRegistration, browserSupportsWebAuthn, WebAuthnAbortService } =
                await import("@simplewebauthn/browser");
            if (!browserSupportsWebAuthn()) {
                return setIssue(t("unsupported"));
            }

            const { options } = await confirmAction<{
                options: { publicKey: PublicKeyCredentialCreationOptionsJSON };
            }>(
                `${endpoint}/register`,
                { label, code: first ? code : undefined },
                { action: "register", labels: [label] },
                signal,
            );

            signal.throwIfAborted();
            const cancel = () => WebAuthnAbortService.cancelCeremony();
            signal.addEventListener("abort", cancel, { once: true });
            const response = await startRegistration({ optionsJSON: options.publicKey }).finally(
                () => signal.removeEventListener("abort", cancel),
            );

            signal.throwIfAborted();
            await post(`${endpoint}/finish`, { response, label });
            notifySecurityChange();
            signal.throwIfAborted();

            setAdding(false);
            setCode("");
            setLabel("");
            showFlash(t("added"), "success");
            router.refresh();
        } catch (error) {
            setIssue(
                error instanceof DOMException
                    ? t("registrationFailed")
                    : localizeApiError(error, errors, t("registrationFailed")),
            );
        } finally {
            setPending(false);
        }
    }

    async function remove(kind: "session" | "passkey", id: string, success: string) {
        if (pending) {
            return;
        }
        setPending(true);
        try {
            if (kind === "passkey") {
                await confirmAction(
                    `${endpoint}/remove`,
                    { id },
                    {
                        action: "remove",
                        labels: [summary.keys.find((k) => k.id === id)?.label ?? id],
                    },
                );
            } else {
                await post(`${endpoint}/revoke`, { id: id === "others" ? null : id });
                notifySecurityChange();
            }

            showFlash(success, "success");
            router.refresh();
        } catch (error) {
            showFlash(localizeApiError(error, errors, t("changeFailed")), "danger");
        } finally {
            setPending(false);
            setLogout(undefined);
        }
    }

    return (
        <div
            className="gh-settings-stack"
            style={{ maxWidth: 880 }}
        >
            <section className="gh-box">
                <header className="gh-box-header">
                    <h2
                        className="gh-box-title"
                        style={{ margin: 0 }}
                    >
                        <KeyIcon />
                        {t("passkeys")}
                    </h2>
                    <Button
                        size="small"
                        disabled={pending}
                        onClick={() => {
                            setIssue("");
                            setAdding(true);
                        }}
                    >
                        {t("add")}
                    </Button>
                </header>
                <div className="gh-box-body">
                    <div>{t(first ? (summary.required ? "required" : "setup") : "registered")}</div>
                </div>
                {!first && (
                    <div className="gh-box-list">
                        {summary.keys.map((key) => (
                            <div
                                className="gh-box-row"
                                key={key.id}
                            >
                                <div style={{ minWidth: 0, overflowWrap: "anywhere" }}>
                                    <strong>{key.label}</strong>
                                    <div style={{ fontSize: 12, color: "var(--fgColor-muted)" }}>
                                        {key.usedAt
                                            ? t("lastUsed", {
                                                  time: formatDateTime(key.usedAt, locale),
                                              })
                                            : t("registeredAt", {
                                                  time: formatDateTime(key.createdAt, locale),
                                              })}
                                    </div>
                                </div>
                                {summary.keys.length > 1 && (
                                    <Button
                                        size="small"
                                        variant="danger"
                                        disabled={pending}
                                        onClick={() => void remove("passkey", key.id, t("removed"))}
                                    >
                                        {t("remove")}
                                    </Button>
                                )}
                            </div>
                        ))}
                    </div>
                )}
            </section>
            <section className="gh-box">
                <header className="gh-box-header">
                    <h2
                        className="gh-box-title"
                        style={{ margin: 0 }}
                    >
                        <DeviceDesktopIcon />
                        {t("sessions")}
                    </h2>
                    {otherCount > 0 && (
                        <Button
                            size="small"
                            disabled={pending}
                            onClick={() => setLogout("others")}
                        >
                            {t("logoutOthers")}
                        </Button>
                    )}
                </header>
                <div className="gh-box-list">
                    {summary.sessions.length === 0 && (
                        <div className="gh-box-row">{t("noSessions")}</div>
                    )}
                    {summary.sessions.map((s) => (
                        <div
                            className="gh-box-row"
                            key={s.id}
                        >
                            <div>
                                <strong>{browser(s.userAgent) || t("browser")}</strong>
                                {s.current && (
                                    <>
                                        {" "}
                                        <Label variant="success">{t("current")}</Label>
                                    </>
                                )}
                                <div style={{ fontSize: 12, color: "var(--fgColor-muted)" }}>
                                    {t("activity", {
                                        since: formatDateTime(s.createdAt, locale),
                                        updated: formatDateTime(s.updatedAt, locale),
                                    })}
                                </div>
                            </div>
                            {!s.current && (
                                <Button
                                    size="small"
                                    disabled={pending}
                                    onClick={() => setLogout(s.id)}
                                >
                                    {t("logout")}
                                </Button>
                            )}
                        </div>
                    ))}
                </div>
            </section>
            {adding && (
                <FormDialog
                    title={t("add")}
                    confirmLabel={t("continue")}
                    pending={pending}
                    width="medium"
                    onCancel={() => {
                        if (!pending) {
                            setCode("");
                            setLabel("");
                            setAdding(false);
                        }
                    }}
                    confirmDisabled={!label.trim() || (first && !code.trim())}
                    onConfirm={() => void add()}
                >
                    <div style={{ display: "grid", gap: 16 }}>
                        {issue && (
                            <Banner
                                variant="critical"
                                title={issue}
                            />
                        )}
                        {first && (
                            <FormControl disabled={pending}>
                                <FormControl.Label>{t("code")}</FormControl.Label>
                                <TextInput
                                    type="password"
                                    autoComplete="off"
                                    block
                                    value={code}
                                    maxLength={80}
                                    onChange={(e) => setCode(e.target.value)}
                                />
                                <FormControl.Caption>
                                    {t(demo ? "demoCodeHint" : "codeHint")}
                                </FormControl.Caption>
                                {(demo || summary.setupGithubId) && (
                                    <code className="gh-code">
                                        {demo
                                            ? "bun run demo --enroll"
                                            : `apiv3ctl enroll ${summary.setupGithubId}`}
                                    </code>
                                )}
                            </FormControl>
                        )}
                        <FormControl disabled={pending}>
                            <FormControl.Label>{t("label")}</FormControl.Label>
                            <TextInput
                                block
                                maxLength={60}
                                value={label}
                                onChange={(e) => setLabel(e.target.value)}
                                placeholder={t("labelPlaceholder")}
                            />
                        </FormControl>
                    </div>
                </FormDialog>
            )}
            {logout && (
                <ConfirmDialog
                    title={logout === "others" ? t("logoutOthers") : t("logout")}
                    confirmLabel={t("logout")}
                    pending={pending}
                    width="medium"
                    onCancel={() => !pending && setLogout(undefined)}
                    onConfirm={() => void remove("session", logout, t("signedOut"))}
                >
                    {t("logoutHint")}
                </ConfirmDialog>
            )}
        </div>
    );
}
