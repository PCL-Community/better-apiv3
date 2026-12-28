"use client";

import { useEffect, useRef, useState } from "react";

export function useFormError<Field extends string>() {
    const formRef = useRef<HTMLDivElement>(null);
    const [issue, setIssue] = useState<{ field?: Field; message: string } | null>(null);

    useEffect(() => {
        if (!issue) {
            return;
        }
        const selector = issue.field ? `[name="${issue.field}"]` : "[role=alert]";
        const target = formRef.current?.querySelector<HTMLElement>(selector);
        target?.focus({ preventScroll: true });
        target?.scrollIntoView({ block: "center" });
        const messageId = target?.getAttribute("aria-describedby");
        const message = messageId && document.getElementById(messageId);
        const bar = formRef.current?.querySelector(".gh-editor-bar");
        if (message && bar) {
            const offset =
                message.getBoundingClientRect().top - bar.getBoundingClientRect().bottom - 12;
            if (offset < 0) {
                window.scrollBy({ top: offset, behavior: "instant" });
            }
        }
    }, [issue]);

    function setError(message: string | null, field?: Field) {
        setIssue(message ? { field, message } : null);
    }

    function fieldError(field: Field) {
        return issue?.field === field ? issue.message : null;
    }

    function clearFieldError(field: Field) {
        if (issue?.field === field) {
            setIssue(null);
        }
    }

    const error = issue?.field ? null : issue?.message;
    return { formRef, error, fieldError, clearFieldError, setError };
}
