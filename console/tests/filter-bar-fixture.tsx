// Browser-only fixture, served by Vite for filter-bar.browser.ts.
import "@primer/primitives/dist/css/functional/size/radius.css";
import "@primer/primitives/dist/css/functional/themes/light.css";
import "@primer/primitives/dist/css/functional/themes/dark.css";
import "@primer/primitives/dist/css/functional/typography/typography.css";
import "../src/app/globals.css";
import { ThemeProvider, BaseStyles } from "@primer/react";
import { useState, createElement as h } from "react";
import { createRoot } from "react-dom/client";
import { IntlProvider } from "use-intl";

import messages from "../messages/en-US.json";
import { FilterBar } from "../src/components/filter-bar";

function Fixture() {
    const [values, setValues] = useState({ q: "", state: "", channel: "" });
    const [count, setCount] = useState(0);
    return (
        <main style={{ padding: 16 }}>
            <FilterBar
                label="Search fixtures"
                textKey="q"
                values={values}
                fields={[
                    { key: "q", label: "Text", maxLength: 256 },
                    {
                        key: "state",
                        label: "Status",
                        options: [
                            { value: "published", label: "Published" },
                            { value: "draft", label: "Draft" },
                        ],
                    },
                    {
                        key: "channel",
                        label: "Channel",
                        options: [{ value: "channel-id", label: "Stable" }],
                    },
                ]}
                onSearch={({ q, state, channel }) => {
                    setValues({ q, state, channel });
                    setCount((n) => n + 1);
                }}
                action={
                    <button
                        onClick={() => setValues({ q: "restored", state: "draft", channel: "" })}
                    >
                        Restore URL filters
                    </button>
                }
            />
            <output data-testid="count">{count}</output>
            <output data-testid="values">{JSON.stringify(values)}</output>
        </main>
    );
}

createRoot(document.getElementById("root")!).render(
    h(IntlProvider, {
        locale: "en-US",
        messages,
        children: h(ThemeProvider, { children: h(BaseStyles, { children: h(Fixture) }) }),
    }),
);
