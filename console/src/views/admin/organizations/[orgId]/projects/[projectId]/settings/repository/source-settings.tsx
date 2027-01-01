import { useFlash } from "@/components/admin/flash";
import { isKnownApiErrorCode, localizeApiError } from "@/i18n/errors";
import { appName, catalog as discover } from "@/client/repository";
import { ApiClientError } from "@/lib/api";
import { githubUrl } from "@/lib/github-url";
import type { BuildProfile } from "@/client/releases";
import {
    GitBranchIcon,
    LinkExternalIcon,
    MarkGithubIcon,
    RepoIcon,
    SyncIcon,
    WorkflowIcon,
} from "@primer/octicons-react";
import { Banner, Button, Link, LinkButton, Spinner } from "@primer/react";
import { useTranslations } from "use-intl";
import { useRefresh } from "@/client/navigation";
import { usePageQueries } from "@/client/queries";
import { useCallback, useEffect, useRef, useState } from "react";
import { RepositoryForm } from "./repository-form";
import { AppGuide, RepositoryGuide } from "./repository-help";
import styles from "./repository.module.css";

type Catalog = Awaited<ReturnType<typeof discover>>;

function CurrentSource({ profile, projectPath }: { profile: BuildProfile; projectPath: string }) {
    const t = useTranslations("BuildSource");
    const url = githubUrl(profile.repository);
    return (
        <section className="gh-section">
            <header className="gh-section-header">
                <h2 className="gh-section-title">{t("current")}</h2>
                <LinkButton href={`${projectPath}/channels`}>{t("channels")}</LinkButton>
            </header>
            <div className={`gh-box gh-box-list ${styles.current}`}>
                <div className="gh-box-row gh-list-row">
                    <div className="gh-row-content">
                        <div className="gh-row-actions">
                            <RepoIcon />
                            <Link
                                href={url}
                                target="_blank"
                                rel="noopener noreferrer"
                            >
                                {profile.repository}
                            </Link>
                            <GitBranchIcon /> {profile.ref}
                        </div>
                        <span className="gh-muted">
                            {t("imported")}{" "}
                            <Link
                                href={`${url}/commit/${profile.commit}`}
                                target="_blank"
                                rel="noopener noreferrer"
                            >
                                <code>{profile.commit.slice(0, 12)}</code>
                            </Link>
                        </span>
                    </div>
                    <span className="gh-row-actions">
                        <WorkflowIcon /> {profile.workflow}
                    </span>
                </div>
                <div className="gh-box-row gh-list-row">
                    <span>{t("baseline")}</span>
                    <code>
                        {profile.baseline.base} (#{profile.baseline.code})
                    </code>
                </div>
                <div className="gh-box-row gh-list-row">
                    <div className="gh-row-content">
                        <strong>{t("targets", { count: profile.targetIds.length })}</strong>
                        <span className="gh-meta-strip">
                            {[
                                t("direct"),
                                ...profile.repositories.map((format) => format.toUpperCase()),
                                ...(profile.github ? ["GitHub Releases"] : []),
                            ].map((name) => (
                                <span key={name}>{name}</span>
                            ))}
                        </span>
                    </div>
                    <Link href={`${projectPath}/targets`}>{t("targetsLink")}</Link>
                </div>
            </div>
        </section>
    );
}

export function SourceSettings({
    initial,
    projectId,
    owner,
    projectPath,
}: {
    initial: BuildProfile | null;
    projectId: string;
    owner: boolean;
    projectPath: string;
}) {
    const t = useTranslations("BuildSource");
    const errors = useTranslations("ApiErrors");
    const queries = usePageQueries();
    const refreshPage = useRefresh();
    const { showFlash } = useFlash();
    const [profile, setProfile] = useState(initial);
    const [catalog, setCatalog] = useState<Catalog>();
    const [loadError, setLoadError] = useState("");
    const [loading, setLoading] = useState(owner);
    const [pending, setPending] = useState(false);
    const [revision, setRevision] = useState(0);
    const installing = useRef(false);
    const endpoint = `/control/projects/${projectId}`;

    const refresh = useCallback(
        async (saved?: BuildProfile) => {
            if (queries.signal.aborted) {
                return;
            }

            setLoadError("");
            setLoading(true);

            if (saved) {
                setProfile(saved);
                await refreshPage("settings", "repositories");
            } else {
                await queries.invalidate(["release-settings", "repositories"]);
            }

            if (!queries.signal.aborted) {
                setRevision((value) => value + 1);
            }
        },
        [queries, refreshPage],
    );

    useEffect(() => {
        if (!owner) {
            return;
        }

        const controller = new AbortController();
        const signal = AbortSignal.any([queries.signal, controller.signal]);

        discover(queries.read, endpoint, signal)
            .then((data) => {
                if (!signal.aborted) {
                    setCatalog(data.discoveryError === "GITHUB_APP_INVALID" ? undefined : data);
                    setProfile(data.profile);
                    if (data.discoveryError) {
                        setLoadError(
                            isKnownApiErrorCode(data.discoveryError)
                                ? errors(data.discoveryError)
                                : t("loadError"),
                        );
                    }
                }
            })
            .catch((cause) => {
                if (!signal.aborted) {
                    if (cause instanceof ApiClientError && cause.code === "GITHUB_APP_INVALID") {
                        setCatalog(undefined);
                    }
                    setLoadError(localizeApiError(cause, errors, t("loadError")));
                }
            })
            .finally(() => {
                if (!signal.aborted) {
                    setLoading(false);
                }
            });
        return () => controller.abort();
    }, [errors, endpoint, owner, queries, revision, t]);

    useEffect(() => {
        function onReturn() {
            if (installing.current && !pending && !document.hidden) {
                installing.current = false;
                void refresh();
            }
        }

        window.addEventListener("focus", onReturn);
        document.addEventListener("visibilitychange", onReturn);
        return () => {
            window.removeEventListener("focus", onReturn);
            document.removeEventListener("visibilitychange", onReturn);
        };
    }, [pending, refresh]);

    const apps = catalog?.apps;
    const empty = !catalog?.options.length;
    const installUrl = apps?.build;

    function onInstall() {
        installing.current = true;
    }

    return (
        <div className="gh-form-page">
            {profile && (
                <CurrentSource
                    profile={profile}
                    projectPath={projectPath}
                />
            )}
            {owner ? (
                <section className="gh-section">
                    <header className="gh-section-header">
                        <h2 className="gh-section-title">{t(profile ? "reimport" : "import")}</h2>
                        <Button
                            leadingVisual={SyncIcon}
                            disabled={loading || pending}
                            loading={loading}
                            onClick={() => void refresh()}
                        >
                            {t("reload")}
                        </Button>
                    </header>
                    <p className="gh-muted">{t("importHint")}</p>
                    {loadError && (
                        <div role="alert">
                            <Banner
                                variant="critical"
                                title={loadError}
                            />
                        </div>
                    )}
                    {!catalog && loading ? (
                        <Spinner size="small" />
                    ) : apps ? (
                        <>
                            {empty ? (
                                <div className={`gh-box ${styles.access}`}>
                                    <div className={styles.accessText}>
                                        <MarkGithubIcon size={24} />
                                        <div className="gh-row-content">
                                            <strong>
                                                {t(
                                                    loadError || catalog.truncated
                                                        ? "access"
                                                        : "none",
                                                )}
                                            </strong>
                                            <span className="gh-muted">
                                                {t("installHint", { app: appName(apps.build) })}
                                            </span>
                                            <span className="gh-muted">{t("allowed")}</span>
                                        </div>
                                    </div>
                                    <LinkButton
                                        href={installUrl}
                                        target="_blank"
                                        rel="noopener noreferrer"
                                        trailingVisual={LinkExternalIcon}
                                        variant="primary"
                                        onClick={onInstall}
                                    >
                                        {t("install")}
                                    </LinkButton>
                                </div>
                            ) : (
                                <div className="gh-row-actions gh-muted">
                                    <span className="gh-row-actions">
                                        <MarkGithubIcon />
                                        {t(catalog.truncated ? "listed" : "available", {
                                            count: catalog.options.length,
                                        })}
                                    </span>
                                    <Link
                                        href={installUrl}
                                        target="_blank"
                                        rel="noopener noreferrer"
                                        onClick={onInstall}
                                    >
                                        {t("grantAccess")} <LinkExternalIcon />
                                    </Link>
                                </div>
                            )}
                            <RepositoryForm
                                endpoint={endpoint}
                                impact={catalog.impact}
                                revision={revision}
                                profile={profile}
                                options={catalog.options}
                                truncated={catalog.truncated}
                                releaseApp={apps.release}
                                onInstall={onInstall}
                                loading={loading}
                                pending={pending}
                                setPending={setPending}
                                onImported={(next) => {
                                    void refresh(next);
                                    showFlash(t("success"), "success");
                                }}
                            />
                        </>
                    ) : (
                        <div className="gh-box">
                            {!loadError && (
                                <div className={styles.access}>
                                    <div className={styles.accessText}>
                                        <MarkGithubIcon size={24} />
                                        <div className="gh-row-content">
                                            <h3>{t("notConfigured")}</h3>
                                            <span className="gh-muted">
                                                {t("notConfiguredHint")}
                                            </span>
                                        </div>
                                    </div>
                                    <LinkButton
                                        href={githubUrl("settings/apps/new")}
                                        target="_blank"
                                        rel="noopener noreferrer"
                                        trailingVisual={LinkExternalIcon}
                                        variant="primary"
                                    >
                                        {t("createApp")}
                                    </LinkButton>
                                </div>
                            )}
                            <AppGuide showCreateLink={!!loadError} />
                            <RepositoryGuide />
                        </div>
                    )}
                </section>
            ) : (
                <Banner
                    variant="info"
                    title={t("owner")}
                />
            )}
        </div>
    );
}
