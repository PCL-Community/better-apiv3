import { ChevronLeftIcon, ChevronRightIcon } from "@primer/octicons-react";
import { LinkButton } from "@primer/react";
import { useTranslations } from "use-intl";

import { useCursorRecovery } from "@/app/use-cursor-recovery";

import ConsoleLink from "./router-link";

type Props = {
    page: { previousCursor: string | null; nextCursor: string | null };
    pending?: boolean;
    href: (cursor: string) => string;
};

export function CursorPagination({ page, href, pending }: Props) {
    const t = useTranslations("Common");
    useCursorRecovery({ firstPage: !pending && !page.previousCursor });
    if (!page.previousCursor && !page.nextCursor) {
        return null;
    }

    return (
        <nav
            aria-label={t("pagination")}
            style={{ display: "flex", gap: 8, justifyContent: "center" }}
        >
            {page.previousCursor && (
                <LinkButton
                    as={ConsoleLink}
                    href={href(page.previousCursor)}
                    leadingVisual={ChevronLeftIcon}
                >
                    {t("previousPage")}
                </LinkButton>
            )}
            {page.nextCursor && (
                <LinkButton
                    as={ConsoleLink}
                    href={href(page.nextCursor)}
                    trailingVisual={ChevronRightIcon}
                >
                    {t("nextPage")}
                </LinkButton>
            )}
        </nav>
    );
}
