function hasPgCode(error: unknown, code: string): boolean {
    if (typeof error !== "object" || error === null) {
        return false;
    }

    if ("code" in error && (
        error as { code?: unknown }
    ).code === code) {
        return true;
    }

    return "cause" in error
        ? hasPgCode((
            error as { cause?: unknown }
        ).cause, code)
        : false;
}

export function isUniqueViolation(error: unknown): boolean {
    return hasPgCode(error, "23505");
}

export function isForeignKeyViolation(error: unknown): boolean {
    return hasPgCode(error, "23503");
}
