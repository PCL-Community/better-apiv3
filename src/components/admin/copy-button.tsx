"use client";

import { useFlash } from "@/components/admin/flash";
import { copyText } from "@/lib/clipboard";
import { CopyIcon } from "@primer/octicons-react";
import { Button } from "@primer/react";

export function CopyButton(
    {
        value,
        label = "复制命令",
    }: {
        value: string;
        label?: string;
    },
) {
    const { showFlash } = useFlash();

    return (
        <Button
            leadingVisual={CopyIcon}
            onClick={async () => {
                if (await copyText(value)) {
                    showFlash("已复制到剪贴板", "success");
                } else {
                    showFlash("复制失败，请允许剪贴板权限后重试", "danger");
                }
            }}
        >
            {label}
        </Button>
    );
}
