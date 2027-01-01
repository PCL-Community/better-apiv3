import { queryOptions } from "@tanstack/react-query";

import { apiFetch, post } from "@/api/client";
import type { Payload, ResultOf } from "@/api/contract";
import { ApiClientError } from "@/api/errors";
import { notFound } from "@/app/navigation";
import { projectKey, writeOutcomeUnknown } from "@/app/query-client";
import type { ProjectScope } from "@/features/projects/queries";

import type { Draft } from "./model";

async function readDraft(scope: ProjectScope, id: string, signal: AbortSignal) {
    const draft = await apiFetch<Draft>(`/control/projects/${scope.projectId}/drafts/${id}`, {
        signal,
    });
    if (
        !draft
        || draft.id !== id.toLowerCase()
        || !Number.isSafeInteger(draft.revision)
        || draft.revision < 1
        || typeof draft.channelId !== "string"
        || typeof draft.version !== "string"
        || (draft.versionCode !== null && !Number.isSafeInteger(draft.versionCode))
        || !Array.isArray(draft.locales)
        || !draft.locales.every((locale) => typeof locale === "string")
        || !draft.translations
        || typeof draft.translations !== "object"
        || Array.isArray(draft.translations)
        || !Object.values(draft.translations).every((value) => typeof value === "string")
    ) {
        throw new ApiClientError(0, "REQUEST_FAILED", "Unexpected draft response");
    }
    return draft;
}

export function releaseDraft(scope: ProjectScope, id: string) {
    return queryOptions({
        queryKey: [...projectKey(scope), "drafts", id],
        queryFn: async ({ signal }) => {
            try {
                return await readDraft(scope, id, signal);
            } catch (e) {
                if (e instanceof ApiClientError && e.code === "DRAFT_STALE") {
                    notFound();
                }
                throw e;
            }
        },
        staleTime: 0,
    });
}

function matchesSave(draft: Draft, stored: Draft) {
    return (
        stored.id === draft.id
        && stored.revision === draft.revision + 1
        && stored.channelId === draft.channelId
        && stored.version === draft.version
        && stored.versionCode === draft.versionCode
        && stored.locales.length === draft.locales.length
        && stored.locales.every((locale, i) => locale === draft.locales[i])
        && Object.keys(stored.translations).length === Object.keys(draft.translations).length
        && Object.entries(draft.translations).every(
            ([locale, text]) => stored.translations[locale] === text,
        )
    );
}

export async function saveDraft(scope: ProjectScope, draft: Draft, signal: AbortSignal) {
    signal.throwIfAborted();

    try {
        const result = await post<ResultOf<"editDraft">>(
            `/control/projects/${scope.projectId}/drafts`,
            { kind: "save", draft } satisfies Payload<"editDraft">,
        );
        if (result?.id !== draft.id || result.revision !== draft.revision + 1) {
            throw new ApiClientError(0, "REQUEST_FAILED", "Unexpected draft response");
        }
        return result;
    } catch (error) {
        if (signal.aborted || !writeOutcomeUnknown(error)) {
            throw error;
        }

        const stored = await readDraft(scope, draft.id, signal).catch((readError: unknown) => {
            if (
                signal.aborted
                || (readError instanceof ApiClientError && [401, 403].includes(readError.status))
            ) {
                throw readError;
            }
            throw error;
        });

        if (stored.revision === draft.revision) {
            throw error;
        }
        if (!matchesSave(draft, stored)) {
            throw new ApiClientError(409, "DRAFT_STALE", "Draft changed");
        }
        return { id: stored.id, revision: stored.revision };
    }
}
