import { useState, type ReactNode } from "react";
import { useTranslations } from "use-intl";

import { FilterBarInput } from "./filter-bar-input";
import styles from "./filter-bar.module.css";
import { formatFilterQuery, parseFilterQuery, type FilterField } from "./filter-query";

export type FilterBarProps = {
    fields: readonly FilterField[];
    label: string;
    placeholder?: string;
    maxLength?: number;
    action?: ReactNode;
    /** Reset an unsubmitted draft on pagination, history or tab navigation. */
    resetKey?: string;
} & (
    | {
          /** Controlled query for callers with draft-synchronized external controls. */
          value: string;
          onChange: (value: string) => void;
          onSearch: () => void;
          validate: (value: string) => string | undefined;
      }
    | {
          /** Applied values. Draft edits remain local until submission. */
          values: Record<string, string | undefined>;
          textKey?: string;
          onSearch: (filters: Record<string, string>) => void;
      }
);

export function FilterBar(props: FilterBarProps) {
    const t = useTranslations("FilterBar");
    const source = "values" in props ? formatFilterQuery(props.values) : props.value;
    const [draft, setDraft] = useState(source);
    const identity = `${props.resetKey ?? ""}\u0000${source}`;
    const [previous, setPrevious] = useState(identity);
    if (identity !== previous) {
        setPrevious(identity);
        setDraft(source);
    }
    const controlled = "value" in props;
    return (
        <div className={styles.bar}>
            <FilterBarInput
                fields={props.fields}
                label={props.label}
                placeholder={props.placeholder}
                maxLength={props.maxLength}
                value={controlled ? props.value : draft}
                onChange={controlled ? props.onChange : setDraft}
                validate={
                    controlled
                        ? props.validate
                        : (value) => {
                              const { issue } = parseFilterQuery(
                                  value,
                                  props.fields,
                                  props.textKey,
                              );
                              return issue ? t(`errors.${issue}`) : undefined;
                          }
                }
                onSearch={() => {
                    if ("value" in props) {
                        props.onSearch();
                    } else {
                        props.onSearch(
                            parseFilterQuery(draft, props.fields, props.textKey).filters,
                        );
                    }
                }}
            />
            {props.action ? <div className={styles.action}>{props.action}</div> : null}
        </div>
    );
}
