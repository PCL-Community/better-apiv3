import { Button } from "@primer/react";
import { useState } from "react";
import { useTranslations } from "use-intl";

import { useUnsavedChanges } from "@/app/navigation";

import { ConfirmDialog } from "./confirm-dialog";

export function SettingsNavigation({
    dirty,
    pending,
    onClose,
}: {
    dirty: boolean;
    pending: boolean;
    onClose?: () => void;
}) {
    const t = useTranslations("SettingsNavigation");
    const common = useTranslations("Common");
    const [discard, setDiscard] = useState(false);
    const blocker = useUnsavedChanges(dirty);

    function cancel() {
        setDiscard(false);
        blocker.reset?.();
    }

    return (
        <>
            {onClose && (
                <Button
                    type="button"
                    disabled={pending}
                    onClick={() => (dirty ? setDiscard(true) : onClose())}
                >
                    {common("cancel")}
                </Button>
            )}
            {(discard || (blocker.status === "blocked" && !pending)) && (
                <ConfirmDialog
                    title={t("editorUnsaved")}
                    width="medium"
                    confirmLabel={t("editorDiscard")}
                    cancelLabel={t("editorContinue")}
                    onCancel={cancel}
                    onConfirm={() => {
                        if (blocker.status === "blocked") {
                            blocker.proceed();
                        } else {
                            setDiscard(false);
                            onClose?.();
                        }
                    }}
                >
                    {t("editorLeaveWarning")}
                </ConfirmDialog>
            )}
        </>
    );
}
