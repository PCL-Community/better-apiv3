"use client";

import { Pencil, Trash2 } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { renderMarkdown } from "@/lib/markdown";
import { cn } from "@/lib/utils";
import { CellContainer } from "./cell-container";
import { CodeMirrorEditor, type CodeMirrorEditorRef } from "./codemirror-editor";

export interface MarkdownCellData {
    id: string;
    source: string;
}

interface MarkdownCellProps {
    cell: MarkdownCellData;
    isFocused?: boolean;
    onFocus?: () => void;
    onUpdateSource: (source: string) => void;
    onDelete?: () => void;
    onFocusPrevious?: (cursorPosition: "start" | "end") => void;
    onFocusNext?: (cursorPosition: "start" | "end") => void;
    onInsertCellAfter?: () => void;
    isLastCell?: boolean;
    searchQuery?: string;
    placeholder?: string;
    className?: string;
}

export function MarkdownCell({
    cell,
    isFocused = false,
    onFocus,
    onUpdateSource,
    onDelete,
    onFocusNext,
    placeholder,
    className,
}: MarkdownCellProps) {
    const [editing, setEditing] = useState(cell.source === "");
    const editorRef = useRef<CodeMirrorEditorRef>(null);
    const viewRef = useRef<HTMLDivElement>(null);
    const initialMountRef = useRef(true);

    useEffect(() => {
        if (initialMountRef.current) {
            initialMountRef.current = false;
            return;
        }
        if (editing) {
            requestAnimationFrame(() => editorRef.current?.focus());
        }
    }, [editing]);

    useEffect(() => {
        if (isFocused && !editing) {
            requestAnimationFrame(() => viewRef.current?.focus());
        }
    }, [isFocused, editing]);

    const handleBlank = useCallback(() => {
        if (cell.source.trim()) {
            setEditing(false);
        }
    }, [cell.source]);

    const handleViewKeyDown = useCallback(
        (event: React.KeyboardEvent) => {
            if (event.key === "Enter" && !event.shiftKey) {
                setEditing(true);
                event.preventDefault();
            } else if (event.key === "Enter" && event.shiftKey) {
                onFocusNext?.("start");
                event.preventDefault();
            }
        },
        [onFocusNext],
    );

    const previewHtml = useMemo(
        () => (cell.source.trim() ? renderMarkdown(cell.source) : ""),
        [cell.source],
    );

    const keyMap = useMemo(
        () => [
            {
                key: "Escape",
                run: () => {
                    handleBlank();
                    return true;
                },
            },
            {
                key: "Shift-Enter",
                run: () => {
                    handleBlank();
                    onFocusNext?.("start");
                    return true;
                },
            },
        ],
        [handleBlank, onFocusNext],
    );

    return (
        <CellContainer
            id={cell.id}
            cellType="markdown"
            isFocused={isFocused}
            onFocus={onFocus}
            className={className}
        >
            <div className={editing ? "block" : "hidden"}>
                <div className="flex items-center gap-1 py-1">
                    <span className="font-mono text-xs text-muted-foreground">md</span>
                    <div className="flex-1" />
                    {onDelete ? (
                        <button
                            type="button"
                            onClick={onDelete}
                            className="flex items-center justify-center rounded p-1 text-muted-foreground/40 transition-colors hover:text-destructive"
                            title="Delete cell"
                        >
                            <Trash2 className="size-3.5" />
                        </button>
                    ) : null}
                </div>
                <CodeMirrorEditor
                    ref={editorRef}
                    value={cell.source}
                    language="markdown"
                    onValueChange={onUpdateSource}
                    onBlur={handleBlank}
                    keyMap={keyMap}
                    placeholder={placeholder ?? "Enter markdown..."}
                    className="min-h-[2rem]"
                    autoFocus={editing}
                />
            </div>

            <div
                ref={viewRef}
                role="textbox"
                aria-readonly
                aria-label="Markdown cell content"
                tabIndex={0}
                className={cn(
                    "group/md relative cursor-text py-2 outline-none",
                    editing && "hidden",
                )}
                onDoubleClick={() => setEditing(true)}
                onKeyDown={handleViewKeyDown}
            >
                {cell.source ? (
                    <div
                        className="space-y-2 text-sm [&_a]:text-link [&_a]:underline [&_blockquote]:border-l-2 [&_blockquote]:pl-3 [&_blockquote]:text-muted-foreground [&_code]:rounded [&_code]:bg-muted [&_code]:px-1 [&_h1]:text-lg [&_h1]:font-semibold [&_h2]:text-base [&_h2]:font-semibold [&_li]:ml-4 [&_ol]:list-decimal [&_pre]:overflow-auto [&_pre]:rounded [&_pre]:bg-muted [&_pre]:p-3 [&_ul]:list-disc"
                        dangerouslySetInnerHTML={{ __html: previewHtml }}
                    />
                ) : (
                    <p className="text-muted-foreground italic">Double-click to edit</p>
                )}
                <button
                    type="button"
                    onClick={() => setEditing(true)}
                    className="absolute top-2 right-2 rounded p-1 text-muted-foreground opacity-0 transition-opacity group-hover/md:opacity-100 hover:text-foreground"
                    title="Edit"
                >
                    <Pencil className="size-3.5" />
                </button>
            </div>
        </CellContainer>
    );
}
