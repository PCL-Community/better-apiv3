import { getConfig } from "@/infrastructure/config";
import { getMetrics } from "@/infrastructure/metrics";
import type { MiddlewareHandler } from "hono";
import { AsyncLocalStorage } from "node:async_hooks";

import { ApiError } from "./errors";
import type { AppEnv } from "./middleware";

type Workload =
    | "public"
    | "probe"
    | "heartbeat"
    | "machine"
    | "upload"
    | "page"
    | "session"
    | "admin"
    | "emergency"
    | "signin"
    | "callback"
    | "cache_load"
    | "remote"
    | "user"
    | "organization";
type Limit = { group: Workload; max: number; key?: string; observe?: boolean };
type RequestContext = { address: string; signal: AbortSignal };

const shared = globalThis as typeof globalThis & {
    __betterAdmission?: Map<string, number>;
    __betterRequestContext?: AsyncLocalStorage<RequestContext>;
};
const active = (shared.__betterAdmission ??= new Map<string, number>());
export const requestScope = (shared.__betterRequestContext ??=
    new AsyncLocalStorage<RequestContext>());

export function busy() {
    return new ApiError(503, "CAPACITY_EXCEEDED", "服务繁忙，请稍后重试", undefined, {
        "retry-after": "2",
    });
}

export function reserve(...limits: Limit[]) {
    const metrics = getMetrics();
    const claims = limits.map(({ group, max, key, observe }) => {
        const id = key === undefined ? group : group + ":" + key;
        const n = active.get(id) ?? 0;
        if (n >= max) {
            const monitor = observe && getConfig().concurrency.observeOnly && n < max * 2;
            metrics.admissionRejectedTotal.inc({
                group,
                reason: monitor ? "observed" : key === undefined ? "capacity" : "quota",
            });
            if (!monitor) {
                throw key === undefined ? busy() : ApiError.tooManyRequests(undefined, 2);
            }
        }
        return { id, group };
    });
    for (const { id, group } of claims) {
        active.set(id, (active.get(id) ?? 0) + 1);
        metrics.admissionActive.inc({ group });
    }
    let released = false;
    return () => {
        if (released) {
            return;
        }
        released = true;
        for (const { id, group } of claims) {
            const n = (active.get(id) ?? 1) - 1;
            if (n > 0) {
                active.set(id, n);
            } else {
                active.delete(id);
            }
            metrics.admissionActive.dec({ group });
        }
    };
}

export async function limited<T>(limits: Limit[], run: () => Promise<T>) {
    const release = reserve(...limits);
    try {
        return await run();
    } finally {
        release();
    }
}

export function admit(limits: (path: string) => Limit[]): MiddlewareHandler<AppEnv> {
    return (c, next) => limited(limits(c.req.path), next);
}

export function isEmergencyAction(method: string, path: string) {
    if (!path.startsWith("/api/v3/organizations/")) {
        return false;
    }
    return (
        (method === "PATCH" && /\/members\/[^/]+$/.test(path))
        || (method === "DELETE" && /\/access-rules\/[^/]+$/.test(path))
        || (method === "POST"
            && /\/(?:plans|jobs)\/[^/]+\/(?:pause|cancel|cancellations)$/.test(path))
    );
}

export function rejectedResponse(error: unknown) {
    if (!(error instanceof ApiError)) {
        throw error;
    }
    return Response.json(
        {
            type: "about:blank",
            title: error.message,
            status: error.status,
            code: error.code,
            detail: error.message,
        },
        {
            status: error.status,
            headers: {
                "content-type": "application/problem+json",
                "cache-control": "no-store",
                ...error.headers,
            },
        },
    );
}

export function operationSignal(timeoutMs: number) {
    const signal = requestScope.getStore()?.signal;
    const deadline = AbortSignal.timeout(timeoutMs);
    return signal ? AbortSignal.any([signal, deadline]) : deadline;
}

type Waiter = { start: () => void };
export class AdmissionQueue {
    private running = 0;
    private readonly waiting = new Set<Waiter>();
    constructor(
        private group: Workload,
        private max: number,
        private maxWaiting: number,
        private waitMs: number,
    ) {}

    async run<T>(work: () => Promise<T>): Promise<T> {
        const metrics = getMetrics();
        const labels = { group: this.group };
        if (this.running >= this.max) {
            if (this.waiting.size >= this.maxWaiting) {
                metrics.admissionRejectedTotal.inc({ ...labels, reason: "queue_full" });
                throw busy();
            }
            const begin = performance.now();
            metrics.admissionWaiting.inc(labels);
            try {
                await new Promise<void>((resolve, reject) => {
                    const waiter: Waiter = {
                        start: () => {
                            clearTimeout(timer);
                            resolve();
                        },
                    };
                    const timer = setTimeout(() => {
                        this.waiting.delete(waiter);
                        metrics.admissionRejectedTotal.inc({ ...labels, reason: "timeout" });
                        reject(busy());
                    }, this.waitMs);
                    this.waiting.add(waiter);
                });
            } finally {
                metrics.admissionWaiting.dec(labels);
                metrics.admissionWaitSeconds.observe((performance.now() - begin) / 1000, labels);
            }
        } else {
            this.running++;
        }
        metrics.admissionActive.inc(labels);
        try {
            return await work();
        } finally {
            metrics.admissionActive.dec(labels);
            const waiter = this.waiting.values().next().value;
            if (waiter) {
                this.waiting.delete(waiter);
                waiter.start();
            } else {
                this.running--;
            }
        }
    }
}
