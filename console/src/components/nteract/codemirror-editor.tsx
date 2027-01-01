"use client";

import { markdown } from "@codemirror/lang-markdown";
import { EditorView, keymap, type KeyBinding } from "@codemirror/view";
import type { Extension } from "@codemirror/state";
import { githubDark, githubLight } from "@uiw/codemirror-theme-github";
import CodeMirror from "@uiw/react-codemirror";
import { forwardRef, useImperativeHandle, useMemo, useRef } from "react";
import { useColorMode } from "@/lib/theme";
import { cn } from "@/lib/utils";

export interface CodeMirrorEditorRef {
    focus: () => void;
    setCursorPosition: (position: "start" | "end") => void;
    getEditor: () => EditorView | null;
}

export interface CodeMirrorEditorProps {
    value: string;
    language?: "markdown";
    onValueChange?: (value: string) => void;
    autoFocus?: boolean;
    onFocus?: () => void;
    onBlur?: () => void;
    placeholder?: string;
    keyMap?: KeyBinding[];
    className?: string;
    extensions?: Extension[];
}

export const CodeMirrorEditor = forwardRef<CodeMirrorEditorRef, CodeMirrorEditorProps>(
    (
        {
            value,
            onValueChange,
            autoFocus = false,
            onFocus,
            onBlur,
            placeholder,
            keyMap: keyBindings,
            className,
            extensions: additionalExtensions,
        },
        ref,
    ) => {
        const viewRef = useRef<EditorView | null>(null);
        const { resolved } = useColorMode();

        useImperativeHandle(
            ref,
            () => ({
                focus: () => viewRef.current?.focus(),
                setCursorPosition: (position) => {
                    const view = viewRef.current;
                    if (!view) {
                        return;
                    }
                    const length = view.state.doc.length;
                    view.dispatch({
                        selection: { anchor: position === "start" ? 0 : length },
                    });
                    view.focus();
                },
                getEditor: () => viewRef.current,
            }),
            [],
        );

        const extensions = useMemo<Extension[]>(() => {
            const list: Extension[] = [markdown()];
            if (keyBindings && keyBindings.length > 0) {
                list.push(keymap.of(keyBindings));
            }
            if (additionalExtensions) {
                list.push(...additionalExtensions);
            }
            return list;
        }, [keyBindings, additionalExtensions]);

        return (
            <CodeMirror
                value={value}
                autoFocus={autoFocus}
                placeholder={placeholder}
                theme={resolved === "dark" ? githubDark : githubLight}
                extensions={extensions}
                onCreateEditor={(view) => {
                    viewRef.current = view;
                }}
                onChange={(next) => onValueChange?.(next)}
                onFocus={() => onFocus?.()}
                onBlur={() => onBlur?.()}
                basicSetup={{
                    lineNumbers: false,
                    foldGutter: false,
                    highlightActiveLine: false,
                    highlightActiveLineGutter: false,
                    autocompletion: false,
                    searchKeymap: false,
                }}
                className={cn("text-sm", className)}
            />
        );
    },
);

CodeMirrorEditor.displayName = "CodeMirrorEditor";
