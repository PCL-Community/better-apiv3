import { AdminDataTable } from "@/components/admin/admin-data-table";
import { ConfirmDialog } from "@/components/admin/confirm-dialog";
import { EmptyState } from "@/components/admin/empty-state";
import { useFlash } from "@/components/admin/flash";
import { FormDialog } from "@/components/admin/form-dialog";
import { ListToolbar } from "@/components/admin/list-toolbar";
import { RoleBadge } from "@/components/role-badge";
import { localizeApiError } from "@/i18n/errors";
import { changeAccess, githubId as githubIdNumber } from "@/client/accounts";
import { formatDateTime } from "@/lib/format";
import { type OrgRole, orgRoleValues } from "@/modules/access/roles";
import type { MemberDto } from "@/client/types";
import { KebabHorizontalIcon, PlusIcon, SearchIcon } from "@primer/octicons-react";
import {
    ActionList,
    ActionMenu,
    Avatar,
    Banner,
    Button,
    FormControl,
    Label,
    Select,
    Text,
    TextInput,
} from "@primer/react";
import type { Column } from "@primer/react/experimental";
import { useLocale, useTranslations } from "use-intl";
import { useRouter } from "@/client/navigation";
import { usePageQueries } from "@/client/queries";
import { useState } from "react";

type MemberRow = MemberDto & { id: string };

export function MembersManager({
    organizationId,
    members,
    canManage,
}: {
    organizationId: string;
    members: MemberDto[];
    canManage: boolean;
}) {
    const t = useTranslations("Members");
    const tRoles = useTranslations("Roles");
    const tApiErrors = useTranslations("ApiErrors");
    const locale = useLocale();
    const router = useRouter();
    const { read } = usePageQueries();
    const { showFlash } = useFlash();
    const [addOpen, setAddOpen] = useState(false);
    const [githubId, setGithubId] = useState("");
    const [addRole, setAddRole] = useState<OrgRole>("viewer");
    const [roleTarget, setRoleTarget] = useState<MemberDto | null>(null);
    const [roleValue, setRoleValue] = useState<OrgRole>("viewer");
    const [disableTarget, setDisableTarget] = useState<MemberDto | null>(null);
    const [pending, setPending] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [query, setQuery] = useState("");
    const [roleFilter, setRoleFilter] = useState<"all" | OrgRole>("all");
    const [statusFilter, setStatusFilter] = useState<"all" | "active" | "disabled">("all");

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
                read,
                organizationId,
                { kind: "add_member", github_id: githubIdNumber(githubId), role: addRole },
                githubId.trim(),
            );

            showFlash(t("addedFlash"), "success");
            setAddOpen(false);
            setGithubId("");
            setAddRole("viewer");
            router.refresh();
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
                read,
                organizationId,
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
            router.refresh();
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
                read,
                organizationId,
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
            router.refresh();
        } catch (submitError) {
            setError(localizeApiError(submitError, tApiErrors, t("statusUpdateFailed")));
        } finally {
            setPending(false);
        }
    }

    const rows: MemberRow[] = members.map((member) => ({ ...member, id: member.userId }));
    const filteredRows = rows.filter((member) => {
        const value = query.trim().toLowerCase();
        return (value
            && !member.name.toLowerCase().includes(value)
            && !member.email.toLowerCase().includes(value))
            || (roleFilter !== "all" && member.effectiveRole !== roleFilter)
            || (statusFilter === "active" && member.disabledAt)
            ? false
            : !(statusFilter === "disabled" && !member.disabledAt);
    });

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
            <ActionMenu>
                <ActionMenu.Anchor>
                    <Button
                        variant="invisible"
                        aria-label={t("manageAriaLabel", { name: member.name })}
                        leadingVisual={KebabHorizontalIcon}
                    />
                </ActionMenu.Anchor>
                <ActionMenu.Overlay>
                    <ActionList>
                        <ActionList.Item
                            onSelect={() => {
                                setRoleValue(member.explicitRole ?? "viewer");
                                setRoleTarget(member);
                                setError(null);
                            }}
                        >
                            {t("changeRole")}
                        </ActionList.Item>
                        <ActionList.Divider />
                        <ActionList.Item
                            variant="danger"
                            onSelect={() => {
                                setDisableTarget(member);
                                setError(null);
                            }}
                        >
                            {member.disabledAt ? t("restoreMember") : t("disableMember")}
                        </ActionList.Item>
                    </ActionList>
                </ActionMenu.Overlay>
            </ActionMenu>
        );
    }

    if (canManage) {
        columns.push({
            id: "actions",
            header: "",
            renderCell: renderActions,
        });
    }

    return (
        <>
            <ListToolbar
                filters={
                    <>
                        <TextInput
                            className="filter-bar-search"
                            aria-label={t("searchAriaLabel")}
                            leadingVisual={SearchIcon}
                            placeholder={t("searchPlaceholder")}
                            value={query}
                            onChange={(event) => setQuery(event.target.value)}
                        />
                        <Select
                            aria-label={t("filterRoleAriaLabel")}
                            value={roleFilter}
                            onChange={(event) =>
                                setRoleFilter(event.target.value as "all" | OrgRole)
                            }
                        >
                            <Select.Option value="all">{t("allRoles")}</Select.Option>
                            {orgRoleValues.map((role) => (
                                <Select.Option
                                    key={role}
                                    value={role}
                                >
                                    {tRoles(role)}
                                </Select.Option>
                            ))}
                        </Select>
                        <Select
                            aria-label={t("filterStatusAriaLabel")}
                            value={statusFilter}
                            onChange={(event) =>
                                setStatusFilter(event.target.value as "all" | "active" | "disabled")
                            }
                        >
                            <Select.Option value="all">{t("allStatuses")}</Select.Option>
                            <Select.Option value="active">{t("statusActive")}</Select.Option>
                            <Select.Option value="disabled">{t("statusDisabled")}</Select.Option>
                        </Select>
                        <Button
                            variant="invisible"
                            onClick={() => {
                                setQuery("");
                                setRoleFilter("all");
                                setStatusFilter("all");
                            }}
                        >
                            {t("clearFilters")}
                        </Button>
                    </>
                }
                action={
                    canManage ? (
                        <Button
                            variant="primary"
                            leadingVisual={PlusIcon}
                            onClick={() => {
                                setError(null);
                                setAddOpen(true);
                            }}
                        >
                            {t("addMember")}
                        </Button>
                    ) : null
                }
            />
            <div className="desktop-only">
                <AdminDataTable
                    ariaLabel={t("listAriaLabel")}
                    data={filteredRows}
                    columns={columns}
                    getRowId={(member) => member.userId}
                    emptyTitle={members.length === 0 ? t("emptyTitle") : t("emptyFilteredTitle")}
                    emptyDescription={
                        members.length === 0 ? t("emptyDesc") : t("emptyFilteredDesc")
                    }
                />
            </div>
            <div className="mobile-only">
                <div style={{ display: "grid", gap: 8 }}>
                    {filteredRows.length === 0 ? (
                        <EmptyState
                            variant="plain"
                            title={members.length === 0 ? t("emptyTitle") : t("emptyFilteredTitle")}
                            description={
                                members.length === 0 ? t("emptyDesc") : t("emptyFilteredDesc")
                            }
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
                                    <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                                        <RoleBadge role={member.effectiveRole} />
                                        <Label variant={member.disabledAt ? "danger" : "success"}>
                                            {member.disabledAt
                                                ? t("statusDisabled")
                                                : t("statusActive")}
                                        </Label>
                                    </div>
                                    {canManage ? <div>{renderActions(member)}</div> : null}
                                </div>
                            ))}
                        </div>
                    )}
                </div>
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
