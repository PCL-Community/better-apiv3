"use client";

import { ConfirmDialog } from "@/components/admin/confirm-dialog";
import { ApiClientError, type ConfirmationRequest, onConfirmation } from "@/lib/api";
import { isOrgRole } from "@/modules/access/roles";
import { useTranslations } from "next-intl";
import { useEffect, useRef, useState } from "react";

type Prompt = {
    request: ConfirmationRequest;
    resolve: (proof: string) => void;
    reject: (e: Error) => void;
};

function cancelled() {
    return new ApiClientError(428, "CONFIRM_CANCELLED", "Confirmation cancelled");
}

export function ConfirmAction() {
    const t = useTranslations("Security");
    const roles = useTranslations("Roles");
    const [prompt, setPrompt] = useState<Prompt>();
    const [pending, setPending] = useState(false);
    const active = useRef<Prompt | undefined>(undefined);

    useEffect(() => {
        const unsubscribe = onConfirmation(
            (request) =>
                new Promise((resolve, reject) => {
                    if (active.current) {
                        return reject(cancelled());
                    }
                    const prompt = { request, resolve, reject };
                    active.current = prompt;
                    setPrompt(prompt);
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
    const { request } = prompt;

    function display(field: string, value: string) {
        if (field === "role" && isOrgRole(value)) {
            return roles(value);
        }
        if (field === "status") {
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
        try {
            const { startAuthentication, bufferToBase64URLString } =
                await import("@simplewebauthn/browser");
            const proof = await startAuthentication({ optionsJSON: current.request.options });
            current.resolve(
                bufferToBase64URLString(new TextEncoder().encode(JSON.stringify(proof)).buffer),
            );
        } catch {
            current.reject(cancelled());
        } finally {
            close();
        }
    }

    return (
        <ConfirmDialog
            title={t("confirmTitle")}
            confirmLabel={t("confirm")}
            confirmButtonType="primary"
            width="medium"
            pending={pending}
            onCancel={() => {
                if (!pending) {
                    prompt.reject(cancelled());
                    close();
                }
            }}
            onConfirm={() => void authenticate(prompt)}
        >
            <strong>{t(`actions.${request.action}`)}</strong>
            {request.labels.length > 0 && <div>{request.labels.join(" / ")}</div>}
            <dl
                style={{
                    display: "grid",
                    gridTemplateColumns: "auto 1fr",
                    gap: "6px 20px",
                    marginBlock: "12px",
                    overflowWrap: "anywhere",
                }}
            >
                {request.changes.map(({ field, before, after }, i) => (
                    <div
                        key={field + i}
                        style={{ display: "contents" }}
                    >
                        <dt style={{ color: "var(--fgColor-muted)" }}>{t(`fields.${field}`)}</dt>
                        <dd style={{ margin: 0 }}>
                            {before && <del>{display(field, before)}</del>}
                            {before && after && " → "}
                            {after && display(field, after)}
                        </dd>
                    </div>
                ))}
            </dl>
            {t("confirmHint")}
        </ConfirmDialog>
    );
}
