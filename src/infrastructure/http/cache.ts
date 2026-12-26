export function etagMatchesHeader(ifNoneMatch: string | undefined, etagValue: string): boolean {
    if (!ifNoneMatch) {
        return false;
    }
    const trimmed = ifNoneMatch.trim();
    if (trimmed === "*") {
        return true;
    }
    const stripWeak = (value: string) => value.trim().replace(/^W\//i, "");
    const target = stripWeak(etagValue);
    return trimmed.split(",").some((candidate) => stripWeak(candidate) === target);
}

export function cacheMaxAgeUntil(
    nextChangeAt: Date | null,
    now = new Date(),
    defaultMaxAge = 60,
): number {
    if (!nextChangeAt) {
        return defaultMaxAge;
    }
    const remainingSeconds = Math.floor(
        (
            nextChangeAt.getTime() - now.getTime()
        ) / 1000,
    );
    return Math.max(0, Math.min(defaultMaxAge, remainingSeconds));
}
