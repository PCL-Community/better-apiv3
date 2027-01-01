import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { usePageTitle } from "@/components/page";
import { useTranslations } from "@/lib/i18n";
import { LanguageMenu } from "@/components/language-menu";
import { Icon } from "@iconify/react";
import { CircleAlertIcon } from "lucide-react";
import { useState } from "react";
import { useSearchParams } from "react-router";

export const LOGIN_ERRORS = new Set([
    "LOGIN_NOT_ELIGIBLE",
    "GITHUB_ACCOUNT_REQUIRED",
    "GITHUB_TOKEN_INVALID",
    "GITHUB_ORG_ACCESS_RESTRICTED",
    "GITHUB_TEAM_ACCESS_RESTRICTED",
    "GITHUB_UNAVAILABLE",
    "GITHUB_RATE_LIMITED",
    "SERVICE_UNAVAILABLE",
    "account_not_linked",
    "state_not_found",
    "state_mismatch",
    "invalid_callback_request",
    "no_code",
    "access_denied",
    "unable_to_create_session",
    "signup_disabled",
]);

export function LoginPage() {
    const [params] = useSearchParams();
    const tAuth = useTranslations("Auth");
    const tMeta = useTranslations("Meta");
    const [pending, setPending] = useState(false);
    const [failed, setFailed] = useState(false);
    usePageTitle(tMeta("loginTitle"));

    const error = params.get("error");
    const errorKey = error && LOGIN_ERRORS.has(error) ? `errors.${error}` : "errors.default";
    const message = error ? tAuth(errorKey) : null;

    function signIn() {
        setPending(true);
        setFailed(false);
        try {
            const form = document.createElement("form");
            form.action = "/control/login";
            form.method = "post";
            const destination = document.createElement("input");
            destination.type = "hidden";
            destination.name = "destination";
            const requested = params.get("destination") ?? "/admin";
            destination.value = /^\/admin(?:$|[/?])/.test(requested) ? requested : "/admin";
            form.appendChild(destination);
            document.body.appendChild(form);
            form.submit();
            form.remove();
        } catch {
            setPending(false);
            setFailed(true);
        }
    }

    return (
        <main className="relative grid min-h-svh place-items-center bg-background px-4 py-6">
            <div className="absolute top-4 right-4">
                <LanguageMenu />
            </div>

            <div className="w-full max-w-[340px]">
                <div className="grid gap-4 rounded-lg border bg-card p-5">
                    <div className="grid justify-items-center gap-2.5 text-center">
                        <img
                            src="/icon.svg"
                            alt=""
                            width={40}
                            height={40}
                            className="size-10 [image-rendering:pixelated]"
                        />
                        <h1 className="text-xl font-normal">{tAuth("signInHeading")}</h1>
                    </div>

                    {message ? (
                        <Alert variant="destructive">
                            <CircleAlertIcon />
                            <AlertTitle>{tAuth("cannotSignIn")}</AlertTitle>
                            <AlertDescription>{message}</AlertDescription>
                        </Alert>
                    ) : null}
                    {failed ? (
                        <Alert variant="destructive">
                            <CircleAlertIcon />
                            <AlertTitle>{tAuth("githubSignInFailed")}</AlertTitle>
                            <AlertDescription>{tAuth("githubSignInRetry")}</AlertDescription>
                        </Alert>
                    ) : null}

                    <Button
                        type="button"
                        className="w-full"
                        size="lg"
                        disabled={pending}
                        onClick={signIn}
                    >
                        <Icon
                            icon="mdi:github"
                            className="size-4"
                        />
                        {pending ? tAuth("redirecting") : tAuth("signInWithGithub")}
                    </Button>
                </div>
            </div>
        </main>
    );
}
