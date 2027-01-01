import { Button } from "@/components/ui/button";
import {
    Dialog,
    DialogContent,
    DialogDescription,
    DialogFooter,
    DialogHeader,
    DialogTitle,
} from "@/components/ui/dialog";
import { ApiClientError, onConfirmation, type ConfirmationRequest } from "@/lib/api";
import type { AuthenticationResponseJSON } from "@simplewebauthn/browser";
import { useEffect, useRef, useState } from "react";
import { useTranslations } from "@/lib/i18n";

type Prompt = {
    request: ConfirmationRequest;
    resolve: (proof: AuthenticationResponseJSON) => void;
    reject: (error: Error) => void;
};

function cancelled() {
    return new ApiClientError(428, "CONFIRM_CANCELLED", "Confirmation cancelled");
}

const ROLE_VALUES = new Set(["viewer", "editor", "maintainer", "owner"]);

export function ConfirmAction() {
    const t = useTranslations("Security");
    const tCommon = useTranslations("Common");
    const tRoles = useTranslations("Roles");
    const [prompt, setPrompt] = useState<Prompt>();
    const [pending, setPending] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const active = useRef<Prompt | undefined>(undefined);

    useEffect(() => {
        const unsubscribe = onConfirmation(
            (request) =>
                new Promise((resolve, reject) => {
                    if (active.current) {
                        reject(cancelled());
                        return;
                    }
                    const next = { request, resolve, reject };
                    active.current = next;
                    setError(null);
                    setPrompt(next);
                }),
        );
        return () => {
            active.current?.reject(cancelled());
            active.current = undefined;
            unsubscribe();
        };
    }, []);

    if (!prompt) {
        return null;
    }

    function display(field: string, value: string) {
        if (field === "role" && ROLE_VALUES.has(value)) {
            return tRoles(value);
        }
        if (field === "status") {
            if (value === "true" || value === "active") {
                return t("enabled");
            }
            if (value === "false" || value === "disabled") {
                return t("disabled");
            }
        }
        return value;
    }

    function close() {
        active.current = undefined;
        setPending(false);
        setPrompt(undefined);
    }

    async function authenticate(current: Prompt) {
        if (pending) {
            return;
        }
        setPending(true);
        setError(null);
        try {
            const { startAuthentication } = await import("@simplewebauthn/browser");
            const proof = await startAuthentication({ optionsJSON: current.request.options });
            current.resolve(proof);
            close();
        } catch {
            current.reject(cancelled());
            setError(t("registrationFailed"));
            setPending(false);
        }
    }

    function cancel() {
        if (pending) {
            return;
        }
        prompt?.reject(cancelled());
        close();
    }

    return (
        <Dialog
            open
            onOpenChange={(open) => {
                if (!open) {
                    cancel();
                }
            }}
        >
            <DialogContent className="sm:max-w-md">
                <DialogHeader>
                    <DialogTitle>{t("confirmTitle")}</DialogTitle>
                    <DialogDescription>{t(`actions.${prompt.request.action}`)}</DialogDescription>
                </DialogHeader>
                <div className="space-y-3 text-sm">
                    {prompt.request.labels.length > 0 ? (
                        <p className="text-muted-foreground">{prompt.request.labels.join(" / ")}</p>
                    ) : null}
                    {prompt.request.changes.length > 0 ? (
                        <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5">
                            {prompt.request.changes.map((change, index) => (
                                <div
                                    key={`${change.field}-${index}`}
                                    className="contents"
                                >
                                    <dt className="text-muted-foreground">
                                        {t(`fields.${change.field}`)}
                                    </dt>
                                    <dd>
                                        {change.before ? (
                                            <del>{display(change.field, change.before)}</del>
                                        ) : null}
                                        {change.before && change.after ? " → " : null}
                                        {change.after ? display(change.field, change.after) : null}
                                    </dd>
                                </div>
                            ))}
                        </dl>
                    ) : null}
                    <p className="text-muted-foreground">{t("confirmHint")}</p>
                    {error ? <p className="text-destructive">{error}</p> : null}
                </div>
                <DialogFooter>
                    <Button
                        variant="outline"
                        disabled={pending}
                        onClick={cancel}
                    >
                        {tCommon("cancel")}
                    </Button>
                    <Button
                        disabled={pending}
                        onClick={() => void authenticate(prompt)}
                    >
                        {t("confirm")}
                    </Button>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
}
