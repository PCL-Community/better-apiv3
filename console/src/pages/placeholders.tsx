import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "@/components/ui/empty";
import { PageContainer, PageHeader, usePageTitle } from "@/components/page";
import { useTranslations } from "@/lib/i18n";
import { buttonVariants } from "@/components/ui/button";
import { Link } from "react-router";

export function PlaceholderPage({ section }: { section: string }) {
    const tNav = useTranslations("Nav");
    const tCommon = useTranslations("Common");
    const title = tNav(section);
    usePageTitle(title);
    return (
        <PageContainer>
            <PageHeader title={title} />
            <Empty className="border">
                <EmptyHeader>
                    <EmptyTitle>{tCommon("comingSoonTitle")}</EmptyTitle>
                    <EmptyDescription>{tCommon("comingSoonDesc")}</EmptyDescription>
                </EmptyHeader>
            </Empty>
        </PageContainer>
    );
}

export function DocsPage({ admin }: { admin: boolean }) {
    const tNav = useTranslations("Nav");
    const tMeta = useTranslations("Meta");
    const title = tMeta("apiDocsTitle");
    usePageTitle(title);
    return (
        <PageContainer>
            <PageHeader title={title} />
            <div className="flex flex-wrap gap-2">
                <a
                    href="/v3/openapi.json"
                    target="_blank"
                    rel="noreferrer"
                    className={buttonVariants({ variant: "outline" })}
                >
                    /v3/openapi.json
                </a>
                <a
                    href="/control/openapi.json"
                    target="_blank"
                    rel="noreferrer"
                    className={buttonVariants({ variant: "outline" })}
                >
                    /control/openapi.json
                </a>
                <Link
                    to={admin ? "/admin" : "/login"}
                    className={buttonVariants({ variant: "ghost" })}
                >
                    {tNav("allOrgs")}
                </Link>
            </div>
        </PageContainer>
    );
}
