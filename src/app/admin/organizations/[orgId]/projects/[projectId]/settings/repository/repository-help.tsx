import { CopyButton } from "@/components/admin/copy-button";
import { githubUrl } from "@/lib/github-url";
import { ChevronRightIcon, FileCodeIcon, GearIcon, LinkExternalIcon } from "@primer/octicons-react";
import { Link } from "@primer/react";
import { useTranslations } from "next-intl";
import styles from "./repository.module.css";

// language=JSON
const apps = `{
    "build": {
        "appId": 101,
        "slug": "example-build",
        "privateKeyFile": "/run/credentials/build/build.pem"
    },
    "release": {
        "appId": 102,
        "slug": "example-release",
        "privateKeyFile": "/run/credentials/release/release.pem"
    }
}`;

// language=yaml
const descriptor = `version: 1
build:
  workflow: build.yml
  reusableWorkflows: [ ]
  followUps: [ ]
  versionFile: project.json
  basePointer: /version/base
  codePointer: /version/code
platforms:
  windows:
    architectures: [ x64 ]
    packages: [ portable ]
    direct: portable`;

const environment = "AUTOMATION_GITHUB_APPS_FILE=/run/credentials/build/apps.json";

function Example({ name, text }: { name: string; text: string }) {
    const t = useTranslations("BuildSource");
    return (
        <div className={styles.example}>
            <div className={styles.exampleHeader}>
                <code>{name}</code>
                <CopyButton
                    value={text}
                    label={t("copy", { name })}
                />
            </div>
            <pre>
                <code>{text}</code>
            </pre>
        </div>
    );
}

export function AppGuide({ showCreateLink = true }: { showCreateLink?: boolean }) {
    const t = useTranslations("BuildSource");
    return (
        <details className={styles.guide}>
            <summary>
                <GearIcon />
                {t("adminGuide")}
                <ChevronRightIcon />
            </summary>
            <ol className={styles.steps}>
                <li>
                    {showCreateLink ? (
                        <Link
                            href={githubUrl("settings/apps/new")}
                            target="_blank"
                            rel="noopener noreferrer"
                        >
                            {t("createApp")} <LinkExternalIcon />
                        </Link>
                    ) : (
                        <strong>{t("createApp")}</strong>
                    )}
                    <p>{t("registration")}</p>
                    <p>{t("permissions")}</p>
                </li>
                <li>
                    <strong>{t("credentials")}</strong>
                    <p>{t("credentialsHint")}</p>
                    <Example
                        name="apps.json"
                        text={apps}
                    />
                </li>
                <li>
                    <strong>{t("restart")}</strong>
                    <p>{t("restartHint")}</p>
                    <Example
                        name={t("environment")}
                        text={environment}
                    />
                </li>
            </ol>
        </details>
    );
}

export function CreateFileLink({ repository, branch }: { repository: string; branch: string }) {
    const t = useTranslations("BuildSource");
    return (
        <Link
            href={githubUrl(
                `${repository}/new/${encodeURIComponent(branch)}?filename=.apiv3%2Frelease.yml`,
            )}
            target="_blank"
            rel="noopener noreferrer"
        >
            {t("createFile")} <LinkExternalIcon />
        </Link>
    );
}

export function RepositoryGuide({
    missing,
    repository,
    branch,
}: {
    missing?: boolean;
    repository?: string;
    branch?: string;
}) {
    const t = useTranslations("BuildSource");
    return (
        <details
            className={styles.guide}
            open={missing || undefined}
        >
            <summary>
                <FileCodeIcon />
                {t("fileGuide")}
                <ChevronRightIcon />
            </summary>
            <ol className={styles.steps}>
                <li>
                    <strong>{t("protect")}</strong>
                    <p>
                        {t("protectHint")}{" "}
                        {repository && (
                            <Link
                                href={githubUrl(`${repository}/settings/branches`)}
                                target="_blank"
                                rel="noopener noreferrer"
                            >
                                {t("protectionLink")} <LinkExternalIcon />
                            </Link>
                        )}
                    </p>
                </li>
                <li>
                    <strong>{t("descriptor")}</strong>
                    <p>{t("descriptorHint")}</p>
                    <Example
                        name=".apiv3/release.yml"
                        text={descriptor}
                    />
                    {!missing && repository && branch && (
                        <CreateFileLink
                            repository={repository}
                            branch={branch}
                        />
                    )}
                </li>
                <li>
                    <strong>{t("versionFile")}</strong>
                    <p>{t("versionHint")}</p>
                    <Example
                        name="project.json"
                        text={'{ "version": { "base": "1.2.3", "code": 501 } }'}
                    />
                </li>
                <li>
                    <strong>{t("workflow")}</strong>
                    <p>{t("workflowHint")}</p>
                    <code className={styles.contract}>
                        plan_id, plan_sha256, expected_sha, channel, version, version_code,
                        build_spec
                    </code>
                    <p>{t("runHint")}</p>
                    <code className={styles.contract}>
                        {
                            "run-name: apiv3-${{ inputs.plan_id }}-${{ fromJSON(inputs.build_spec).attempt }}"
                        }
                    </code>
                </li>
            </ol>
        </details>
    );
}
