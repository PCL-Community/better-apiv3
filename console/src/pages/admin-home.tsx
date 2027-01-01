import { Button } from "@/components/ui/button";
import {
    Empty,
    EmptyContent,
    EmptyDescription,
    EmptyHeader,
    EmptyMedia,
    EmptyTitle,
} from "@/components/ui/empty";
import {
    Table,
    TableBody,
    TableCell,
    TableHead,
    TableHeader,
    TableRow,
} from "@/components/ui/table";
import { LoadingState, PageContainer, RoleBadge, usePageTitle } from "@/components/page";
import { accountQuery } from "@/lib/data";
import { formatDateTime } from "@/lib/format";
import { useLocale, useTranslations } from "@/lib/i18n";
import { useQuery } from "@tanstack/react-query";
import { Building2Icon, CheckIcon, CopyIcon } from "lucide-react";
import { useState } from "react";
import { Link } from "react-router";

export function AdminHomePage() {
    const t = useTranslations("Orgs");
    const tCommon = useTranslations("Common");
    const locale = useLocale();
    const { data: account } = useQuery(accountQuery);
    const [copied, setCopied] = useState(false);
    usePageTitle(t("title"));

    if (!account) {
        return <LoadingState />;
    }

    const organizations = account.organizations;
    const command = `apiv3ctl bootstrap ${account.user.github_id} <slug> "${t("bootstrapOrgNamePlaceholder")}"`;

    async function copyCommand() {
        try {
            await navigator.clipboard.writeText(command);
            setCopied(true);
            setTimeout(() => setCopied(false), 2000);
        } catch {
            setCopied(false);
        }
    }

    return (
        <PageContainer>
            <h1 className="border-b pb-4 text-xl font-semibold tracking-tight">{t("title")}</h1>
            <div className="pt-4">
                {organizations.length === 0 ? (
                    <Empty className="border">
                        <EmptyHeader>
                            <EmptyMedia variant="icon">
                                <Building2Icon />
                            </EmptyMedia>
                            <EmptyTitle>{t("emptyTitle")}</EmptyTitle>
                            <EmptyDescription>{t("emptyDesc")}</EmptyDescription>
                        </EmptyHeader>
                        <EmptyContent>
                            <pre className="max-w-full overflow-x-auto rounded-lg border bg-muted px-4 py-3 text-left text-xs">
                                {command}
                            </pre>
                            <Button
                                variant="outline"
                                size="sm"
                                onClick={copyCommand}
                            >
                                {copied ? <CheckIcon /> : <CopyIcon />}
                                {copied ? tCommon("copied") : tCommon("copyCommand")}
                            </Button>
                        </EmptyContent>
                    </Empty>
                ) : (
                    <div className="overflow-hidden rounded-lg border">
                        <Table>
                            <TableHeader>
                                <TableRow>
                                    <TableHead className="w-[28%]">{t("colOrg")}</TableHead>
                                    <TableHead className="w-[20%]">{t("colSlug")}</TableHead>
                                    <TableHead className="w-[16%]">{t("colRole")}</TableHead>
                                    <TableHead className="w-[16%]">
                                        {t("colPolicyVersion")}
                                    </TableHead>
                                    <TableHead>{t("colUpdatedAt")}</TableHead>
                                </TableRow>
                            </TableHeader>
                            <TableBody>
                                {organizations.map((org) => (
                                    <TableRow key={org.id}>
                                        <TableCell>
                                            <Link
                                                to={`/admin/organizations/${org.id}`}
                                                className="font-medium text-link hover:underline"
                                            >
                                                {org.name}
                                            </Link>
                                        </TableCell>
                                        <TableCell>
                                            <code className="rounded bg-muted px-1.5 py-0.5 text-xs">
                                                {org.slug}
                                            </code>
                                        </TableCell>
                                        <TableCell>
                                            <RoleBadge role={org.role} />
                                        </TableCell>
                                        <TableCell className="tabular-nums">
                                            {org.policy_version}
                                        </TableCell>
                                        <TableCell className="text-muted-foreground">
                                            {formatDateTime(org.updated_at, locale)}
                                        </TableCell>
                                    </TableRow>
                                ))}
                            </TableBody>
                        </Table>
                    </div>
                )}
            </div>
        </PageContainer>
    );
}
