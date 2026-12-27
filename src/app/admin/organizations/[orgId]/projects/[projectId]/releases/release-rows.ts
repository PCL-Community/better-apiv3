import type { draftsFor } from "@/modules/automation/drafts";
import type { Plan } from "../automation/use-publication";
import { filterSuffix, releaseFilters, type ReleaseFilters } from "./new/release-filters";

export type Draft = Awaited<ReturnType<typeof draftsFor>>[number];
export type Row = Plan | Draft;

export function releaseDate(row: Row) {
    return "state" in row
        ? row.createdAt
        : row.updatedAt;
}

export function releaseRows(plans: Plan[], drafts: Draft[]): Row[] {
    return [...drafts, ...plans].sort((x, y) => releaseDate(y).getTime() - releaseDate(x)
        .getTime());
}

export function releaseHref(path: string, row: Row, filters: ReleaseFilters = releaseFilters({})) {
    return "state" in row
        ? path + "/" + row.id + filterSuffix(filters)
        : path + "/new" + filterSuffix(filters, { draft: row.id });
}
