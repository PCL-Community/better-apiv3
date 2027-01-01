import type { Payload } from "./contract";
import { actionSignal, ApiClientError, confirmAction } from "@/lib/api";
import type { Read } from "./queries";
import { fingerprint, sha256Hex } from "@/lib/key-fingerprint";
import { differences } from "./changes";
import type { Format, Configuration, Repository } from "./distribution-model";
import type {
    ProjectRepoConfigDto,
    SigningKeyDto,
    SparkleConfigDto,
    SparklePublicationDto,
} from "./types";

type Distribution = {
    id: string;
    orgId: string;
    org: string;
    project: string;
    language: string;
    name: string;
    base: string | null;
    revision: number;
    settings: Configuration;
    createdAt: string;
    updatedAt: string;
    keyHistory: SigningKeyDto[];
    keyrings: {
        format: Format;
        keySha256: string;
        fingerprints: string[];
        packageFingerprints: string[];
    }[];
};

const path = (project: string) => `/control/projects/${project}/distribution`;

function distribution(read: Read, project: string) {
    return read<Distribution>(path(project));
}

export async function listRepoConfigs(
    read: Read,
    project: string,
): Promise<ProjectRepoConfigDto[]> {
    const data = await distribution(read, project);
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

export async function repositoryTrust(read: Read, project: string, format: Format) {
    const info = await distribution(read, project);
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

export async function configureRepository(
    read: Read,
    project: string,
    format: Format,
    form: RepoForm,
) {
    const signal = actionSignal();
    const data = await distribution(read, project);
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

export async function getSparkleConfig(
    read: Read,
    project: string,
): Promise<SparkleConfigDto | null> {
    const data = await distribution(read, project);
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
        notesMode: feed.inlineNotes ? "inline_markdown" : "external_html",
        enclosureBaseUrl: feed.enclosureBaseUrl,
        includeMirrorsExtension: feed.mirrors,
        createdAt: data.createdAt,
        updatedAt: data.updatedAt,
    };
}

export type SparkleForm = Omit<SparkleConfigDto, "projectId" | "createdAt" | "updatedAt">;

export async function configureFeed(read: Read, project: string, form: SparkleForm) {
    const signal = actionSignal();
    const data = await distribution(read, project);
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

    await confirmAction(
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

type Publication = SparklePublicationDto & {
    pointerUpdatedAt: string | null;
    expired: boolean;
    version: string;
    versionCode: number;
};

export async function getSparkleOverview(read: Read, project: string) {
    const { items } = await read<{ items: Publication[] }>(`${path(project)}/sparkle`);

    const releases = new Map(
        items.flatMap((p) =>
            p.releaseId
                ? [
                      [
                          p.releaseId,
                          { id: p.releaseId, version: p.version, versionCode: p.versionCode },
                      ] as const,
                  ]
                : [],
        ),
    );

    return { publications: items, releases: [...releases.values()] };
}

export async function listSigningKeys(read: Read, project: string) {
    return (await distribution(read, project)).keyHistory;
}

export async function changeKeyState(
    read: Read,
    project: string,
    key: SigningKeyDto,
    state: "retired" | "revoked",
) {
    const signal = actionSignal();
    const { revision } = await distribution(read, project);

    await confirmAction(
        path(project),
        {
            edit: { kind: "state", key: key.keyId, revision, state },
        } satisfies Payload<"editDistribution">,
        { action: state, labels: [key.usage, key.fingerprint] },
        signal,
    );
}

export async function enrollKey(
    read: Read,
    project: string,
    usage: SigningKeyDto["usage"],
    scheme: SigningKeyDto["scheme"],
    input: string,
    tokenDigest: string,
) {
    const signal = actionSignal();
    const { revision } = await distribution(read, project);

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

    await confirmAction(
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
