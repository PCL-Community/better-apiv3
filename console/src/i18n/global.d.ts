import type zhCN from "../../messages/zh-CN.json";
import type { UiLocale } from "./config";

type Messages = typeof zhCN;

declare module "use-intl" {
    interface AppConfig {
        Locale: UiLocale;
        Messages: Messages;
    }
}
