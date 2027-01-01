import { buttonVariants } from "@/components/ui/button";
import { useTranslations } from "@/lib/i18n";
import { Link } from "react-router";

export function NotFoundPage({ message }: { message?: string }) {
    const tCommon = useTranslations("Common");
    return (
        <div className="flex flex-col items-center gap-4 py-16 text-center">
            <p className="text-5xl font-semibold text-muted-foreground">404</p>
            <p className="text-sm text-muted-foreground">{message ?? "Not found"}</p>
            <Link
                to="/admin"
                className={buttonVariants({ variant: "outline" })}
            >
                {tCommon("backToAdmin")}
            </Link>
        </div>
    );
}
