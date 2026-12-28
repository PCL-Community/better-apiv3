"use client";

import { useTranslations } from "next-intl";

export default function AdminLoading() {
    const t = useTranslations("Common");
    return (
        <div
            className="admin-content"
            aria-busy="true"
            aria-label={t("loadingAriaLabel")}
        >
            <div className="admin-skeleton">
                <div className="admin-skeleton-line admin-skeleton-breadcrumb" />
                <div className="admin-skeleton-line admin-skeleton-title" />
                <div className="admin-skeleton-line admin-skeleton-toolbar" />
                <div className="admin-skeleton-table">
                    {Array.from({ length: 5 }).map((_, index) => (
                        <div
                            className="admin-skeleton-line admin-skeleton-row"
                            key={index}
                        />
                    ))}
                </div>
            </div>
        </div>
    );
}
