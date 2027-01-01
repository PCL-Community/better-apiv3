import { useRouter } from "@tanstack/react-router";
import React, {
    useLayoutEffect,
    useRef,
    useState,
    type ChangeEvent,
    type CompositionEvent,
} from "react";

export function useListSearch(query: string, change: (value: string) => void, resetKey = 0) {
    const [input, setInput] = useState(query);
    const router = useRouter();
    const latest = useRef({ query, change });
    const composing = useRef(false);
    const timer = useRef<number | undefined>(undefined);
    const submitted = useRef<string | null>(null);

    useLayoutEffect(() => {
        latest.current = { query, change };
    }, [query, change]);

    useLayoutEffect(() => {
        if (submitted.current !== query) {
            window.clearTimeout(timer.current);
            setInput(query);
        }
        submitted.current = null;
    }, [query, resetKey]);

    useLayoutEffect(() => {
        const cancel = () => {
            window.clearTimeout(timer.current);
            submitted.current = null;
        };
        const restore = () => {
            cancel();
            setInput(latest.current.query);
        };
        const unsubscribe = router.subscribe(
            "onBeforeNavigate",
            ({ pathChanged, fromLocation, toLocation }) => {
                const previous = new URLSearchParams(fromLocation?.searchStr);
                const next = new URLSearchParams(toLocation.searchStr);
                if (pathChanged || previous.get("tab") !== next.get("tab") || next.has("cursor")) {
                    restore();
                }
            },
        );
        window.addEventListener("popstate", restore);
        return () => {
            unsubscribe();
            cancel();
            window.removeEventListener("popstate", restore);
        };
    }, [router]);

    function update(value: string) {
        setInput(value);
        window.clearTimeout(timer.current);
        if (!composing.current) {
            timer.current = window.setTimeout(() => {
                submitted.current = value;
                latest.current.change(value);
            }, 250);
        }
    }

    return {
        value: input,
        onChange: (event: ChangeEvent<HTMLInputElement>) => update(event.currentTarget.value),
        onCompositionStart: () => {
            composing.current = true;
            window.clearTimeout(timer.current);
        },
        onCompositionEnd: (event: CompositionEvent<HTMLInputElement>) => {
            composing.current = false;
            update(event.currentTarget.value);
        },
        onKeyDown: (event: React.KeyboardEvent<HTMLInputElement>) => {
            if (event.key === "Enter" && !composing.current) {
                window.clearTimeout(timer.current);
                submitted.current = input;
                change(input);
            }
        },
    };
}
