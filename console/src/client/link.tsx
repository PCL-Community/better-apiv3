import Link from "next/link";
import type { ComponentProps } from "react";
import { useRouter } from "./navigation";

export default function ConsoleLink(props: ComponentProps<typeof Link> & { href: string }) {
    const router = useRouter();

    return (
        <Link
            {...props}
            prefetch={false}
            onNavigate={(event) => {
                event.preventDefault();
                const navigate = props.replace ? router.replace : router.push;
                navigate(props.href, { scroll: props.scroll });
            }}
        />
    );
}
