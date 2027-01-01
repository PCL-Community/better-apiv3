import type { ProjectInput } from "@/client/queries";
import { loadSettings } from "../settings-page";
export { default } from "../settings-page";

export const load = (input: ProjectInput) => loadSettings(input, "repository");
