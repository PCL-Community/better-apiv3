import { AlertIcon, SearchIcon, XCircleFillIcon } from "@primer/octicons-react";
import { IconButton } from "@primer/react";
import { Fragment, useId, useRef, useState } from "react";
import { useTranslations } from "use-intl";

import { filterCompletions, filterQueryTokens, type FilterField } from "./filter-query";
import styles from "./filter-bar.module.css";

function HighlightedQuery({ value }: { value: string }) {
    const matches = [...value.matchAll(/\b([a-zA-Z][\w-]*):("[^"]*"|[^\s"]+)/g)];
    let end = 0;
    return (
        <>
            {matches.map((match) => {
                const start = match.index;
                const before = value.slice(end, start);
                end = start + match[0].length;
                return (
                    <Fragment key={start}>
                        {before}
                        {match[1]}:<mark>{match[2]}</mark>
                    </Fragment>
                );
            })}
            {value.slice(end)}
        </>
    );
}

export function FilterBarInput({
    value,
    onChange: onValueChange,
    onSearch,
    fields,
    label,
    placeholder,
    maxLength = 4096,
    validate,
}: {
    fields: readonly FilterField[];
    label: string;
    placeholder?: string;
    maxLength?: number;
    value: string;
    onChange: (value: string) => void;
    onSearch: () => void;
    validate: (value: string) => string | undefined;
}) {
    const t = useTranslations("FilterBar");
    const id = useId();
    const input = useRef<HTMLInputElement>(null);
    const [open, setOpen] = useState(false);
    const [cursor, setCursor] = useState(value.length);
    const [selected, setSelected] = useState(0);
    const [left, setLeft] = useState(0);
    const [scroll, setScroll] = useState(0);
    const composing = useRef(false);
    const [isComposing, setIsComposing] = useState(false);
    const [validation, setValidation] = useState<{ query: string; issue: string } | null>(null);
    const issue = validation?.query === value ? validation.issue : undefined;
    const { token, candidates } = filterCompletions(value, cursor, fields);
    const expanded = open && !isComposing && candidates.length > 0;
    const active = Math.min(selected, Math.max(0, candidates.length - 1));

    function onChange(next: string) {
        setValidation(null);
        onValueChange(next);
    }

    function position(node: HTMLInputElement) {
        const cursor = node.selectionStart ?? node.value.length;
        setCursor(cursor);
        setScroll(node.scrollLeft);
        const current = filterQueryTokens(node.value).find(
            (token) => token.start <= cursor && token.end >= cursor,
        );
        const context = document.createElement("canvas").getContext("2d");
        if (context) {
            context.font = getComputedStyle(node).font;
            const width = context.measureText(node.value.slice(0, current?.start ?? cursor)).width;
            const menuWidth = 440;
            setLeft(
                Math.max(
                    0,
                    Math.min(
                        width + 12 - node.scrollLeft,
                        node.parentElement!.clientWidth - menuWidth - 2,
                    ),
                ),
            );
        }
    }

    function complete(index: number) {
        const candidate = candidates[index];
        if (!candidate) {
            return;
        }
        const start = token?.start ?? cursor;
        const end = token?.end ?? cursor;
        const suffix = candidate.value.endsWith(":") ? "" : " ";
        const insertion = candidate.value + suffix;
        onChange(value.slice(0, start) + insertion + value.slice(end));
        setSelected(0);
        setOpen(!suffix);
        requestAnimationFrame(() => {
            input.current?.focus();
            input.current?.setSelectionRange(start + insertion.length, start + insertion.length);
            if (input.current) {
                position(input.current);
            }
        });
    }

    return (
        <div
            className={styles.search}
            onBlur={(event) => {
                if (!event.currentTarget.contains(event.relatedTarget)) {
                    setOpen(false);
                }
            }}
        >
            <form
                className={styles.searchBox}
                onSubmit={(event) => {
                    event.preventDefault();
                    if (composing.current) {
                        return;
                    }
                    const issue = validate(value);
                    setValidation(issue ? { query: value, issue } : null);
                    setOpen(false);
                    if (!issue) {
                        onSearch();
                    }
                }}
            >
                <div
                    className={styles.highlight}
                    aria-hidden="true"
                >
                    <span style={{ transform: `translateX(${-scroll}px)` }}>
                        <HighlightedQuery value={value} />
                    </span>
                </div>
                <input
                    ref={input}
                    className={styles.input}
                    aria-label={label}
                    placeholder={placeholder ?? label}
                    role="combobox"
                    aria-autocomplete="list"
                    aria-expanded={expanded}
                    aria-controls={expanded ? `${id}-options` : undefined}
                    aria-activedescendant={expanded ? `${id}-${active}` : undefined}
                    aria-invalid={!!issue}
                    aria-describedby={issue ? `${id}-error` : undefined}
                    autoComplete="off"
                    spellCheck={false}
                    value={value}
                    maxLength={maxLength}
                    onChange={(event) => {
                        onChange(event.target.value);
                        position(event.target);
                        setSelected(0);
                        setOpen(true);
                    }}
                    onFocus={(event) => {
                        position(event.target);
                        setOpen(true);
                    }}
                    onClick={() => setOpen(true)}
                    onSelect={(event) => {
                        position(event.currentTarget);
                        setSelected(0);
                    }}
                    onScroll={(event) => position(event.currentTarget)}
                    onCompositionStart={() => {
                        composing.current = true;
                        setIsComposing(true);
                        setOpen(false);
                    }}
                    onCompositionEnd={() => {
                        composing.current = false;
                        setIsComposing(false);
                        setOpen(true);
                    }}
                    onKeyDown={(event) => {
                        if (composing.current || event.nativeEvent.isComposing) {
                            return;
                        }
                        if (event.key === "Escape") {
                            setOpen(false);
                            return;
                        }
                        if (event.key === "ArrowDown" || event.key === "ArrowUp") {
                            if (!candidates.length) {
                                return;
                            }
                            event.preventDefault();
                            setOpen(true);
                            setSelected(
                                open
                                    ? (active
                                          + (event.key === "ArrowDown" ? 1 : -1)
                                          + candidates.length)
                                          % candidates.length
                                    : 0,
                            );
                        } else if (expanded && (event.key === "Enter" || event.key === "Tab")) {
                            event.preventDefault();
                            complete(active);
                        }
                    }}
                />
                <div className={styles.searchActions}>
                    {value && (
                        <IconButton
                            type="button"
                            icon={XCircleFillIcon}
                            aria-label={t("clear")}
                            variant="invisible"
                            size="small"
                            onClick={() => {
                                onChange("");
                                setScroll(0);
                                setCursor(0);
                                setOpen(false);
                                input.current?.focus();
                            }}
                        />
                    )}
                    <IconButton
                        type="submit"
                        className={styles.submit}
                        icon={SearchIcon}
                        aria-label={label}
                        variant="invisible"
                        size="small"
                    />
                </div>
            </form>
            {expanded && (
                <div
                    className={styles.suggestions}
                    style={{ left }}
                    id={`${id}-options`}
                    role="listbox"
                    aria-label={t("suggestions")}
                >
                    {candidates.map((candidate, index) => (
                        <div
                            key={candidate.value}
                            id={`${id}-${index}`}
                            role="option"
                            aria-selected={index === active}
                            ref={(node) => {
                                if (node && index === active) {
                                    node.scrollIntoView({ block: "nearest" });
                                }
                            }}
                            className={styles.option}
                            onMouseDown={(event) => event.preventDefault()}
                            onClick={() => complete(index)}
                            onMouseEnter={() => setSelected(index)}
                        >
                            <SearchIcon size={16} />
                            {
                                <span>
                                    <strong>{candidate.value}</strong>
                                    {candidate.label !== candidate.value && (
                                        <span className={styles.optionDescription}>
                                            {" "}
                                            {candidate.label}
                                        </span>
                                    )}
                                </span>
                            }
                        </div>
                    ))}
                </div>
            )}
            {issue && (
                <div
                    id={`${id}-error`}
                    className={styles.error}
                    role="alert"
                >
                    <AlertIcon size={16} />
                    <div>
                        <strong>{t("validationTitle", { count: 1 })}</strong>
                        <ul>
                            <li>{issue}</li>
                        </ul>
                    </div>
                </div>
            )}
        </div>
    );
}
