import {
    createContext,
    useCallback,
    useContext,
    useEffect,
    useMemo,
    useState,
    type ReactNode,
} from "react";

export type ColorMode = "day" | "night" | "auto";
type ResolvedMode = "light" | "dark";

export const COLOR_MODE_COOKIE = "color-mode";

function readCookie(name: string): string | undefined {
    return document.cookie
        .split("; ")
        .find((entry) => entry.startsWith(`${name}=`))
        ?.slice(name.length + 1);
}

export function readColorMode(): ColorMode {
    const value = readCookie(COLOR_MODE_COOKIE);
    return value === "day" || value === "night" || value === "auto" ? value : "auto";
}

function resolve(mode: ColorMode): ResolvedMode {
    if (mode === "day") {
        return "light";
    }
    if (mode === "night") {
        return "dark";
    }
    return window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
}

export function applyColorMode(mode: ColorMode): ResolvedMode {
    const resolved = resolve(mode);
    const root = document.documentElement;
    root.dataset.colorMode = mode;
    root.style.colorScheme = resolved;
    root.classList.toggle("dark", resolved === "dark");
    root.classList.toggle("light", resolved === "light");
    return resolved;
}

type ThemeContextValue = {
    mode: ColorMode;
    resolved: ResolvedMode;
    setMode: (mode: ColorMode) => void;
};

const ThemeContext = createContext<ThemeContextValue | undefined>(undefined);

export function ThemeProvider({ children }: { children: ReactNode }) {
    const [mode, setModeState] = useState<ColorMode>(() => readColorMode());
    const [resolved, setResolved] = useState<ResolvedMode>(() => applyColorMode(readColorMode()));

    const setMode = useCallback((next: ColorMode) => {
        document.cookie = `${COLOR_MODE_COOKIE}=${next}; path=/; max-age=31536000; samesite=lax`;
        setModeState(next);
        setResolved(applyColorMode(next));
    }, []);

    useEffect(() => {
        if (mode !== "auto") {
            return undefined;
        }
        const media = window.matchMedia("(prefers-color-scheme: dark)");
        const listener = () => setResolved(applyColorMode("auto"));
        media.addEventListener("change", listener);
        return () => media.removeEventListener("change", listener);
    }, [mode]);

    const value = useMemo(() => ({ mode, resolved, setMode }), [mode, resolved, setMode]);

    return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>;
}

export function useColorMode() {
    const context = useContext(ThemeContext);
    if (!context) {
        throw new Error("useColorMode must be used within ThemeProvider");
    }
    return context;
}
