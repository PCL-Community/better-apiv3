export const demo = process.env.NEXT_PUBLIC_APIV3_DEMO === "1";
export const LOCALE_COOKIE = demo ? "demo-locale" : "ui-locale";
export const COLOR_MODE_COOKIE = demo ? "demo-color-mode" : "color-mode";
