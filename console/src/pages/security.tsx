import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import {
    Dialog,
    DialogContent,
    DialogDescription,
    DialogFooter,
    DialogHeader,
    DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { toast } from "@/components/ui/toast";
import { usePageTitle } from "@/components/page";
import { ApiClientError, confirmAction, post } from "@/lib/api";
import { securityQuery } from "@/lib/data";
import { formatDateTime } from "@/lib/format";
import { useLocale, useTranslations } from "@/lib/i18n";
import { queryClient } from "@/lib/query";
import { useQuery } from "@tanstack/react-query";
import { CircleAlertIcon, KeyRoundIcon, MonitorSmartphoneIcon } from "lucide-react";
import { useState } from "react";

type SecuritySummary = {
    keys: Array<{
        id: string;
        label: string;
        createdAt: string;
        usedAt: string | null;
    }>;
    required: boolean;
    setupGithubId: string | null;
    sessions: Array<{
        id: string;
        current: boolean;
        userAgent: string | null;
        updatedAt: string;
        createdAt: string;
        expiresAt: string;
    }>;
};

const ENDPOINT = "/control/security";

function browserLabel(agent: string | null) {
    const value = agent ?? "";
    const browser = /Edg\//.test(value) ? "Edge" : /(Firefox|Chrome|Safari)\//.exec(value)?.[1];
    const os = /(Android|Windows|iPhone|iPad|Macintosh|Linux)/.exec(value)?.[1];
    return [browser, os === "Macintosh" ? "macOS" : os].filter(Boolean).join(" / ");
}

export function SecurityPage() {
    const t = useTranslations("Security");
    const tNav = useTranslations("Nav");
    const tCommon = useTranslations("Common");
    const locale = useLocale();
    const { data: summary, isPending } = useQuery(securityQuery);
    const [adding, setAdding] = useState(false);
    const [code, setCode] = useState("");
    const [label, setLabel] = useState("");
    const [pending, setPending] = useState(false);
    const [issue, setIssue] = useState<string | null>(null);
    const [logout, setLogout] = useState<string | null>(null);
    usePageTitle(tNav("accountSecurity"));

    if (isPending || !summary) {
        return <Skeleton className="h-40 w-full" />;
    }

    const data = summary as unknown as SecuritySummary;
    const first = data.keys.length === 0;
    const otherCount = data.sessions.filter((session) => !session.current).length;

    function resetAdd() {
        setAdding(false);
        setCode("");
        setLabel("");
        setIssue(null);
    }

    async function refresh() {
        await queryClient.invalidateQueries({ queryKey: ["security"] });
    }

    async function addPasskey() {
        if (pending) {
            return;
        }
        setPending(true);
        setIssue(null);
        try {
            const { startRegistration, browserSupportsWebAuthn } =
                await import("@simplewebauthn/browser");
            if (!browserSupportsWebAuthn()) {
                setIssue(t("unsupported"));
                return;
            }
            const { options } = await confirmAction<{
                options: {
                    publicKey: Parameters<typeof startRegistration>[0]["optionsJSON"];
                };
            }>(
                `${ENDPOINT}/register`,
                { label, code: first ? code : undefined },
                { action: "register", labels: [label] },
            );
            const response = await startRegistration({ optionsJSON: options.publicKey });
            await post(`${ENDPOINT}/finish`, { response, label });
            resetAdd();
            toast.add({ title: t("added"), type: "success" });
            await refresh();
        } catch (error) {
            setIssue(
                error instanceof DOMException
                    ? t("registrationFailed")
                    : error instanceof ApiClientError
                      ? error.message
                      : t("registrationFailed"),
            );
        } finally {
            setPending(false);
        }
    }

    async function removePasskey(id: string, keyLabel: string) {
        if (pending) {
            return;
        }
        setPending(true);
        try {
            await confirmAction(
                `${ENDPOINT}/remove`,
                { id },
                { action: "remove", labels: [keyLabel] },
            );
            toast.add({ title: t("removed"), type: "success" });
            await refresh();
        } catch (error) {
            toast.add({
                title: error instanceof ApiClientError ? error.message : t("changeFailed"),
                type: "error",
            });
        } finally {
            setPending(false);
        }
    }

    async function revokeSessions(target: string) {
        if (pending) {
            return;
        }
        setPending(true);
        try {
            await post(`${ENDPOINT}/revoke`, { id: target === "others" ? null : target });
            toast.add({ title: t("signedOut"), type: "success" });
            setLogout(null);
            await refresh();
        } catch (error) {
            toast.add({
                title: error instanceof ApiClientError ? error.message : t("changeFailed"),
                type: "error",
            });
        } finally {
            setPending(false);
        }
    }

    return (
        <div className="mx-auto max-w-3xl space-y-4">
            <h1 className="border-b pb-4 text-xl font-semibold tracking-tight">
                {tNav("accountSecurity")}
            </h1>

            <Card>
                <CardHeader className="flex flex-row items-center justify-between gap-3 border-b">
                    <CardTitle className="flex items-center gap-2 text-sm font-semibold">
                        <KeyRoundIcon className="size-4 text-muted-foreground" />
                        {t("passkeys")}
                    </CardTitle>
                    <Button
                        size="sm"
                        onClick={() => {
                            setIssue(null);
                            setAdding(true);
                        }}
                    >
                        {t("add")}
                    </Button>
                </CardHeader>
                <CardContent className="pt-4">
                    <p className="text-sm text-muted-foreground">
                        {t(first ? (data.required ? "required" : "setup") : "registered")}
                    </p>
                    {data.keys.length > 0 ? (
                        <ul className="mt-4 divide-y rounded-lg border">
                            {data.keys.map((key) => (
                                <li
                                    key={key.id}
                                    className="flex items-center justify-between gap-4 px-3 py-2.5"
                                >
                                    <div className="min-w-0">
                                        <p className="text-sm font-medium">{key.label}</p>
                                        <p className="text-xs text-muted-foreground">
                                            {key.usedAt
                                                ? t("lastUsed", {
                                                      time: formatDateTime(key.usedAt, locale),
                                                  })
                                                : t("registeredAt", {
                                                      time: formatDateTime(key.createdAt, locale),
                                                  })}
                                        </p>
                                    </div>
                                    {data.keys.length > 1 ? (
                                        <Button
                                            size="sm"
                                            variant="destructive"
                                            disabled={pending}
                                            onClick={() => void removePasskey(key.id, key.label)}
                                        >
                                            {t("remove")}
                                        </Button>
                                    ) : null}
                                </li>
                            ))}
                        </ul>
                    ) : null}
                </CardContent>
            </Card>

            <Card>
                <CardHeader className="flex flex-row items-center justify-between gap-3 border-b">
                    <CardTitle className="flex items-center gap-2 text-sm font-semibold">
                        <MonitorSmartphoneIcon className="size-4 text-muted-foreground" />
                        {t("sessions")}
                    </CardTitle>
                    {otherCount > 0 ? (
                        <Button
                            size="sm"
                            variant="outline"
                            disabled={pending}
                            onClick={() => setLogout("others")}
                        >
                            {t("logoutOthers")}
                        </Button>
                    ) : null}
                </CardHeader>
                <CardContent className="pt-4">
                    {data.sessions.length === 0 ? (
                        <p className="text-sm text-muted-foreground">{t("noSessions")}</p>
                    ) : (
                        <ul className="divide-y rounded-lg border">
                            {data.sessions.map((session) => (
                                <li
                                    key={session.id}
                                    className="flex items-center justify-between gap-4 px-3 py-2.5"
                                >
                                    <div className="min-w-0">
                                        <p className="flex flex-wrap items-center gap-2 text-sm font-medium">
                                            {browserLabel(session.userAgent) || t("browser")}
                                            {session.current ? (
                                                <Badge variant="outline">{t("current")}</Badge>
                                            ) : null}
                                        </p>
                                        <p className="mt-1 text-xs text-muted-foreground">
                                            {t("activity", {
                                                since: formatDateTime(session.createdAt, locale),
                                                updated: formatDateTime(session.updatedAt, locale),
                                            })}
                                        </p>
                                    </div>
                                    {!session.current ? (
                                        <Button
                                            size="sm"
                                            variant="outline"
                                            disabled={pending}
                                            onClick={() => setLogout(session.id)}
                                        >
                                            {t("logout")}
                                        </Button>
                                    ) : null}
                                </li>
                            ))}
                        </ul>
                    )}
                </CardContent>
            </Card>

            <Dialog
                open={adding}
                onOpenChange={(open) => {
                    if (!open && !pending) {
                        resetAdd();
                    }
                }}
            >
                <DialogContent className="sm:max-w-md">
                    <DialogHeader>
                        <DialogTitle>{t("add")}</DialogTitle>
                        <DialogDescription>{t("setup")}</DialogDescription>
                    </DialogHeader>
                    <div className="space-y-4">
                        {issue ? (
                            <Alert variant="destructive">
                                <CircleAlertIcon />
                                <AlertTitle>{t("registrationFailed")}</AlertTitle>
                                <AlertDescription>{issue}</AlertDescription>
                            </Alert>
                        ) : null}
                        {first ? (
                            <div className="space-y-2">
                                <Label htmlFor="passkey-code">{t("code")}</Label>
                                <Input
                                    id="passkey-code"
                                    type="password"
                                    autoComplete="off"
                                    maxLength={80}
                                    value={code}
                                    disabled={pending}
                                    onChange={(event) => setCode(event.target.value)}
                                />
                                <p className="text-xs text-muted-foreground">{t("codeHint")}</p>
                                {data.setupGithubId ? (
                                    <code className="block rounded bg-muted px-2 py-1 text-xs">
                                        apiv3ctl enroll {data.setupGithubId}
                                    </code>
                                ) : null}
                            </div>
                        ) : null}
                        <div className="space-y-2">
                            <Label htmlFor="passkey-label">{t("label")}</Label>
                            <Input
                                id="passkey-label"
                                maxLength={60}
                                placeholder={t("labelPlaceholder")}
                                value={label}
                                disabled={pending}
                                onChange={(event) => setLabel(event.target.value)}
                            />
                        </div>
                    </div>
                    <DialogFooter>
                        <Button
                            variant="outline"
                            disabled={pending}
                            onClick={resetAdd}
                        >
                            {tCommon("cancel")}
                        </Button>
                        <Button
                            disabled={pending || !label.trim() || (first && !code.trim())}
                            onClick={() => void addPasskey()}
                        >
                            {t("continue")}
                        </Button>
                    </DialogFooter>
                </DialogContent>
            </Dialog>

            <Dialog
                open={logout !== null}
                onOpenChange={(open) => {
                    if (!open && !pending) {
                        setLogout(null);
                    }
                }}
            >
                <DialogContent className="sm:max-w-md">
                    <DialogHeader>
                        <DialogTitle>
                            {logout === "others" ? t("logoutOthers") : t("logout")}
                        </DialogTitle>
                        <DialogDescription>{t("logoutHint")}</DialogDescription>
                    </DialogHeader>
                    <DialogFooter>
                        <Button
                            variant="outline"
                            disabled={pending}
                            onClick={() => setLogout(null)}
                        >
                            {tCommon("cancel")}
                        </Button>
                        <Button
                            disabled={pending}
                            onClick={() => logout && void revokeSessions(logout)}
                        >
                            {t("logout")}
                        </Button>
                    </DialogFooter>
                </DialogContent>
            </Dialog>
        </div>
    );
}
