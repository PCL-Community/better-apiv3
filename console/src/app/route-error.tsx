import { useRouter, type ErrorComponentProps } from "@tanstack/react-router";

import { ApiClientError } from "@/api/errors";

import GlobalError from "./error-page";
import NotFound from "./not-found";
import { cancelConfirmations } from "./session-events";

import { useCursorRecovery } from "./use-cursor-recovery";

export function Failure({ error }: ErrorComponentProps) {
    const router = useRouter();
    if (useCursorRecovery({ error })) {
        return null;
    }
    if (error instanceof ApiClientError) {
        if (error.status === 401) {
            return null;
        }
        if ([400, 403, 404].includes(error.status)) {
            return <NotFound />;
        }
    }

    return (
        <GlobalError
            error={error instanceof Error ? error : new Error("Page load failed")}
            reset={() => {
                cancelConfirmations();
                void router.invalidate({ sync: true });
            }}
        />
    );
}
