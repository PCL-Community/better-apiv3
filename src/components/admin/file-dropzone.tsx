"use client";

import { FileIcon, UploadIcon } from "@primer/octicons-react";
import { useTranslations } from "next-intl";
import React, { useState } from "react";

function formatFileSize(bytes: number): string {
    if (bytes < 1024) {
        return `${bytes} B`;
    }
    if (bytes < 1024 * 1024) {
        return `${(
            bytes / 1024
        ).toFixed(1)} KB`;
    }
    if (bytes < 1024 * 1024 * 1024) {
        return `${(
            bytes / (
                1024 * 1024
            )
        ).toFixed(2)} MB`;
    }
    return `${(
        bytes / (
            1024 * 1024 * 1024
        )
    ).toFixed(2)} GB`;
}

export function FileDropzone(
    {
        file,
        accept,
        disabled = false,
        placeholder,
        hint,
        onChange,
    }: {
        file: File | null;
        accept?: string;
        disabled?: boolean;
        placeholder?: string;
        hint?: string;
        onChange: (file: File | null) => void;
    },
) {
    const t = useTranslations("Common");
    const [dragging, setDragging] = useState(false);

    return (
        <label
            className="gh-file-dropzone"
            data-disabled={disabled
                ? "true"
                : undefined}
            data-dragging={dragging
                ? "true"
                : undefined}
            data-selected={file
                ? "true"
                : undefined}
            onDragOver={(event) => {
                if (disabled) {
                    return;
                }
                event.preventDefault();
                setDragging(true);
            }}
            onDragLeave={() => setDragging(false)}
            onDrop={(event) => {
                if (disabled) {
                    return;
                }
                event.preventDefault();
                setDragging(false);
                const dropped = event.dataTransfer.files?.[0] ?? null;
                if (dropped) {
                    onChange(dropped);
                }
            }}
        >
            <input
                type="file"
                className="gh-file-dropzone-input"
                accept={accept}
                disabled={disabled}
                onChange={(event) => onChange(event.target.files?.[0] ?? null)}
            />
            <span className="gh-file-dropzone-info">
                <span className="gh-file-dropzone-icon" aria-hidden="true">
                    {file
                        ? <FileIcon size={16}/>
                        : <UploadIcon size={16}/>}
                </span>
                <span className="gh-file-dropzone-text">
                    <span className="gh-file-dropzone-name">
                        {file
                            ? file.name
                            : placeholder ?? t("dropzonePlaceholder")}
                    </span>
                    <span className="gh-file-dropzone-meta">
                        {file
                            ? formatFileSize(file.size)
                            : hint ?? t("dropzoneHint")}
                    </span>
                </span>
            </span>
            <span className="gh-file-dropzone-action">
                {file
                    ? t("changeFile")
                    : t("chooseFile")}
            </span>
        </label>
    );
}
