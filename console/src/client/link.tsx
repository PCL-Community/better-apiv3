import type { ComponentProps } from "react";

type Props = ComponentProps<"a"> & { href: string; scroll?: boolean };

export default function ConsoleLink({ scroll, ...props }: Props) {
    return (
        <a
            {...props}
            data-scroll={scroll}
        />
    );
}
