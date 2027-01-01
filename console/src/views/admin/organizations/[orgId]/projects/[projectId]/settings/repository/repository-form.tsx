import type { BuildProfile } from "@/client/releases";
import {
    appName,
    branches as loadBranches,
    type ImportImpact,
    importRepository,
} from "@/client/repository";
import { localizeApiError } from "@/i18n/errors";
import { ApiClientError } from "@/lib/api";
import { usePageQueries } from "@/client/queries";
import { githubUrl } from "@/lib/github-url";
import { GitBranchIcon, LinkExternalIcon, RepoIcon } from "@primer/octicons-react";
import {
    Banner,
    Button,
    Checkbox,
    FormControl,
    Link,
    LinkButton,
    Select,
    Spinner,
    TextInput,
} from "@primer/react";
import { useFormatter, useTranslations } from "use-intl";
import { useEffect, useRef, useState } from "react";
import { AppGuide, CreateFileLink, RepositoryGuide } from "./repository-help";
import styles from "./repository.module.css";

export type RepositoryOption = { repository: string; repositoryId: number; defaultBranch: string };
type ImportProps = {
    endpoint: string;
    impact: ImportImpact;
    revision: number;
    profile: BuildProfile | null;
    releaseApp?: string;
    onInstall: () => void;
    loading: boolean;
    pending: boolean;
    setPending: (pending: boolean) => void;
    onImported: (profile: BuildProfile) => void;
};

function repositoryName(input: string) {
    const value = input.trim().replace(/\/$/, "");
    const url = /^https?:\/\/github\.com\//i;
    const name = url.test(value) ? value.replace(url, "").replace(/\.git$/i, "") : value;
    return name.length <= 180
        && /^[a-z0-9-]+\/[\w.-]+$/i.test(name)
        && !name.endsWith("/.")
        && !name.endsWith("/..")
        ? name
        : "";
}

function SelectedPath({ repository }: { repository: string }) {
    const sample = useRef<HTMLSpanElement>(null);
    const [truncated, setTruncated] = useState(false);
    useEffect(() => {
        const text = sample.current;
        if (!text) {
            return;
        }
        const observer = new ResizeObserver(() =>
            setTruncated(text.scrollWidth > text.clientWidth),
        );
        observer.observe(text);
        return () => observer.disconnect();
    }, [repository]);
    return (
        <>
            <span
                aria-hidden="true"
                className={styles.measure}
                ref={sample}
            >
                {repository}
            </span>
            {truncated && <span className={styles.path}>{repository}</span>}
        </>
    );
}

export function RepositoryForm({
    options,
    truncated,
    ...props
}: ImportProps & {
    options: RepositoryOption[];
    truncated: boolean;
}) {
    const t = useTranslations("BuildSource");
    const [selected, setSelected] = useState<number>();
    const [manual, setManual] = useState(false);
    const [entry, setEntry] = useState("");
    const [invalid, setInvalid] = useState(false);
    const [lookup, setLookup] = useState("");
    const suggested =
        props.profile?.repositoryId
        ?? (options.length === 1 ? options[0]?.repositoryId : undefined);
    const option = options.find((item) => item.repositoryId === (selected ?? suggested));
    const repository = manual ? lookup : option?.repository;
    const disabled = props.pending || props.loading;
    const toggle = (
        <Link
            as="button"
            type="button"
            disabled={disabled}
            onClick={() => setManual((value) => !value)}
        >
            {t(manual ? "useList" : options.length ? "manualRepository" : "missingRepository")}
        </Link>
    );

    return (
        <>
            {manual ? (
                <form
                    className={`gh-row-content ${styles.fields}`}
                    onSubmit={(event) => {
                        event.preventDefault();
                        const name = repositoryName(entry);
                        setInvalid(!name);
                        setLookup(name);
                    }}
                >
                    <FormControl
                        required
                        disabled={disabled}
                    >
                        <FormControl.Label>{t("repository")}</FormControl.Label>
                        <TextInput
                            block
                            leadingVisual={RepoIcon}
                            spellCheck={false}
                            autoComplete="off"
                            value={entry}
                            placeholder="https://github.com/owner/repo"
                            onChange={(event) => {
                                setEntry(event.target.value);
                                setInvalid(false);
                                setLookup("");
                            }}
                        />
                        <FormControl.Caption>{t("repositoryHint")}</FormControl.Caption>
                        {invalid && (
                            <FormControl.Validation variant="error">
                                {t("invalidRepository")}
                            </FormControl.Validation>
                        )}
                    </FormControl>
                    <div className="gh-row-actions">
                        {!lookup && (
                            <Button
                                type="submit"
                                disabled={disabled}
                            >
                                {t("lookup")}
                            </Button>
                        )}
                        {toggle}
                    </div>
                </form>
            ) : options.length ? (
                <FormControl
                    className={styles.fields}
                    required
                    disabled={disabled}
                >
                    <FormControl.Label>{t("repository")}</FormControl.Label>
                    <Select
                        block
                        value={option?.repository ?? ""}
                        onChange={(event) => {
                            setSelected(
                                options.find((item) => item.repository === event.target.value)
                                    ?.repositoryId,
                            );
                        }}
                    >
                        <Select.Option
                            value=""
                            disabled
                        >
                            {t("select")}
                        </Select.Option>
                        {options.map((item) => (
                            <Select.Option
                                key={item.repositoryId}
                                value={item.repository}
                            >
                                {item.repository}
                            </Select.Option>
                        ))}
                    </Select>
                    <FormControl.Caption className={styles.repositoryCaption}>
                        {repository && <SelectedPath repository={repository} />}
                        {truncated && t("truncated")} {toggle}
                    </FormControl.Caption>
                </FormControl>
            ) : (
                <div className="gh-row-actions">
                    {truncated && <span className="gh-muted">{t("truncated")}</span>}
                    {toggle}
                </div>
            )}
            {repository ? (
                <BranchForm
                    key={repository}
                    {...props}
                    repository={repository}
                    defaultBranch={manual ? undefined : option?.defaultBranch}
                />
            ) : (
                <div className="gh-box">
                    <RepositoryGuide />
                    {!props.releaseApp && <AppGuide />}
                </div>
            )}
        </>
    );
}

type Branches = { branches: string[]; truncated: boolean };

function focusError(node: HTMLDivElement | null) {
    node?.focus({ preventScroll: true });
    node?.scrollIntoView({ block: "center" });
}

function BranchForm({
    repository,
    defaultBranch,
    endpoint,
    impact,
    revision,
    profile,
    releaseApp,
    onInstall,
    loading,
    pending,
    setPending,
    onImported,
}: ImportProps & { repository: string; defaultBranch?: string }) {
    const t = useTranslations("BuildSource");
    const format = useFormatter();
    const errors = useTranslations("ApiErrors");
    const { fresh } = usePageQueries();
    const updating = profile?.repository.toLowerCase() === repository.toLowerCase();
    const [result, setResult] = useState<Branches & { revision: number; error?: string }>();
    const [retry, setRetry] = useState(0);
    const [selected, setSelected] = useState("");
    const [manual, setManual] = useState(false);
    const [entry, setEntry] = useState("");
    const [github, setGithub] = useState(updating && profile.github);
    const [failure, setFailure] = useState<{ message: string; missing: boolean }>();

    useEffect(() => {
        const controller = new AbortController();
        const { signal } = controller;

        loadBranches(endpoint, repository, signal)
            .then((data) => {
                if (!signal.aborted) {
                    setResult({ ...data, revision });
                }
            })
            .catch((cause) => {
                if (!signal.aborted) {
                    setResult({
                        branches: [],
                        truncated: false,
                        revision,
                        error: localizeApiError(cause, errors, t("branchError")),
                    });
                }
            });
        return () => controller.abort();
    }, [endpoint, errors, repository, revision, retry, t]);

    const branches = result?.branches ?? [];
    const suggested = selected || (updating ? profile.ref : defaultBranch);
    const listed =
        suggested && branches.includes(suggested)
            ? suggested
            : !updating && !selected && branches.length === 1
              ? branches[0]!
              : "";
    const custom = manual || !branches.length;
    const ref = custom ? entry.trim() : listed;
    const disabled = pending || loading || result?.revision !== revision;
    const url = githubUrl(repository);
    const validRef = /^[\w][\w./-]{0,120}$/.test(ref) && !ref.includes("..");
    const missingRelease = updating && profile.github && !releaseApp;

    async function save() {
        if (!validRef || disabled) {
            return;
        }
        setPending(true);
        setFailure(undefined);
        try {
            const saved = await importRepository(
                fresh,
                endpoint,
                impact,
                repository,
                ref,
                !!releaseApp && github,
            );

            onImported(saved);
        } catch (cause) {
            setFailure({
                message: localizeApiError(cause, errors, t("saveError")),
                missing:
                    cause instanceof ApiClientError && cause.code === "BUILD_DESCRIPTOR_MISSING",
            });
        } finally {
            setPending(false);
        }
    }

    return (
        <>
            {result ? (
                result.error ? (
                    <div
                        role="alert"
                        tabIndex={-1}
                        ref={focusError}
                    >
                        <Banner
                            variant="critical"
                            title={result.error}
                        >
                            <Button
                                size="small"
                                onClick={() => {
                                    setResult(undefined);
                                    setRetry((value) => value + 1);
                                }}
                            >
                                {t("retryBranches")}
                            </Button>
                        </Banner>
                    </div>
                ) : (
                    <form
                        className="gh-section"
                        onSubmit={(event) => {
                            event.preventDefault();
                            void save();
                        }}
                    >
                        <FormControl
                            className={styles.fields}
                            required
                            disabled={disabled}
                        >
                            <FormControl.Label>{t("branch")}</FormControl.Label>
                            {custom ? (
                                <TextInput
                                    block
                                    leadingVisual={GitBranchIcon}
                                    placeholder="main"
                                    spellCheck={false}
                                    autoComplete="off"
                                    value={entry}
                                    onChange={(event) => {
                                        setEntry(event.target.value);
                                        setFailure(undefined);
                                    }}
                                />
                            ) : (
                                <Select
                                    block
                                    value={listed}
                                    onChange={(event) => {
                                        setSelected(event.target.value);
                                        setFailure(undefined);
                                    }}
                                >
                                    <Select.Option
                                        value=""
                                        disabled
                                    >
                                        {t("selectBranch")}
                                    </Select.Option>
                                    {branches.map((branch) => (
                                        <Select.Option
                                            key={branch}
                                            value={branch}
                                        >
                                            {branch}
                                        </Select.Option>
                                    ))}
                                </Select>
                            )}
                            <FormControl.Caption>
                                {result.truncated
                                    ? t("truncated")
                                    : !branches.length && t("noBranches")}{" "}
                                {branches.length > 0 && (
                                    <Link
                                        as="button"
                                        type="button"
                                        disabled={disabled}
                                        onClick={() => {
                                            setManual(!manual);
                                            setFailure(undefined);
                                        }}
                                    >
                                        {t(manual ? "useList" : "manualBranch")}
                                    </Link>
                                )}
                                {custom && (
                                    <>
                                        {" "}
                                        <Link
                                            href={`${url}/settings/branches`}
                                            target="_blank"
                                            rel="noopener noreferrer"
                                        >
                                            {t("protectionLink")} <LinkExternalIcon />
                                        </Link>
                                    </>
                                )}
                            </FormControl.Caption>
                            {ref && !validRef && (
                                <FormControl.Validation variant="error">
                                    {t("invalidBranch")}
                                </FormControl.Validation>
                            )}
                        </FormControl>
                        {releaseApp && (
                            <div className="gh-row-content">
                                <FormControl disabled={disabled}>
                                    <Checkbox
                                        checked={github}
                                        onChange={(event) => {
                                            setGithub(event.target.checked);
                                            setFailure(undefined);
                                        }}
                                    />
                                    <FormControl.Label>{t("github")}</FormControl.Label>
                                    <FormControl.Caption>{t("githubHint")}</FormControl.Caption>
                                </FormControl>
                                {github && (
                                    <div className={`gh-row-content ${styles.release}`}>
                                        <span className="gh-muted">
                                            {t("releaseHint", { app: appName(releaseApp) })}
                                        </span>
                                        <div>
                                            <LinkButton
                                                href={releaseApp}
                                                target="_blank"
                                                rel="noopener noreferrer"
                                                onClick={onInstall}
                                                trailingVisual={LinkExternalIcon}
                                            >
                                                {t("installRelease")}
                                            </LinkButton>
                                        </div>
                                    </div>
                                )}
                            </div>
                        )}
                        {missingRelease && (
                            <Banner
                                variant="warning"
                                title={t("releaseMissing")}
                            />
                        )}
                        {impact.channels.length > 0 && (
                            <Banner
                                variant="warning"
                                title={t("disableChannels", {
                                    channels: format.list(impact.channels),
                                })}
                            >
                                {t("disabledSchedule")}
                            </Banner>
                        )}
                        {profile && (!updating || (ref && ref !== profile.ref)) && (
                            <Banner
                                variant="warning"
                                title={t("changeHint")}
                            />
                        )}
                        {failure && (
                            <div
                                role="alert"
                                tabIndex={-1}
                                ref={focusError}
                            >
                                <Banner
                                    variant="critical"
                                    title={failure.message}
                                >
                                    {failure.missing && (
                                        <>
                                            {t("missingHint")}
                                            <div className="gh-row-actions">
                                                <CreateFileLink
                                                    repository={repository}
                                                    branch={ref}
                                                />
                                                <Link
                                                    href={`${url}/tree/${encodeURIComponent(ref)}`}
                                                    target="_blank"
                                                    rel="noopener noreferrer"
                                                >
                                                    {t("viewBranch", { ref })}
                                                    <LinkExternalIcon />
                                                </Link>
                                            </div>
                                        </>
                                    )}
                                </Banner>
                            </div>
                        )}
                        <div>
                            <Button
                                type="submit"
                                variant="primary"
                                disabled={!validRef || disabled}
                                loading={pending}
                            >
                                {t(
                                    missingRelease
                                        ? "syncWithoutRelease"
                                        : updating
                                          ? "sync"
                                          : "connect",
                                )}
                            </Button>
                        </div>
                    </form>
                )
            ) : (
                <div
                    role="status"
                    className="gh-row-actions"
                >
                    <Spinner size="small" />
                    {t("loadingBranches")}
                </div>
            )}
            <div className="gh-box">
                <RepositoryGuide
                    repository={repository}
                    branch={validRef ? ref : undefined}
                    missing={failure?.missing}
                />
                {!releaseApp && <AppGuide />}
            </div>
        </>
    );
}
