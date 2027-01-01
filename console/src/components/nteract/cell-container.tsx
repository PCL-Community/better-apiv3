import { forwardRef, type ReactNode } from "react";
import { cn } from "@/lib/utils";

interface CellContainerProps {
    id: string;
    cellType: string;
    isFocused?: boolean;
    onFocus?: () => void;
    children?: ReactNode;
    className?: string;
}

export const CellContainer = forwardRef<HTMLDivElement, CellContainerProps>(
    ({ id, cellType, isFocused = false, onFocus, children, className }, ref) => {
        return (
            <div
                id={id}
                ref={ref}
                data-slot="cell-container"
                data-cell-id={id}
                data-cell-type={cellType}
                className={cn(
                    "cell-container group rounded-lg transition-colors duration-150",
                    isFocused && "bg-muted/40",
                    className,
                )}
                onMouseDown={onFocus}
            >
                <div className="min-w-0 flex-1 px-3 py-2">{children}</div>
            </div>
        );
    },
);

CellContainer.displayName = "CellContainer";
