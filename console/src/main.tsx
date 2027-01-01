import "./index.css";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { QueryClientProvider } from "@tanstack/react-query";
import { RouterProvider } from "react-router";
import { ConfirmAction } from "@/components/confirm-action";
import { Toaster } from "@/components/ui/toast";
import { I18nProvider } from "@/lib/i18n";
import { ThemeProvider, applyColorMode, readColorMode } from "@/lib/theme";
import { queryClient } from "@/lib/query";
import { router } from "@/router";

applyColorMode(readColorMode());

createRoot(document.getElementById("root")!).render(
    <StrictMode>
        <QueryClientProvider client={queryClient}>
            <I18nProvider>
                <ThemeProvider>
                    <ConfirmAction />
                    <Toaster
                        timeout={4000}
                        limit={3}
                    >
                        <RouterProvider router={router} />
                    </Toaster>
                </ThemeProvider>
            </I18nProvider>
        </QueryClientProvider>
    </StrictMode>,
);
