"use client";

import { AdminDataTable } from "@/components/admin/admin-data-table";
import { CreateAnnouncementButton } from "@/components/admin/create-announcement-button";
import { ListToolbar } from "@/components/admin/list-toolbar";
import { formatDateTime } from "@/lib/format";
import type { AnnouncementDto } from "@/modules/announcements/schemas";
import { SearchIcon } from "@primer/octicons-react";
import { Label, Link, SegmentedControl, Text, TextInput } from "@primer/react";
import type { Column } from "@primer/react/experimental";
import { useState } from "react";

const STATE_LABELS: Record<string, string> = {
    draft: "草稿",
    published: "已发布",
    archived: "已归档",
};

export function AnnouncementManager(
    {
        organizationId,
        projectId,
        defaultLocale,
        supportedLocaleCount,
        announcements,
        canManage,
    }: {
        organizationId: string;
        projectId: string;
        defaultLocale: string;
        supportedLocaleCount: number;
        announcements: AnnouncementDto[];
        canManage: boolean;
    },
) {
    const [state, setState] = useState<"all" | "draft" | "published" | "archived">("all");
    const [query, setQuery] = useState("");

    const filtered = announcements.filter((announcement) => {
        if (state !== "all" && announcement.state !== state) {
            return false;
        }
        if (!query.trim()) {
            return true;
        }
        const title =
            announcement.translations.find((translation) => translation.locale === defaultLocale)
                ?.title ?? "";
        return title.toLowerCase().includes(query.trim().toLowerCase());
    });

    const columns: Column<AnnouncementDto>[] = [
        {
            id: "title",
            header: "标题",
            rowHeader: true,
            renderCell: (announcement) => {
                const title = announcement.translations.find(
                    (translation) => translation.locale === defaultLocale,
                )?.title;
                return (
                    <Link
                        href={`/admin/organizations/${organizationId}/projects/${projectId}/announcements/${announcement.id}`}
                    >
            <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
              {title ?? "缺少默认语言内容"}
                {!title
                    ? <Label variant="attention">缺少默认语言</Label>
                    : null}
            </span>
                    </Link>
                );
            },
        },
        {
            id: "state",
            header: "状态",
            renderCell: (announcement) => (
                <Label
                    variant={
                        announcement.state === "published"
                            ? "success"
                            : announcement.state === "archived"
                                ? "secondary"
                                : "attention"
                    }
                >
                    {STATE_LABELS[announcement.state] ?? announcement.state}
                </Label>
            ),
        },
        {
            id: "coverage",
            header: "翻译覆盖",
            renderCell: (announcement) => (
                <Text size="small">
                    {announcement.translations.length} / {supportedLocaleCount}
                </Text>
            ),
        },
        {
            id: "pinned",
            header: "置顶",
            renderCell: (announcement) => (
                announcement.pinned
                    ? "是"
                    : "否"
            ),
        },
        {
            id: "updatedAt",
            header: "更新时间",
            renderCell: (announcement) => (
                <Text size="small" style={{ color: "var(--fgColor-muted)" }}>
                    {formatDateTime(announcement.updatedAt)}
                </Text>
            ),
        },
    ];

    return (
        <div style={{ display: "grid", gap: 16 }}>
            <ListToolbar
                filters={
                    <>
                        <SegmentedControl aria-label="公告状态">
                            <SegmentedControl.Button selected={state === "all"}
                                                     onClick={() => setState("all")}>
                                全部
                            </SegmentedControl.Button>
                            <SegmentedControl.Button selected={state === "draft"}
                                                     onClick={() => setState("draft")}>
                                草稿
                            </SegmentedControl.Button>
                            <SegmentedControl.Button
                                selected={state === "published"}
                                onClick={() => setState("published")}
                            >
                                已发布
                            </SegmentedControl.Button>
                            <SegmentedControl.Button
                                selected={state === "archived"}
                                onClick={() => setState("archived")}
                            >
                                已归档
                            </SegmentedControl.Button>
                        </SegmentedControl>
                        <div style={{ flex: 1, minWidth: 220 }}>
                            <TextInput
                                block
                                leadingVisual={SearchIcon}
                                placeholder="搜索标题"
                                value={query}
                                onChange={(event) => setQuery(event.target.value)}
                            />
                        </div>
                    </>
                }
                action={
                    canManage
                        ? (
                            <CreateAnnouncementButton organizationId={organizationId}
                                                      projectId={projectId}/>
                        )
                        : null
                }
            />

            <AdminDataTable
                ariaLabel="公告列表"
                data={filtered}
                columns={columns}
                emptyTitle={announcements.length === 0
                    ? "还没有公告"
                    : "没有匹配的公告"}
                emptyDescription={
                    announcements.length === 0
                        ? "创建一条公告，先写默认语言，再补其他语言。"
                        : "调整状态筛选或搜索关键词。"
                }
            />
        </div>
    );
}
