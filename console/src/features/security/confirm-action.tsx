import type { AuthenticationResponseJSON } from "@simplewebauthn/browser";
import { useEffect, useRef, useState } from "react";
import { useTranslations } from "use-intl";

import { ApiClientError } from "@/api/errors";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { isOrgRole } from "@/features/organizations/roles";

import { onConfirmation, type ConfirmationRequest } from "./confirmation";

type Prompt = {
    request: ConfirmationRequest;
    resolve: (proof: AuthenticationResponseJSON) => void;
    cancel: () => void;
    stopAuthentication?: () => void;
};

function cancelled() {
    return new ApiClientError(428, "CONFIRM_CANCELLED", "Confirmation cancelled");
}

export function ConfirmAction({ organization }: { organization?: string }) {
    const t = useTranslations("Security");
    const roles = useTranslations("Roles");
    const [prompt, setPrompt] = useState<Prompt>();
    const [pending, setPending] = useState(false);
    const active = useRef<Prompt | undefined>(undefined);

    useEffect(() => {
        const unsubscribe = onConfirmation(
            (request) =>
                new Promise((resolve, reject) => {
                    if (active.current || request.signal.aborted) {
                        return reject(cancelled());
                    }

                    const close = () => {
                        request.signal.removeEventListener("abort", prompt.cancel);
                        active.current = undefined;
                        setPending(false);
                        setPrompt(undefined);
                    };
                    const prompt: Prompt = {
                        request,
                        resolve(proof) {
                            if (active.current === prompt) {
                                close();
                                resolve(proof);
                            }
                        },
                        cancel() {
                            if (active.current === prompt) {
                                prompt.stopAuthentication?.();
                                close();
                                reject(cancelled());
                            }
                        },
                    };
                    active.current = prompt;
                    request.signal.addEventListener("abort", prompt.cancel, { once: true });
                    setPrompt(prompt);
                }),
        );
        return () => {
            active.current?.cancel();
            unsubscribe();
        };
    }, []);

    if (!prompt) {
        return null;
    }
    const { request } = prompt;
    const { sudoTimeoutMinutes } = request;

    function display(field: string, value: string) {
        if (field === "role" && isOrgRole(value)) {
            return roles(value);
        }
        if (
            ["status", "github", "prerelease", "sparkle", "mirrors", "rpmSignatures"].includes(
                field,
            )
        ) {
            if (value === "true") {
                return t("enabled");
            }
            if (value === "false") {
                return t("disabled");
            }
            if (value === "active" || value === "retired" || value === "revoked") {
                return t(value);
            }
        }
        return value;
    }

    async function authenticate(current: Prompt) {
        if (pending || active.current !== current) {
            return;
        }
        setPending(true);

        try {
            const { startAuthentication, WebAuthnAbortService } =
                await import("@simplewebauthn/browser");
            if (active.current !== current) {
                return;
            }
            current.stopAuthentication = () => WebAuthnAbortService.cancelCeremony();
            const proof = await startAuthentication({ optionsJSON: current.request.options });
            current.resolve(proof);
        } catch {
            current.cancel();
        }
    }

    const labels =
        organization && request.labels[0] !== organization
            ? [organization, ...request.labels]
            : request.labels;

    return (
        <ConfirmDialog
            title={t(sudoTimeoutMinutes ? "sudoTitle" : "confirmTitle")}
            confirmLabel={t("confirm")}
            confirmButtonType="primary"
            width="medium"
            pending={pending}
            onCancel={() => {
                if (!pending) {
                    prompt.cancel();
                }
            }}
            onConfirm={() => void authenticate(prompt)}
        >
            <div style={{ overflowWrap: "anywhere" }}>
                <strong>{t(`actions.${request.action}`)}</strong>
                {labels.length > 0 && <div>{labels.join(" / ")}</div>}
            </div>
            {request.changes.length > 0 && (
                <dl className="gh-confirm-changes">
                    {request.changes.map(({ field, before, after }, i) => (
                        <div key={field + i}>
                            <dt>{t(`fields.${field}`)}</dt>
                            <dd>
                                {before && <del>{display(field, before)}</del>}
                                {before && " → "}
                                {after ? display(field, after) : t("cleared")}
                            </dd>
                        </div>
                    ))}
                </dl>
            )}
            <div className="gh-muted">
                {sudoTimeoutMinutes
                    ? t("sudoHint", { minutes: sudoTimeoutMinutes })
                    : t("confirmHint")}
            </div>
        </ConfirmDialog>
    );
}
