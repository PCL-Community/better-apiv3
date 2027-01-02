import { CheckCircleIcon, PencilIcon, PeopleIcon, SkipIcon } from "@primer/octicons-react";
import {
    ActionList,
    ActionMenu,
    Avatar,
    Banner,
    IconButton,
    FormControl,
    Label,
    Select,
    Text,
    TextInput,
} from "@primer/react";
import type { Column } from "@primer/react/experimental";
import { useState } from "react";
import { useLocale, useTranslations } from "use-intl";

import { DirectoryResults } from "./directory-results";
import { FilterBar } from "@/components/filter-bar";
import { parseMemberSearch, setMemberQualifier } from "./member-search";
import styles from "./member-search.module.css";
import { AdminDataTable } from "@/components/admin-data-table";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { EmptyState } from "@/components/empty-state";
import { useFlash } from "@/components/flash";
import { FormDialog } from "@/components/form-dialog";
import { RoleBadge } from "@/components/role-badge";
import { localizeApiError } from "@/i18n/errors";
import { formatDateTime } from "@/lib/format";

import { githubId as githubIdNumber, useAccess, type MemberDto } from "./queries";
import { orgRoleValues, type OrgRole } from "./roles";

type MemberRow = MemberDto & { id: string };

export function MembersManager({
    organizationId,
    canManage,
    addOpen,
    setAddOpen,
}: {
    organizationId: string;
    canManage: boolean;
    addOpen: boolean;
    setAddOpen: (open: boolean) => void;
}) {
    const t = useTranslations("Members");
    const search = useTranslations("MemberSearch");
    const tRoles = useTranslations("Roles");
    const tApiErrors = useTranslations("ApiErrors");
    const locale = useLocale();
    const { showFlash } = useFlash();
    const [githubId, setGithubId] = useState("");
    const [addRole, setAddRole] = useState<OrgRole>("viewer");
    const [roleTarget, setRoleTarget] = useState<MemberDto | null>(null);
    const [roleValue, setRoleValue] = useState<OrgRole>("viewer");
    const [disableTarget, setDisableTarget] = useState<MemberDto | null>(null);
    const [pending, setPending] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [query, setQuery] = useState("");
    const [applied, setApplied] = useState("");
    const parsed = parseMemberSearch(query);
    const filters = parseMemberSearch(applied).filters;
    const { changeAccess, members, result } = useAccess(organizationId, {
        list: "members",
        q: filters.user || undefined,
        role: filters.role === "all" ? undefined : filters.role,
        disabled: filters.status === "all" ? undefined : filters.status === "disabled",
    });
    const filtered = !!filters.user || filters.role !== "all" || filters.status !== "all";

    const roleDescriptionKey = (role: OrgRole) => `${role}Description` as const;

    async function addMember() {
        if (pending) {
            return;
        }
        if (!/^\d+$/.test(githubId.trim())) {
            setError(t("githubIdInvalid"));
            return;
        }
        setPending(true);
        setError(null);
        try {
            await changeAccess(
                { kind: "add_member", github_id: githubIdNumber(githubId), role: addRole },
                githubId.trim(),
            );

            showFlash(t("addedFlash"), "success");
            setAddOpen(false);
            setGithubId("");
            setAddRole("viewer");
        } catch (submitError) {
            setError(localizeApiError(submitError, tApiErrors, t("addFailed")));
        } finally {
            setPending(false);
        }
    }

    async function updateRole() {
        if (!roleTarget || pending) {
            return;
        }
        setPending(true);
        setError(null);
        try {
            await changeAccess(
                {
                    kind: "set_member",
                    identity: roleTarget.userId,
                    role: roleValue,
                    disabled: !!roleTarget.disabledAt,
                },
                roleTarget.name,
            );

            showFlash(t("roleUpdatedFlash"), "success");
            setRoleTarget(null);
        } catch (submitError) {
            setError(localizeApiError(submitError, tApiErrors, t("roleUpdateFailed")));
        } finally {
            setPending(false);
        }
    }

    async function toggleDisabled() {
        if (!disableTarget || pending) {
            return;
        }
        setPending(true);
        setError(null);
        try {
            const nextDisabled = !disableTarget.disabledAt;

            await changeAccess(
                {
                    kind: "set_member",
                    identity: disableTarget.userId,
                    role: disableTarget.explicitRole,
                    disabled: nextDisabled,
                },
                disableTarget.name,
            );
            showFlash(nextDisabled ? t("disabledFlash") : t("restoredFlash"), "success");
            setDisableTarget(null);
        } catch (submitError) {
            setError(localizeApiError(submitError, tApiErrors, t("statusUpdateFailed")));
        } finally {
            setPending(false);
        }
    }

    const filteredRows: MemberRow[] = members.map((member) => ({ ...member, id: member.userId }));

    const columns: Column<MemberRow>[] = [
        {
            id: "member",
            header: t("colMember"),
            rowHeader: true,
            renderCell: (member) => (
                <span style={{ display: "inline-flex", alignItems: "center", gap: 10 }}>
                    {member.image ? (
                        <Avatar
                            src={member.image}
                            alt=""
                            size={28}
                        />
                    ) : (
                        <span
                            style={{
                                width: 28,
                                height: 28,
                                borderRadius: "50%",
                                background: "var(--bgColor-neutral-muted)",
                                display: "inline-flex",
                                alignItems: "center",
                                justifyContent: "center",
                                fontSize: 12,
                                fontWeight: 600,
                            }}
                        >
                            {member.name.slice(0, 1).toUpperCase()}
                        </span>
                    )}
                    <span style={{ display: "grid", gap: 2 }}>
                        <Text weight="semibold">{member.name}</Text>
                        <Text
                            size="small"
                            style={{ color: "var(--fgColor-muted)" }}
                        >
                            {member.email}
                        </Text>
                    </span>
                </span>
            ),
        },
        {
            id: "explicitRole",
            header: t("colExplicitRole"),
            renderCell: (member) =>
                member.explicitRole ? (
                    <RoleBadge role={member.explicitRole} />
                ) : (
                    <Text
                        size="small"
                        style={{ color: "var(--fgColor-muted)" }}
                    >
                        {t("unset")}
                    </Text>
                ),
        },
        {
            id: "grantRoles",
            header: t("colGithubGrants"),
            renderCell: (member) =>
                member.grantRoles.length === 0 ? (
                    <Text
                        size="small"
                        style={{ color: "var(--fgColor-muted)" }}
                    >
                        —
                    </Text>
                ) : (
                    <span style={{ display: "inline-flex", gap: 4, flexWrap: "wrap" }}>
                        {member.grantRoles.map((role) => (
                            <Label
                                key={role}
                                variant="accent"
                            >
                                {tRoles(role)}
                            </Label>
                        ))}
                    </span>
                ),
        },
        {
            id: "effectiveRole",
            header: t("colEffectiveRole"),
            renderCell: (member) => <RoleBadge role={member.effectiveRole} />,
        },
        {
            id: "status",
            header: t("colStatus"),
            renderCell: (member) => (
                <Label variant={member.disabledAt ? "danger" : "success"}>
                    {member.disabledAt ? t("statusDisabled") : t("statusActive")}
                </Label>
            ),
        },
        {
            id: "lastVerifiedAt",
            header: t("colLastVerified"),
            renderCell: (member) => (
                <Text
                    size="small"
                    style={{ color: "var(--fgColor-muted)" }}
                >
                    {formatDateTime(member.lastVerifiedAt, locale)}
                </Text>
            ),
        },
    ];

    function renderActions(member: MemberRow) {
        return (
            <div className={styles.memberActions}>
                <IconButton
                    icon={PencilIcon}
                    variant="invisible"
                    size="small"
                    aria-label={t("changeRole")}
                    disabled={!canManage || pending}
                    onClick={() => {
                        setRoleValue(member.explicitRole ?? "viewer");
                        setRoleTarget(member);
                        setError(null);
                    }}
                />
                <IconButton
                    icon={member.disabledAt ? CheckCircleIcon : SkipIcon}
                    variant="invisible"
                    size="small"
                    aria-label={member.disabledAt ? t("restoreMember") : t("disableMember")}
                    disabled={!canManage || pending}
                    className={member.disabledAt ? undefined : styles.disableAction}
                    onClick={() => {
                        setDisableTarget(member);
                        setError(null);
                    }}
                />
            </div>
        );
    }

    columns.push({
        id: "actions",
        header: "",
        renderCell: renderActions,
    });

    return (
        <>
            <FilterBar
                fields={[
                    { key: "user", label: search("userField") },
                    {
                        key: "role",
                        label: search("roleField"),
                        options: orgRoleValues.map((value) => ({ value, label: tRoles(value) })),
                    },
                    {
                        key: "status",
                        label: search("statusField"),
                        options: (["active", "disabled"] as const).map((value) => ({
                            value,
                            label: search(value),
                        })),
                    },
                ]}
                label={search("label")}
                placeholder={search("placeholder")}
                validate={(value) => {
                    const { issue } = parseMemberSearch(value);
                    return issue ? search(`errors.${issue}`) : undefined;
                }}
                value={query}
                onChange={setQuery}
                onSearch={() => setApplied(query)}
            />
            <div className={styles.results}>
                <div className={styles.toolbar}>
                    <div
                        className={styles.statuses}
                        role="group"
                        aria-label={t("filterStatusAriaLabel")}
                    >
                        {(["all", "active", "disabled"] as const).map((status) => (
                            <button
                                key={status}
                                type="button"
                                aria-pressed={parsed.filters.status === status}
                                onClick={() =>
                                    setQuery(setMemberQualifier(query, "status", status))
                                }
                            >
                                {status === "all" ? (
                                    <PeopleIcon size={16} />
                                ) : status === "active" ? (
                                    <CheckCircleIcon size={16} />
                                ) : (
                                    <SkipIcon size={16} />
                                )}
                                {t(
                                    status === "all"
                                        ? "allStatuses"
                                        : status === "active"
                                          ? "statusActive"
                                          : "statusDisabled",
                                )}
                            </button>
                        ))}
                    </div>
                    <ActionMenu>
                        <ActionMenu.Button
                            variant="invisible"
                            size="medium"
                            className={styles.roleButton}
                            aria-label={t("filterRoleAriaLabel")}
                        >
                            <span className={styles.roleLabel}>
                                {parsed.filters.role === "all"
                                    ? t("allRoles")
                                    : tRoles(parsed.filters.role)}
                            </span>
                        </ActionMenu.Button>
                        <ActionMenu.Overlay align="end">
                            <ActionList selectionVariant="single">
                                <ActionList.Group>
                                    <ActionList.GroupHeading>
                                        {t("colEffectiveRole")}
                                    </ActionList.GroupHeading>
                                    {(["all", ...orgRoleValues] as const).map((role) => (
                                        <ActionList.Item
                                            key={role}
                                            selected={parsed.filters.role === role}
                                            onSelect={() =>
                                                setQuery(setMemberQualifier(query, "role", role))
                                            }
                                        >
                                            {role === "all" ? t("allRoles") : tRoles(role)}
                                        </ActionList.Item>
                                    ))}
                                </ActionList.Group>
                            </ActionList>
                        </ActionMenu.Overlay>
                    </ActionMenu>
                </div>
                <DirectoryResults result={result}>
                    <div className="desktop-only">
                        <AdminDataTable
                            ariaLabel={t("listAriaLabel")}
                            data={filteredRows}
                            columns={columns}
                            getRowId={(member) => member.userId}
                            emptyTitle={filtered ? t("emptyFilteredTitle") : t("emptyTitle")}
                            emptyDescription={filtered ? t("emptyFilteredDesc") : t("emptyDesc")}
                        />
                    </div>
                    <div className="mobile-only">
                        <div style={{ display: "grid", gap: 8 }}>
                            {filteredRows.length === 0 ? (
                                <EmptyState
                                    variant="plain"
                                    title={filtered ? t("emptyFilteredTitle") : t("emptyTitle")}
                                    description={filtered ? t("emptyFilteredDesc") : t("emptyDesc")}
                                />
                            ) : (
                                <div className="mobile-card-list">
                                    {filteredRows.map((member) => (
                                        <div
                                            key={member.userId}
                                            className="mobile-card-row"
                                        >
                                            <div
                                                style={{
                                                    display: "flex",
                                                    alignItems: "center",
                                                    gap: 8,
                                                }}
                                            >
                                                {member.image ? (
                                                    <Avatar
                                                        src={member.image}
                                                        alt=""
                                                        size={28}
                                                    />
                                                ) : (
                                                    <span
                                                        style={{
                                                            width: 28,
                                                            height: 28,
                                                            borderRadius: "50%",
                                                            background:
                                                                "var(--bgColor-neutral-muted)",
                                                            display: "inline-flex",
                                                            alignItems: "center",
                                                            justifyContent: "center",
                                                            fontSize: 12,
                                                            fontWeight: 600,
                                                        }}
                                                    >
                                                        {member.name.slice(0, 1).toUpperCase()}
                                                    </span>
                                                )}
                                                <div style={{ minWidth: 0 }}>
                                                    <Text weight="semibold">{member.name}</Text>
                                                    <br />
                                                    <Text
                                                        size="small"
                                                        style={{ color: "var(--fgColor-muted)" }}
                                                    >
                                                        {member.email}
                                                    </Text>
                                                </div>
                                            </div>
                                            <div
                                                style={{
                                                    display: "flex",
                                                    gap: 6,
                                                    flexWrap: "wrap",
                                                }}
                                            >
                                                <RoleBadge role={member.effectiveRole} />
                                                <Label
                                                    variant={
                                                        member.disabledAt ? "danger" : "success"
                                                    }
                                                >
                                                    {member.disabledAt
                                                        ? t("statusDisabled")
                                                        : t("statusActive")}
                                                </Label>
                                            </div>
                                            {renderActions(member)}
                                        </div>
                                    ))}
                                </div>
                            )}
                        </div>
                    </div>
                </DirectoryResults>
            </div>
            {addOpen ? (
                <FormDialog
                    title={t("addMember")}
                    subtitle={t("addDialogSubtitle")}
                    confirmLabel={t("addMember")}
                    pending={pending}
                    confirmDisabled={!/^\d+$/.test(githubId.trim())}
                    onCancel={() => {
                        if (!pending) {
                            setAddOpen(false);
                            setGithubId("");
                            setAddRole("viewer");
                            setError(null);
                        }
                    }}
                    onConfirm={() => {
                        void addMember();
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
                            <FormControl.Label>{t("githubIdLabel")}</FormControl.Label>
                            <TextInput
                                block
                                inputMode="numeric"
                                placeholder={t("githubIdPlaceholder")}
                                value={githubId}
                                onChange={(event) => setGithubId(event.target.value)}
                            />
                            <FormControl.Caption>{t("githubIdCaption")}</FormControl.Caption>
                        </FormControl>
                        <FormControl disabled={pending}>
                            <FormControl.Label>{t("roleLabel")}</FormControl.Label>
                            <Select
                                block
                                value={addRole}
                                onChange={(event) => setAddRole(event.target.value as OrgRole)}
                            >
                                {orgRoleValues.map((role) => (
                                    <Select.Option
                                        key={role}
                                        value={role}
                                    >
                                        {tRoles(role)}
                                    </Select.Option>
                                ))}
                            </Select>
                            <FormControl.Caption>
                                {tRoles(roleDescriptionKey(addRole))}
                            </FormControl.Caption>
                        </FormControl>
                    </div>
                </FormDialog>
            ) : null}

            {roleTarget ? (
                <FormDialog
                    title={t("editRoleTitle")}
                    subtitle={t("editRoleSubtitle")}
                    confirmLabel={t("saveRole")}
                    pending={pending}
                    onCancel={() => {
                        if (!pending) {
                            setRoleTarget(null);
                            setError(null);
                        }
                    }}
                    onConfirm={() => {
                        void updateRole();
                    }}
                >
                    <div className="gh-dialog-stack">
                        {error ? (
                            <Banner
                                variant="critical"
                                title={error}
                            />
                        ) : null}
                        <div className="gh-dialog-summary">
                            <div className="gh-dialog-kv">
                                <span className="gh-dialog-kv-label">{t("colMember")}</span>
                                <span className="gh-dialog-kv-value">{roleTarget.name}</span>
                            </div>
                            <div className="gh-dialog-kv">
                                <span className="gh-dialog-kv-label">{t("emailLabel")}</span>
                                <span className="gh-dialog-kv-value">{roleTarget.email}</span>
                            </div>
                            <div className="gh-dialog-kv">
                                <span className="gh-dialog-kv-label">
                                    {t("currentEffectiveRole")}
                                </span>
                                <span className="gh-dialog-kv-value">
                                    <RoleBadge role={roleTarget.effectiveRole} />
                                </span>
                            </div>
                        </div>
                        <FormControl disabled={pending}>
                            <FormControl.Label>{t("colExplicitRole")}</FormControl.Label>
                            <Select
                                block
                                value={roleValue}
                                onChange={(event) => setRoleValue(event.target.value as OrgRole)}
                            >
                                {orgRoleValues.map((role) => (
                                    <Select.Option
                                        key={role}
                                        value={role}
                                    >
                                        {tRoles(role)}
                                    </Select.Option>
                                ))}
                            </Select>
                            <FormControl.Caption>
                                {tRoles(roleDescriptionKey(roleValue))}
                            </FormControl.Caption>
                        </FormControl>
                    </div>
                </FormDialog>
            ) : null}

            {disableTarget ? (
                <ConfirmDialog
                    title={
                        disableTarget.disabledAt ? t("restoreAccessTitle") : t("disableAccessTitle")
                    }
                    confirmLabel={
                        disableTarget.disabledAt
                            ? t("restoreAccessConfirm")
                            : t("disableAccessConfirm")
                    }
                    confirmButtonType={disableTarget.disabledAt ? "primary" : "danger"}
                    pending={pending}
                    onCancel={() => {
                        if (!pending) {
                            setDisableTarget(null);
                            setError(null);
                        }
                    }}
                    onConfirm={() => {
                        void toggleDisabled();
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
                            <span className="gh-dialog-kv-label">{t("colMember")}</span>
                            <span className="gh-dialog-kv-value">{disableTarget.name}</span>
                        </div>
                        <div className="gh-dialog-kv">
                            <span className="gh-dialog-kv-label">{t("currentRole")}</span>
                            <span className="gh-dialog-kv-value">
                                <RoleBadge role={disableTarget.effectiveRole} />
                            </span>
                        </div>
                    </div>
                    <Text>
                        {disableTarget.disabledAt ? t("restoreAccessDesc") : t("disableAccessDesc")}
                    </Text>
                </ConfirmDialog>
            ) : null}
        </>
    );
}
