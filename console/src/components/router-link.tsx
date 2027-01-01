import { Link } from "@tanstack/react-router";
import type { ComponentProps } from "react";

import { parseSearch } from "@/app/navigation";

type Props = ComponentProps<"a"> & { scroll?: boolean };

export default function ConsoleLink({ href, scroll = true, ...props }: Props) {
    if (
        !href
        || !href.startsWith("/admin")
        || props.download
        || (props.target && props.target !== "_self")
    ) {
        return (
            <a
                href={href}
                {...props}
            />
        );
    }
    const url = new URL(href, location.origin);

    return (
        <Link
            {...props}
            to={url.pathname}
            search={parseSearch(url.search)}
            hash={url.hash.slice(1)}
            activeProps={{}}
            activeOptions={{ exact: true }}
            resetScroll={scroll}
            hashScrollIntoView={scroll}
        />
    );
}
