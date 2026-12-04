import { hasRequiredRole, highestRole, ORG_ROLE_LABELS, roleRank } from "@/modules/access/roles";
import { describe, expect, it } from "vitest";

describe("organization roles", () => {
    it("orders roles from viewer to owner", () => {
        expect(roleRank("viewer")).toBeLessThan(roleRank("editor"));
        expect(roleRank("editor")).toBeLessThan(roleRank("maintainer"));
        expect(roleRank("maintainer")).toBeLessThan(roleRank("owner"));
    });

    it("picks the highest role from mixed sources", () => {
        expect(highestRole(["viewer", "maintainer", "editor"])).toBe("maintainer");
        expect(highestRole([null, undefined])).toBeNull();
    });

    it("checks required role by rank", () => {
        expect(hasRequiredRole("owner", "maintainer")).toBe(true);
        expect(hasRequiredRole("viewer", "editor")).toBe(false);
    });

    it("has labels for every role", () => {
        expect(ORG_ROLE_LABELS.owner).toBeTruthy();
        expect(ORG_ROLE_LABELS.viewer).toBeTruthy();
    });
});
