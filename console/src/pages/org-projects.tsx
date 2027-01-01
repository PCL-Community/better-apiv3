import { Badge } from "@/components/ui/badge";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "@/components/ui/empty";
import {
    Table,
    TableBody,
    TableCell,
    TableHead,
    TableHeader,
    TableRow,
} from "@/components/ui/table";
import { organizationQuery } from "@/lib/data";
import { formatDateTime } from "@/lib/format";
import { useLocale, useTranslations } from "@/lib/i18n";
import { useQuery } from "@tanstack/react-query";
import { Link, useParams } from "react-router";

export function OrgProjectsPage() {
    const { orgId = "" } = useParams();
    const t = useTranslations("Projects");
    const locale = useLocale();
    const { data: org } = useQuery(organizationQuery(orgId));

    if (!org) {
        return null;
    }

    return (
        <div className="space-y-4">
            <h1 className="border-b pb-4 text-xl font-semibold tracking-tight">{t("title")}</h1>
            {org.projects.length === 0 ? (
                <Empty className="border">
                    <EmptyHeader>
                        <EmptyTitle>{t("emptyTitle")}</EmptyTitle>
                        <EmptyDescription>{t("emptyDesc")}</EmptyDescription>
                    </EmptyHeader>
                </Empty>
            ) : (
                <div className="overflow-hidden rounded-lg border">
                    <Table>
                        <TableHeader>
                            <TableRow>
                                <TableHead className="w-[32%]">{t("colProject")}</TableHead>
                                <TableHead className="w-[22%]">{t("colSlug")}</TableHead>
                                <TableHead className="w-[26%]">{t("colLanguages")}</TableHead>
                                <TableHead>{t("colUpdatedAt")}</TableHead>
                            </TableRow>
                        </TableHeader>
                        <TableBody>
                            {org.projects.map((project) => (
                                <TableRow key={project.id}>
                                    <TableCell>
                                        <Link
                                            to={`/admin/organizations/${org.id}/projects/${project.id}`}
                                            className="font-medium text-link hover:underline"
                                        >
                                            {project.name}
                                        </Link>
                                    </TableCell>
                                    <TableCell>
                                        <code className="rounded bg-muted px-1.5 py-0.5 text-xs">
                                            {project.slug}
                                        </code>
                                    </TableCell>
                                    <TableCell>
                                        <div className="flex items-center gap-2">
                                            <Badge variant="outline">{project.defaultLocale}</Badge>
                                            <span className="text-sm text-muted-foreground">
                                                {t("localeCountShort", {
                                                    count: project.supportedLocales.length,
                                                })}
                                            </span>
                                        </div>
                                    </TableCell>
                                    <TableCell className="text-muted-foreground">
                                        {formatDateTime(project.updatedAt, locale)}
                                    </TableCell>
                                </TableRow>
                            ))}
                        </TableBody>
                    </Table>
                </div>
            )}
        </div>
    );
}
