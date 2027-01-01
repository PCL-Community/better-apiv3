import { Button } from "@primer/react";
import type { UseInfiniteQueryResult } from "@tanstack/react-query";
import { type ReactNode } from "react";
import { useTranslations } from "use-intl";

import { ListResults } from "@/components/list-results";

export function DirectoryResults({
    result,
    children,
}: {
    result: Pick<
        UseInfiniteQueryResult,
        | "isPending"
        | "isPlaceholderData"
        | "isFetchNextPageError"
        | "error"
        | "refetch"
        | "isFetching"
        | "hasNextPage"
        | "fetchNextPage"
    >;
    children: ReactNode;
}) {
    const t = useTranslations("Common");
    return (
        <ListResults
            busy={result.isPending || result.isPlaceholderData}
            error={result.error}
            appendError={result.isFetchNextPageError}
            retry={() => {
                if (result.isFetchNextPageError) {
                    void result.fetchNextPage({ cancelRefetch: false });
                } else {
                    void result.refetch({ cancelRefetch: false });
                }
            }}
        >
            {children}
            {result.hasNextPage && !result.error && (
                <div style={{ textAlign: "center" }}>
                    <Button
                        disabled={result.isFetching}
                        onClick={() => void result.fetchNextPage({ cancelRefetch: false })}
                    >
                        {t("loadMore")}
                    </Button>
                </div>
            )}
        </ListResults>
    );
}
