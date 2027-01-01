import type { ProjectInput } from "@/client/queries";
import { loadRepositories } from "../../repository-screen";
export { RepositoryScreen as default } from "../../repository-screen";

export const load = (input: ProjectInput<"format">) =>
    loadRepositories(input, input.params.format, true);
