import { Button } from "@/components/ui/button";
import {
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuGroup,
    DropdownMenuLabel,
    DropdownMenuRadioGroup,
    DropdownMenuRadioItem,
    DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useLocale, useSetLocale, useTranslations, type Locale } from "@/lib/i18n";
import { ChevronDownIcon, GlobeIcon } from "lucide-react";

export const LOCALE_OPTIONS: Array<{ value: Locale; label: string; shortLabel: string }> = [
    { value: "zh-CN", label: "简体中文", shortLabel: "中文" },
    { value: "en-US", label: "English", shortLabel: "English" },
];

export function LanguageMenu({ compact = false }: { compact?: boolean }) {
    const locale = useLocale();
    const setLocale = useSetLocale();
    const tNav = useTranslations("Nav");
    const current = LOCALE_OPTIONS.find((option) => option.value === locale);

    return (
        <DropdownMenu>
            <DropdownMenuTrigger
                render={
                    <Button
                        variant="ghost"
                        className="font-normal text-muted-foreground hover:text-foreground"
                        aria-label={tNav("switchLanguage")}
                        title={tNav("switchLanguage")}
                    >
                        <GlobeIcon />
                        <span>{compact ? current?.shortLabel : (current?.label ?? locale)}</span>
                        <ChevronDownIcon className="-mr-1 text-muted-foreground" />
                    </Button>
                }
            />
            <DropdownMenuContent
                align="end"
                className="w-44 p-1.5"
            >
                <DropdownMenuGroup>
                    <DropdownMenuLabel className="px-2 pt-1 pb-2 font-normal">
                        {tNav("languageMenuHeading")}
                    </DropdownMenuLabel>
                    <DropdownMenuRadioGroup
                        value={locale}
                        onValueChange={(value) => setLocale(value as Locale)}
                    >
                        {LOCALE_OPTIONS.map((option) => (
                            <DropdownMenuRadioItem
                                key={option.value}
                                value={option.value}
                                className="gap-1.5"
                            >
                                <span>{option.label}</span>
                                <span className="text-xs text-muted-foreground">
                                    {option.value}
                                </span>
                            </DropdownMenuRadioItem>
                        ))}
                    </DropdownMenuRadioGroup>
                </DropdownMenuGroup>
            </DropdownMenuContent>
        </DropdownMenu>
    );
}
