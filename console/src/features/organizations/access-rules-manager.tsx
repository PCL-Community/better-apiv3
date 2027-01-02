import { PlusIcon, TrashIcon } from "@primer/octicons-react";
import {
    ActionMenu,
    Banner,
    Button,
    FormControl,
    IconButton,
    SegmentedControl,
    Select,
    Text,
    TextInput,
} from "@primer/react";
import type { Column } from "@primer/react/experimental";
import { useState } from "react";
import { useLocale, useTranslations } from "use-intl";

import { DirectoryResults } from "./directory-results";
import { FilterBar } from "@/components/filter-bar";
import { parseRuleSearch, ruleKinds } from "./rule-search";
import styles from "./member-search.module.css";
import { AdminDataTable } from "@/components/admin-data-table";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { useFlash } from "@/components/flash";
import { FormDialog } from "@/components/form-dialog";
import { RoleBadge } from "@/components/role-badge";
import { localizeApiError } from "@/i18n/errors";
import { formatDateTime } from "@/lib/format";

import { githubId as githubIdNumber, useAccess, type AccessRuleDto } from "./queries";
import { orgRoleValues, type OrgRole } from "./roles";

type RuleKindKey = "kindGithubUser" | "kindGithubOrg" | "kindGithubTeam";

const kindLabelKeys: Record<AccessRuleDto["kind"], RuleKindKey> = {
    github_user: "kindGithubUser",
    github_org: "kindGithubOrg",
    github_team: "kindGithubTeam",
};

function ruleTarget(rule: AccessRuleDto): string {
    if (rule.kind === "github_user") {
        return rule.githubUserId ?? "—";
    }
    if (rule.kind === "github_org") {
        return rule.githubOrgSlug ?? "—";
    }
    return `${rule.githubOrgSlug ?? "—"}/${rule.githubTeamSlug ?? "—"}`;
}

export function AccessRulesManager({
    organizationId,
    canManage,
}: {
    organizationId: string;
    canManage: boolean;
}) {
    const t = useTranslations("AccessRules");
    const search = useTranslations("RuleSearch");
    const tRoles = useTranslations("Roles");
    const tCommon = useTranslations("Common");
    const tApiErrors = useTranslations("ApiErrors");
    const locale = useLocale();
    const { showFlash } = useFlash();
    const [createOpen, setCreateOpen] = useState(false);
    const [kind, setKind] = useState<AccessRuleDto["kind"]>("github_team");
    const [githubUserId, setGithubUserId] = useState("");
    const [githubOrgSlug, setGithubOrgSlug] = useState("");
    const [githubTeamSlug, setGithubTeamSlug] = useState("");
    const [role, setRole] = useState<OrgRole>("viewer");
    const [deleteTarget, setDeleteTarget] = useState<AccessRuleDto | null>(null);
    const [pending, setPending] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [query, setQuery] = useState("");
    const [applied, setApplied] = useState("");
    const parsed = parseRuleSearch(query);
    const filters = parseRuleSearch(applied).filters;
    const { changeAccess, rules, result } = useAccess(organizationId, {
        list: "rules",
        q: filters.target || undefined,
        kind: filters.kind === "all" ? undefined : filters.kind,
    });
    const filtered = !!filters.target || filters.kind !== "all";

    const roleDescriptionKey = (value: OrgRole) => `${value}Description` as const;

    const targetValid =
        kind === "github_user"
            ? /^\d+$/.test(githubUserId.trim())
            : kind === "github_org"
              ? githubOrgSlug.trim().length > 0
              : githubOrgSlug.trim().length > 0 && githubTeamSlug.trim().length > 0;

    async function createRule() {
        if (!targetValid || pending) {
            return;
        }
        setPending(true);
        setError(null);
        try {
            const target =
                kind === "github_user"
                    ? { user: githubIdNumber(githubUserId) }
                    : kind === "github_org"
                      ? { organization: githubOrgSlug.trim() }
                      : { team: [githubOrgSlug.trim(), githubTeamSlug.trim()] as [string, string] };

            await changeAccess(
                { kind: "add_rule", target, role },
                "user" in target
                    ? String(target.user)
                    : "team" in target
                      ? target.team!.join("/")
                      : target.organization!,
            );

            showFlash(t("createdFlash"), "success");
            setCreateOpen(false);
            setGithubUserId("");
            setGithubOrgSlug("");
            setGithubTeamSlug("");
            setRole("viewer");
        } catch (submitError) {
            setError(localizeApiError(submitError, tApiErrors, t("createFailed")));
        } finally {
            setPending(false);
        }
    }

    async function deleteRule() {
        if (!deleteTarget || pending) {
            return;
        }
        setPending(true);
        setError(null);
        try {
            await changeAccess(
                { kind: "delete_rule", id: deleteTarget.id },
                ruleTarget(deleteTarget),
            );

            showFlash(t("deletedFlash"), "success");
            setDeleteTarget(null);
        } catch (submitError) {
            setError(localizeApiError(submitError, tApiErrors, t("deleteFailed")));
        } finally {
            setPending(false);
        }
    }

    const columns: Column<AccessRuleDto>[] = [
        {
            id: "kind",
            header: t("colKind"),
            renderCell: (rule) => t(kindLabelKeys[rule.kind]),
        },
        {
            id: "target",
            header: t("colTarget"),
            rowHeader: true,
            renderCell: (rule) => <code style={{ fontSize: 12 }}>{ruleTarget(rule)}</code>,
        },
        {
            id: "role",
            header: t("colRole"),
            renderCell: (rule) => <RoleBadge role={rule.role} />,
        },
        {
            id: "createdAt",
            header: t("colCreatedAt"),
            renderCell: (rule) => (
                <Text
                    size="small"
                    style={{ color: "var(--fgColor-muted)" }}
                >
                    {formatDateTime(rule.createdAt, locale)}
                </Text>
            ),
        },
    ];

    if (canManage) {
        columns.push({
            id: "actions",
            header: "",
            renderCell: (rule) => (
                <div className={styles.memberActions}>
                    <IconButton
                        className={styles.disableAction}
                        aria-label={t("deleteAriaLabel")}
                        title={t("deleteAriaLabel")}
                        icon={TrashIcon}
                        variant="invisible"
                        onClick={() => {
                            setError(null);
                            setDeleteTarget(rule);
                        }}
                    />
                </div>
            ),
        });
    }

    return (
        <>
            <div className={styles.ruleFilters}>
                <FilterBar
                    fields={[
                        { key: "target", label: search("targetField") },
                        {
                            key: "kind",
                            label: search("kindField"),
                            options: ruleKinds.map((value) => ({ value, label: search(value) })),
                        },
                    ]}
                    label={search("label")}
                    placeholder={search("placeholder")}
                    validate={(value) => {
                        const { issue } = parseRuleSearch(value);
                        return issue ? search(`errors.${issue}`) : undefined;
                    }}
                    value={query}
                    onChange={setQuery}
                    onSearch={() => setApplied(query)}
                />
                <ActionMenu>
                    <ActionMenu.Button
                        variant="invisible"
                        size="medium"
                        className={styles.roleButton}
                        aria-label={t("filterKindAriaLabel")}
                    >
                        <span className={styles.roleLabel}>
                            {parsed.filters.kind === "all"
                                ? t("allKinds")
                                : t(kindLabelKeys[parsed.filters.kind])}
                        </span>
                    </ActionMenu.Button>
                </ActionMenu>
                {canManage && (
                    <Button
                        variant="primary"
                        leadingVisual={PlusIcon}
                        disabled={!result.data || result.isPlaceholderData}
                        onClick={() => {
                            setError(null);
                            setCreateOpen(true);
                        }}
                    >
                        {t("newRule")}
                    </Button>
                )}
            </div>
            <DirectoryResults result={result}>
                <AdminDataTable
                    ariaLabel={t("listAriaLabel")}
                    data={rules}
                    columns={columns}
                    emptyTitle={filtered ? t("emptyFilteredTitle") : t("emptyTitle")}
                    emptyDescription={filtered ? t("emptyFilteredDesc") : t("emptyDesc")}
                />
            </DirectoryResults>
            {createOpen ? (
                <FormDialog
                    title={t("createTitle")}
                    subtitle={t("createSubtitle")}
                    confirmLabel={t("createConfirm")}
                    pending={pending}
                    confirmDisabled={!targetValid}
                    width="xlarge"
                    onCancel={() => {
                        if (!pending) {
                            setCreateOpen(false);
                            setKind("github_team");
                            setGithubUserId("");
                            setGithubOrgSlug("");
                            setGithubTeamSlug("");
                            setRole("viewer");
                            setError(null);
                        }
                    }}
                    onConfirm={() => {
                        void createRule();
                    }}
                >
                    <div className="gh-dialog-stack">
                        {error ? (
                            <Banner
                                variant="critical"
                                title={error}
                            />
                        ) : null}
                        <FormControl disabled={pending}>
                            <FormControl.Label>{t("matchKindLabel")}</FormControl.Label>
                            <SegmentedControl
                                aria-label={t("kindAriaLabel")}
                                fullWidth
                                onChange={(index) => {
                                    if (pending) {
                                        return;
                                    }
                                    const kinds: AccessRuleDto["kind"][] = [
                                        "github_team",
                                        "github_org",
                                        "github_user",
                                    ];
                                    const nextKind = kinds[index];
                                    if (nextKind) {
                                        setKind(nextKind);
                                    }
                                }}
                            >
                                <SegmentedControl.Button selected={kind === "github_team"}>
                                    {t("kindGithubTeam")}
                                </SegmentedControl.Button>
                                <SegmentedControl.Button selected={kind === "github_org"}>
                                    {t("kindGithubOrg")}
                                </SegmentedControl.Button>
                                <SegmentedControl.Button selected={kind === "github_user"}>
                                    {t("kindGithubUser")}
                                </SegmentedControl.Button>
                            </SegmentedControl>
                            <FormControl.Caption>
                                {kind === "github_team"
                                    ? t("kindTeamCaption")
                                    : kind === "github_org"
                                      ? t("kindOrgCaption")
                                      : t("kindUserCaption")}
                            </FormControl.Caption>
                        </FormControl>

                        {kind === "github_user" ? (
                            <FormControl disabled={pending}>
                                <FormControl.Label>{t("githubIdLabel")}</FormControl.Label>
                                <TextInput
                                    block
                                    inputMode="numeric"
                                    placeholder={t("githubIdPlaceholder")}
                                    value={githubUserId}
                                    onChange={(event) => setGithubUserId(event.target.value)}
                                />
                                <FormControl.Caption>{t("githubIdCaption")}</FormControl.Caption>
                            </FormControl>
                        ) : kind === "github_org" ? (
                            <FormControl disabled={pending}>
                                <FormControl.Label>{t("orgSlugLabel")}</FormControl.Label>
                                <TextInput
                                    block
                                    placeholder="acme"
                                    value={githubOrgSlug}
                                    onChange={(event) => setGithubOrgSlug(event.target.value)}
                                />
                                <FormControl.Caption>
                                    {t.rich("orgSlugCaptionExample", {
                                        code: (chunks) => <code className="gh-code">{chunks}</code>,
                                    })}
                                </FormControl.Caption>
                            </FormControl>
                        ) : (
                            <div className="dialog-grid-2">
                                <FormControl disabled={pending}>
                                    <FormControl.Label>{t("orgSlugLabel")}</FormControl.Label>
                                    <TextInput
                                        block
                                        placeholder="acme"
                                        value={githubOrgSlug}
                                        onChange={(event) => setGithubOrgSlug(event.target.value)}
                                    />
                                    <FormControl.Caption>
                                        {t("orgSlugCaptionTeam")}
                                    </FormControl.Caption>
                                </FormControl>
                                <FormControl disabled={pending}>
                                    <FormControl.Label>{t("teamSlugLabel")}</FormControl.Label>
                                    <TextInput
                                        block
                                        placeholder="release"
                                        value={githubTeamSlug}
                                        onChange={(event) => setGithubTeamSlug(event.target.value)}
                                    />
                                    <FormControl.Caption>
                                        {t("teamSlugCaption")}
                                    </FormControl.Caption>
                                </FormControl>
                            </div>
                        )}

                        <FormControl disabled={pending}>
                            <FormControl.Label>{t("colRole")}</FormControl.Label>
                            <Select
                                block
                                value={role}
                                onChange={(event) => setRole(event.target.value as OrgRole)}
                            >
                                {orgRoleValues.map((value) => (
                                    <Select.Option
                                        key={value}
                                        value={value}
                                    >
                                        {tRoles(value)}
                                    </Select.Option>
                                ))}
                            </Select>
                            <FormControl.Caption>
                                {tRoles(roleDescriptionKey(role))}
                            </FormControl.Caption>
                        </FormControl>
                    </div>
                </FormDialog>
            ) : null}

            {deleteTarget ? (
                <ConfirmDialog
                    title={t("deleteTitle")}
                    confirmLabel={tCommon("delete")}
                    pending={pending}
                    onCancel={() => {
                        if (!pending) {
                            setDeleteTarget(null);
                            setError(null);
                        }
                    }}
                    onConfirm={() => {
                        void deleteRule();
                    }}
                >
                    {error ? (
                        <Banner
                            variant="critical"
                            title={error}
                        />
                    ) : null}
                    <div className="gh-dialog-summary">
                        <div className="gh-dialog-kv">
                            <span className="gh-dialog-kv-label">{t("ruleKindLabel")}</span>
                            <span className="gh-dialog-kv-value">
                                {t(kindLabelKeys[deleteTarget.kind])}
                            </span>
                        </div>
                        <div className="gh-dialog-kv">
                            <span className="gh-dialog-kv-label">{t("matchTargetLabel")}</span>
                            <span className="gh-dialog-kv-value">
                                <code className="gh-code">{ruleTarget(deleteTarget)}</code>
                            </span>
                        </div>
                        <div className="gh-dialog-kv">
                            <span className="gh-dialog-kv-label">{t("colRole")}</span>
                            <span className="gh-dialog-kv-value">
                                <RoleBadge role={deleteTarget.role} />
                            </span>
                        </div>
                    </div>
                    <Text>{t("deleteDesc")}</Text>
                </ConfirmDialog>
            ) : null}
        </>
    );
}
