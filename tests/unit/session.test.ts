import { describe, expect, it } from "vitest";

import { isSessionAbsoluteExpired } from "@/infrastructure/auth/session";

describe("session policy", () => {
  it("expires sessions older than twelve hours", () => {
    expect(
      isSessionAbsoluteExpired({
        createdAt: new Date(Date.now() - 13 * 60 * 60 * 1000),
      }),
    ).toBe(true);
  });

  it("keeps sessions inside the twelve hour window", () => {
    expect(
      isSessionAbsoluteExpired({
        createdAt: new Date(Date.now() - 11 * 60 * 60 * 1000),
      }),
    ).toBe(false);
  });
});
