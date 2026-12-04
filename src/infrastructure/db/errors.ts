export function isUniqueViolation(error: unknown): boolean {
    if (typeof error !== "object" || error === null) {
        return false;
    }

    if ("code" in error && (
        error as { code?: unknown }
    ).code === "23505") {
        return true;
    }

    return "cause" in error
        ? isUniqueViolation((
            error as { cause?: unknown }
        ).cause)
        : false;
}
