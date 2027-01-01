export const demo = import.meta.env.MODE === "demo";
export const LOCALE_COOKIE = demo ? "demo-locale" : "ui-locale";
export const COLOR_MODE_COOKIE = demo ? "demo-color-mode" : "color-mode";
