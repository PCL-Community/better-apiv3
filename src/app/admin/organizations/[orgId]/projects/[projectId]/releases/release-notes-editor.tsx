"use client";

import { useFlash } from "@/components/admin/flash";
import { SUPPORTED_LOCALES } from "@/infrastructure/i18n/locales";
import { apiFetch } from "@/lib/api";
import { Button, Label, Select, Text, TextInput } from "@primer/react";
import { useEffect, useState } from "react";

type Note = {
    releaseId: string;
    locale: string;
    notesMarkdown: string;
    updatedAt: string;
};

export function ReleaseNotesEditor(
    {
        organizationId,
        projectId,
        releaseId,
        supportedLocales,
        canManage,
    }: {
        organizationId: string;
        projectId: string;
        releaseId: string;
        supportedLocales: string[];
        canManage: boolean;
    },
) {
    const { showFlash } = useFlash();
    const [notes, setNotes] = useState<Record<string, string>>({});
    const [locale, setLocale] = useState(supportedLocales[0] ?? "zh-CN");
    const [value, setValue] = useState("");
    const [pending, setPending] = useState(false);
    const [error, setError] = useState<string | null>(null);

    useEffect(() => {
        let cancelled = false;
        void apiFetch<{ items: Note[] }>(
            `/api/v3/organizations/${organizationId}/projects/${projectId}/releases/${releaseId}/notes`,
        ).then((result) => {
            if (cancelled) {
                return;
            }
            const next: Record<string, string> = {};
            for (const item of result.items) {
                next[item.locale] = item.notesMarkdown;
            }
            setNotes(next);
            setValue(next[locale] ?? "");
        }).catch(() => undefined);
        return () => {
            cancelled = true;
        };
    }, [locale, organizationId, projectId, releaseId]);

    async function save() {
        if (pending) {
            return;
        }
        setPending(true);
        setError(null);
        try {
            await apiFetch(
                `/api/v3/organizations/${organizationId}/projects/${projectId}/releases/${releaseId}/notes/${locale}`,
                { method: "PUT", body: JSON.stringify({ notesMarkdown: value }) },
            );
            setNotes((current) => (
                { ...current, [locale]: value }
            ));
            showFlash("发布说明已保存", "success");
        } catch (saveError) {
            setError(saveError instanceof Error
                ? saveError.message
                : "保存失败");
        } finally {
            setPending(false);
        }
    }

    return (
        <div
            style={{
                border: "1px solid var(--borderColor-default)",
                borderRadius: "var(--borderRadius-medium)",
                display: "grid",
                gap: 12,
                padding: 16,
            }}
        >
            <div style={{ alignItems: "center", display: "flex", gap: 8 }}>
                <Text weight="semibold">发布说明</Text>
                <Label variant="secondary">清单更新日志只使用默认语言</Label>
            </div>
            <div style={{ alignItems: "center", display: "flex", flexWrap: "wrap", gap: 8 }}>
                <Select
                    aria-label="发布说明语言"
                    value={locale}
                    onChange={(event) => {
                        const next = event.target.value;
                        setLocale(next);
                        setValue(notes[next] ?? "");
                    }}
                >
                    {SUPPORTED_LOCALES.filter((item) => supportedLocales.includes(item.code)).map((item) => (
                        <option key={item.code} value={item.code}>
                            {item.label} ({item.code})
                        </option>
                    ))}
                </Select>
                {notes[locale]
                    ? <Label variant="success">已保存</Label>
                    : <Label variant="secondary">缺失</Label>}
            </div>
            <TextInput
                as="textarea"
                block
                rows={8}
                value={value}
                disabled={!canManage || pending}
                onChange={(event) => setValue(event.target.value)}
                placeholder="支持 Markdown，原始 HTML 会被净化。"
            />
            {error
                ? <Text size="small" style={{ color: "var(--fgColor-danger)" }}>{error}</Text>
                : null}
            {canManage
                ? (
                    <div>
                        <Button variant="primary" onClick={() => void save()} loading={pending}>
                            保存发布说明
                        </Button>
                    </div>
                )
                : null}
        </div>
    );
}
