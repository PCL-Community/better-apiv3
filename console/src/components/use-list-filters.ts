import { useLocation, useNavigate, useRouter } from "@tanstack/react-router";
import { useMemo, useOptimistic, useTransition } from "react";

export function useListFilters() {
    const [changing, startTransition] = useTransition();
    const navigate = useNavigate();
    const router = useRouter();
    const current = useLocation({ select: (location) => location.searchStr });
    const search = useMemo(() => new URLSearchParams(current), [current]);
    const [params, setParams] = useOptimistic<URLSearchParams>(search);

    function changeFilters(changes: Record<string, string> | URLSearchParams) {
        const { pathname, searchStr } = router.state.location;
        const next = new URLSearchParams(changes instanceof URLSearchParams ? changes : searchStr);
        if (!(changes instanceof URLSearchParams)) {
            for (const [name, value] of Object.entries(changes)) {
                if (value) {
                    next.set(name, value);
                } else {
                    next.delete(name);
                }
            }
        }
        next.delete("cursor");
        startTransition(() => {
            setParams(next);
            return navigate({
                to: pathname,
                search: Object.fromEntries(next),
                replace: true,
                resetScroll: false,
                hashScrollIntoView: false,
            });
        });
    }

    return { params, changeFilters, changing };
}
