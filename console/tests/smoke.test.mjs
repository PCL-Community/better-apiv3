import assert from "node:assert/strict";
import test from "node:test";
import { cn } from "../src/lib/utils.ts";

test("cn joins conditional class names", () => {
    assert.equal(cn("a", false && "b", "c"), "a c");
});
