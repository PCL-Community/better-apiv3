import { z } from "zod";

const bytes: Record<string, number> = {
    B: 1,
    KiB: 1024,
    MiB: 1024 ** 2,
    GiB: 1024 ** 3,
    TiB: 1024 ** 4,
};
const milliseconds = { ms: 1, s: 1000, m: 60_000, h: 3_600_000, d: 86_400_000 };

function quantity(units: Record<string, number>, divisor: number, expected: string) {
    return z.string().transform((input, ctx) => {
        const match = /^(\d+)\s*([A-Za-z]+)$/.exec(input.trim());
        if (match && Object.hasOwn(units, match[2]!)) {
            const value = Number(match[1]) * units[match[2]!]!;
            if (Number.isSafeInteger(value) && value % divisor === 0) {
                return value / divisor;
            }
        }
        ctx.addIssue({ code: "custom", message: expected });
        return z.NEVER;
    });
}

export const size = quantity(bytes, 1, "Expected a whole byte size with B, KiB, MiB, GiB or TiB");

export function duration(unit: keyof typeof milliseconds) {
    return quantity(
        milliseconds,
        milliseconds[unit],
        `Expected a duration in ms, s, m, h or d divisible into whole ${unit} units`,
    );
}
