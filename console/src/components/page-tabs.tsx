import Link from "./router-link";

export function PageTabs({
    label,
    items,
}: {
    label: string;
    items: { id: string; label: string; href: string; active: boolean }[];
}) {
    return (
        <nav
            aria-label={label}
            className="gh-page-tabs"
        >
            {items.map((item) => (
                <Link
                    key={item.id}
                    href={item.href}
                    aria-current={item.active ? "page" : undefined}
                    scroll={false}
                >
                    {item.label}
                </Link>
            ))}
        </nav>
    );
}
