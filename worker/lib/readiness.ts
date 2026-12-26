export function createDependencyProbe(probe: () => Promise<unknown>, timeoutMs = 1_500) {
    let pending: Promise<"ok" | "error"> | undefined;
    return () => {
        if (!pending) {
            pending = new Promise((resolve) => {
                const timer = setTimeout(() => resolve("error"), timeoutMs);
                Promise.resolve()
                    .then(probe)
                    .then(
                        () => resolve("ok"),
                        () => resolve("error"),
                    )
                    .finally(() => {
                        clearTimeout(timer);
                        pending = undefined;
                    });
            });
        }
        return pending;
    };
}
