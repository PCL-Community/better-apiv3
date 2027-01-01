import { useRouter, useSearchParams } from "@/client/navigation";
import { startTransition, useOptimistic } from "react";

export function useListFilters() {
    const router = useRouter();
    const search = useSearchParams();
    const [params, setParams] = useOptimistic<URLSearchParams>(search);

    function changeFilters(changes: Record<string, string> | URLSearchParams) {
        const url = new URL(window.location.href);
        if (changes instanceof URLSearchParams) {
            url.search = changes.toString();
        } else {
            for (const [name, value] of Object.entries(changes)) {
                if (value) {
                    url.searchParams.set(name, value);
                } else {
                    url.searchParams.delete(name);
                }
            }
        }
        startTransition(() => {
            setParams(url.searchParams);
            return router.replace(url.href, { scroll: false });
        });
    }

    return { params, changeFilters };
}
