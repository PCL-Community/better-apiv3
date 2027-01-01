import { queryOptions, useMutation, useSuspenseQuery } from "@tanstack/react-query";
import { useState } from "react";

import { apiFetch } from "@/api/client";
import { queryString, type QueryOf, type Payload, type ResultOf } from "@/api/contract";
import { ApiClientError } from "@/api/errors";
import { invalidateProject, projectKey, refreshAfterWrite } from "@/app/query-client";
import { actionSignal } from "@/app/session-events";
import { useProjectScope, type ProjectScope } from "@/features/projects/queries";
import { differences } from "@/features/releases/changes";
import { confirmAction } from "@/features/security/confirmation";
import { fingerprint, sha256Hex } from "@/lib/key-fingerprint";

import type { Configuration, Format, Repository } from "./model";

export type ProjectRepoConfigDto = ReturnType<typeof repoConfigs>[number];
export type SparkleConfigDto = NonNullable<ReturnType<typeof sparkleConfig>>;
export type SigningKeyDto = ResultOf<"distributionKeyHistory">["items"][number];

type Distribution = ResultOf<"distribution">;
type Keys = ResultOf<"distributionKeys">;

const path = (project: string) => `/control/projects/${project}/distribution`;

export function distributionOptions(scope: ProjectScope) {
    return queryOptions({
        queryKey: [...projectKey(scope), "distribution", "config"],
        queryFn: ({ signal }) => apiFetch<Distribution>(path(scope.projectId), { signal }),
        staleTime: 30_000,
    });
}

export function distributionKeys(scope: ProjectScope) {
    return queryOptions({
        queryKey: [...projectKey(scope), "distribution", "keys"],
        queryFn: ({ signal }) => apiFetch<Keys>(`${path(scope.projectId)}/keys`, { signal }),
        staleTime: 0,
    });
}

export function repositoryDelivery(scope: ProjectScope) {
    return queryOptions({
        queryKey: [...projectKey(scope), "distribution", "delivery"],
        queryFn: ({ signal }) =>
            apiFetch<ResultOf<"repositoryDelivery">>(`${path(scope.projectId)}/delivery`, {
                signal,
            }),
        staleTime: 0,
    });
}

export function keyHistory(scope: ProjectScope, filters: QueryOf<"distributionKeyHistory">) {
    return queryOptions({
        queryKey: [...projectKey(scope), "distribution", "key-history", filters],
        queryFn: ({ signal }) =>
            apiFetch<ResultOf<"distributionKeyHistory">>(
                `${path(scope.projectId)}/key-history${queryString(filters)}`,
                { signal },
            ),
        staleTime: 0,
        gcTime: 60_000,
    });
}

export function repoConfigs(data: Distribution) {
    const project = data.id;
    const formats: Format[] = ["apt", "rpm"];

    return formats.flatMap((format) => {
        const config = data.settings[format];

        if (!config) {
            return [];
        }

        return [
            {
                id: `${project}:${format}`,
                projectId: project,
                format,
                enabled: config.enabled,
                allowedPackageNames: config.packageNames,
                aptOrigin: config.origin ?? data.project,
                aptLabel: config.label,
                aptComponent: config.component,
                aptValidUntilDays: config.validHours / 24,
                rpmRequirePackageSig: config.requirePackageSig,
                retentionDays: config.retainDays,
                maxVersionsPerChannel: config.maxVersions,
                createdAt: data.createdAt,
                updatedAt: data.updatedAt,
            },
        ];
    });
}

export function repositoryTrust(info: Keys, format: Format) {
    const keyring = info.keyrings.find((k) => k.format === format);

    if (!keyring) {
        throw new ApiClientError(409, "DISTRIBUTION_NOT_CONFIGURED", "Repository keys unavailable");
    }

    const { keySha256, fingerprints, packageFingerprints } = keyring;

    return { keySha256, fingerprints, packageFingerprints };
}

type RepoForm = Pick<
    ProjectRepoConfigDto,
    "enabled" | "allowedPackageNames" | "retentionDays" | "maxVersionsPerChannel"
>
    & Partial<
        Pick<
            ProjectRepoConfigDto,
            "aptOrigin" | "aptLabel" | "aptComponent" | "aptValidUntilDays" | "rpmRequirePackageSig"
        >
    >;

async function configureRepository(data: Distribution, format: Format, form: RepoForm) {
    const signal = actionSignal();
    const previous = data.settings[format];

    const repository: Repository = {
        enabled: form.enabled,
        packageNames: form.allowedPackageNames,
        validHours: form.aptValidUntilDays
            ? form.aptValidUntilDays * 24
            : (previous?.validHours ?? 336),
        keepSnapshots: previous?.keepSnapshots ?? 10,
        retainDays: form.retentionDays,
        maxVersions: form.maxVersionsPerChannel,
        component: form.aptComponent ?? previous?.component ?? "main",
        label: form.aptLabel?.trim() || data.name,
        origin: form.aptOrigin?.trim() || data.project,
        requirePackageSig: form.rpmRequirePackageSig ?? true,
    };

    return save(data, { ...data.settings, [format]: repository }, format.toUpperCase(), signal);
}

export function sparkleConfig(data: Distribution) {
    const project = data.id;
    const feed = data.settings.sparkle;

    if (!feed) {
        return null;
    }

    return {
        projectId: project,
        enabled: feed.enabled,
        bundleIdentifier: feed.bundleIdentifier,
        feedTitle: feed.title,
        feedDescription: feed.description,
        defaultMinMacosVersion: feed.minimumSystemVersion ?? "13.0.0",
        notesMode: feed.inlineNotes ? ("inline_markdown" as const) : ("external_html" as const),
        enclosureBaseUrl: feed.enclosureBaseUrl,
        includeMirrorsExtension: feed.mirrors,
        createdAt: data.createdAt,
        updatedAt: data.updatedAt,
    };
}

export type SparkleForm = Omit<SparkleConfigDto, "projectId" | "createdAt" | "updatedAt">;

async function configureFeed(data: Distribution, form: SparkleForm) {
    const signal = actionSignal();
    const feed = data.settings.sparkle;

    const sparkle = {
        title: form.feedTitle,
        enabled: form.enabled,
        bundleIdentifier: form.bundleIdentifier,
        description: form.feedDescription,
        minimumSystemVersion: form.defaultMinMacosVersion,
        maximumSystemVersion: feed?.maximumSystemVersion ?? null,
        language: data.language,
        link: feed?.link ?? null,
        appleTeamId: feed?.appleTeamId ?? null,
        criticalUpdate: feed?.criticalUpdate ?? false,
        rolloutSeconds: feed?.rolloutSeconds ?? null,
        inlineNotes: form.notesMode === "inline_markdown",
        mirrors: form.includeMirrorsExtension,
        enclosureBaseUrl: form.enclosureBaseUrl?.replace(/\/+$/, "") || null,
    };

    return save(data, { ...data.settings, sparkle }, "Sparkle", signal);
}

async function save(
    data: Distribution,
    settings: Configuration,
    label: string,
    signal: AbortSignal,
) {
    const before = data.settings.rpm;
    const after = settings.rpm;

    await confirmAction<"editDistribution">(
        path(data.id),
        {
            edit: { kind: "settings", revision: data.revision, settings },
        } satisfies Payload<"editDistribution">,
        {
            action: "distribution",
            labels: [data.name, label],
            changes: differences(
                [
                    "rpmSignatures",
                    before?.requirePackageSig ?? true,
                    after?.requirePackageSig ?? true,
                ],
                ["status", before?.enabled, after?.enabled],
                ["packageNames", before?.packageNames.join(", "), after?.packageNames.join(", ")],
                ["retainDays", before?.retainDays, after?.retainDays],
                ["maxVersions", before?.maxVersions, after?.maxVersions],
            ),
        },
        signal,
    );
}

export function useDistributionEditor() {
    const scope = useProjectScope();
    const config = useSuspenseQuery(distributionOptions(scope));
    const [initial] = useState(config.data);
    return useMutation({
        mutationFn: (
            change: { format: Format; form: RepoForm } | { format: "sparkle"; form: SparkleForm },
        ) =>
            change.format === "sparkle"
                ? configureFeed(initial, change.form)
                : configureRepository(initial, change.format, change.form),
        onSettled: refreshAfterWrite(async () => {
            await invalidateProject(
                scope,
                "distribution",
                "overview",
                "summary",
                "release-settings",
            );
        }),
    });
}

export async function changeKeyState(
    revision: number,
    project: string,
    key: SigningKeyDto,
    state: "retired" | "revoked",
) {
    const signal = actionSignal();

    await confirmAction<"editDistribution">(
        path(project),
        {
            edit: { kind: "state", key: key.keyId, revision, state },
        } satisfies Payload<"editDistribution">,
        { action: state, labels: [key.usage, key.fingerprint] },
        signal,
    );
}

export async function enrollKey(
    revision: number,
    project: string,
    usage: SigningKeyDto["usage"],
    scheme: SigningKeyDto["scheme"],
    input: string,
    tokenDigest: string,
) {
    const signal = actionSignal();

    const purpose = {
        sparkle_feed: "sparkle",
        sparkle_archive: "archive",
        apt_repo: "apt",
        rpm_repo: "rpm",
        rpm_package: "rpm-package",
    }[usage];

    const algorithm = scheme.startsWith("openpgp-")
        ? "openpgp"
        : scheme === "rsa-4096"
          ? "rsa-4096-pss-sha512"
          : scheme;

    const material =
        algorithm === "openpgp"
            ? input
            : input
                  .replace(/^-----BEGIN PUBLIC KEY-----|-----END PUBLIC KEY-----$/g, "")
                  .replace(/\s/g, "");
    const key = { usage: purpose, algorithm, scheme, material, tokenDigest };

    await confirmAction<"editDistribution">(
        path(project),
        { edit: { kind: "key", revision, key } } satisfies Payload<"editDistribution">,
        {
            action: "keys",
            labels: [purpose, scheme],
            changes: [
                algorithm === "openpgp"
                    ? {
                          field: "keyTextHash",
                          after: await sha256Hex(new TextEncoder().encode(material)),
                      }
                    : { field: "publicKeyHash", after: await fingerprint(material) },
            ],
        },
        signal,
    );
}
