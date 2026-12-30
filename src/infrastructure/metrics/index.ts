type Labels = Record<string, string>;

type MetricType = "counter" | "gauge" | "histogram";

const ESCAPE_RE = /[\\"\n]/;

function escapeLabelValue(value: string): string {
    if (!ESCAPE_RE.test(value)) {
        return value;
    }
    return value.replace(/\\/g, "\\\\").replace(/\n/g, "\\n").replace(/"/g, '\\"');
}

function formatLabels(labels: Labels): string {
    const keys = Object.keys(labels);
    const len = keys.length;
    if (len === 0) {
        return "";
    }
    if (len === 1) {
        const k0 = keys[0]!;
        return `{${k0}="${escapeLabelValue(labels[k0]!)}"}`;
    }
    if (len === 2) {
        let k0 = keys[0]!;
        let k1 = keys[1]!;
        if (k0 > k1) {
            const tmp = k0;
            k0 = k1;
            k1 = tmp;
        }
        return `{${k0}="${escapeLabelValue(labels[k0]!)}",${k1}="${escapeLabelValue(labels[k1]!)}"}`;
    }
    keys.sort();
    let out = "{";
    for (let i = 0; i < len; i += 1) {
        const k = keys[i]!;
        if (i > 0) {
            out += ",";
        }
        out += `${k}="${escapeLabelValue(labels[k]!)}"`;
    }
    return `${out}}`;
}

function labelKey(labels: Labels): string {
    return formatLabels(labels);
}

const MAX_METRIC_SERIES = 2_000;
const OVERFLOW_LABEL_KEY = formatLabels({ _overflow: "true" });

class CounterMetric {
    private readonly values = new Map<string, number>();

    constructor(
        readonly name: string,
        readonly help: string,
    ) {}

    inc(labels: Labels = {}, delta = 1): void {
        let key = labelKey(labels);
        if (!this.values.has(key) && this.values.size >= MAX_METRIC_SERIES) {
            key = OVERFLOW_LABEL_KEY;
        }
        this.values.set(key, (this.values.get(key) ?? 0) + delta);
    }

    render(): string[] {
        const lines = [`# HELP ${this.name} ${this.help}`, `# TYPE ${this.name} counter`];
        for (const [labels, value] of this.values.entries()) {
            lines.push(`${this.name}${labels} ${value}`);
        }
        return lines;
    }

    reset(): void {
        this.values.clear();
    }
}

class GaugeMetric {
    private readonly values = new Map<string, number>();

    constructor(
        readonly name: string,
        readonly help: string,
    ) {}

    set(value: number, labels: Labels = {}): void {
        const key = labelKey(labels);
        if (!this.values.has(key) && this.values.size >= MAX_METRIC_SERIES) {
            return;
        }
        this.values.set(key, value);
    }

    inc(labels: Labels = {}, delta = 1): void {
        let key = labelKey(labels);
        if (!this.values.has(key) && this.values.size >= MAX_METRIC_SERIES) {
            key = OVERFLOW_LABEL_KEY;
        }
        this.values.set(key, (this.values.get(key) ?? 0) + delta);
    }

    dec(labels: Labels = {}, delta = 1): void {
        this.inc(labels, -delta);
    }

    clear(): void {
        this.values.clear();
    }

    render(): string[] {
        const lines = [`# HELP ${this.name} ${this.help}`, `# TYPE ${this.name} gauge`];
        for (const [labels, value] of this.values.entries()) {
            lines.push(`${this.name}${labels} ${value}`);
        }
        return lines;
    }
}

type HistogramEntry = {
    counts: number[];
    sum: number;
    count: number;
    labels: Labels;
};

class HistogramMetric {
    private readonly entries = new Map<string, HistogramEntry>();

    constructor(
        readonly name: string,
        readonly help: string,
        private readonly buckets: number[],
    ) {}

    observe(value: number, labels: Labels = {}): void {
        let key = labelKey(labels);
        let entry = this.entries.get(key);
        if (!entry) {
            if (this.entries.size >= MAX_METRIC_SERIES) {
                key = OVERFLOW_LABEL_KEY;
                entry = this.entries.get(key);
                if (!entry) {
                    entry = {
                        counts: this.buckets.map(() => 0),
                        sum: 0,
                        count: 0,
                        labels: { _overflow: "true" },
                    };
                    this.entries.set(key, entry);
                }
            } else {
                entry = {
                    counts: this.buckets.map(() => 0),
                    sum: 0,
                    count: 0,
                    labels: { ...labels },
                };
                this.entries.set(key, entry);
            }
        }
        entry.sum += value;
        entry.count += 1;
        for (let i = 0; i < this.buckets.length; i += 1) {
            if (value <= this.buckets[i]!) {
                entry.counts[i]! += 1;
            }
        }
    }

    render(): string[] {
        const lines = [`# HELP ${this.name} ${this.help}`, `# TYPE ${this.name} histogram`];
        for (const entry of this.entries.values()) {
            for (let i = 0; i < this.buckets.length; i += 1) {
                const bucketLabels = formatLabels({ ...entry.labels, le: String(this.buckets[i]) });
                lines.push(`${this.name}_bucket${bucketLabels} ${entry.counts[i]}`);
            }
            lines.push(
                `${this.name}_bucket${formatLabels({
                    ...entry.labels,
                    le: "+Inf",
                })} ${entry.count}`,
            );
            const baseLabels = formatLabels(entry.labels);
            lines.push(`${this.name}_sum${baseLabels} ${entry.sum}`);
            lines.push(`${this.name}_count${baseLabels} ${entry.count}`);
        }
        return lines;
    }

    reset(): void {
        this.entries.clear();
    }
}

export type MetricsRegistry = {
    httpRequestsTotal: CounterMetric;
    httpRequestDurationSeconds: HistogramMetric;
    publicCacheRequestsTotal: CounterMetric;
    signatureVerificationsTotal: CounterMetric;
    channelHeadSecondsUntilExpiry: GaugeMetric;
    channelHeadRenewalWindowSeconds: GaugeMetric;
    sparkleSecondsUntilExpiry: GaugeMetric;
    repoSecondsUntilExpiry: GaugeMetric;
    repoBuildDurationSeconds: HistogramMetric;
    mirrorSyncDurationSeconds: HistogramMetric;
    mirrorSyncTotal: CounterMetric;
    jobsProcessedTotal: CounterMetric;
    jobsDurationSeconds: HistogramMetric;
    jobsQueueDepth: GaugeMetric;
    workerLastDispatchTimestampSeconds: GaugeMetric;
    i18nFallbacksTotal: CounterMetric;
    sseActiveConnections: GaugeMetric;
    rateLimitRejectionsTotal: CounterMetric;
    uploadReservedBytes: GaugeMetric;
    uploadActive: GaugeMetric;
    jobsOldestQueuedSeconds: GaugeMetric;
    admissionActive: GaugeMetric;
    admissionWaiting: GaugeMetric;
    admissionRejectedTotal: CounterMetric;
    admissionWaitSeconds: HistogramMetric;
    emergencyRequestsTotal: CounterMetric;
    emergencyDurationSeconds: HistogramMetric;
    authDecisionsTotal: CounterMetric;
    dbPoolConnections: GaugeMetric;
    render(): string;
    reset(): void;
};

const globalForMetrics = globalThis as typeof globalThis & {
    __betterApiv3Metrics?: MetricsRegistry;
};

function createMetricsRegistry(): MetricsRegistry {
    const httpRequestsTotal = new CounterMetric(
        "apiv3_http_requests_total",
        "Total HTTP requests handled by API routes",
    );
    const httpRequestDurationSeconds = new HistogramMetric(
        "apiv3_http_request_duration_seconds",
        "HTTP request duration in seconds",
        [0.005, 0.01, 0.025, 0.05, 0.1, 0.2, 0.5, 1, 2.5, 5],
    );
    const publicCacheRequestsTotal = new CounterMetric(
        "apiv3_public_cache_requests_total",
        "Public read cache lookups by resource and outcome",
    );
    const signatureVerificationsTotal = new CounterMetric(
        "apiv3_signature_verifications_total",
        "Repository and Sparkle signature verification outcomes",
    );
    const channelHeadSecondsUntilExpiry = new GaugeMetric(
        "apiv3_channel_head_seconds_until_expiry",
        "Seconds remaining before the public signed channel head expires",
    );
    const channelHeadRenewalWindowSeconds = new GaugeMetric(
        "apiv3_channel_head_renewal_window_seconds",
        "Configured lead time for renewing the signed channel head in seconds",
    );
    const sparkleSecondsUntilExpiry = new GaugeMetric(
        "apiv3_sparkle_seconds_until_expiry",
        "Seconds remaining before active channel Sparkle appcast expires",
    );
    const repoSecondsUntilExpiry = new GaugeMetric(
        "apiv3_repo_seconds_until_expiry",
        "Seconds remaining before active APT repository Valid-Until expires",
    );
    const repoBuildDurationSeconds = new HistogramMetric(
        "apiv3_repo_build_duration_seconds",
        "Duration of APT/RPM repository snapshot generation in seconds",
        [0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 15, 60],
    );
    const mirrorSyncDurationSeconds = new HistogramMetric(
        "apiv3_mirror_sync_duration_seconds",
        "Duration of object mirror synchronization in seconds",
        [0.1, 0.5, 1, 5, 15, 30, 60, 180],
    );
    const mirrorSyncTotal = new CounterMetric(
        "apiv3_mirror_sync_total",
        "Total mirror synchronization outcomes",
    );
    const jobsProcessedTotal = new CounterMetric(
        "apiv3_jobs_processed_total",
        "Total background jobs processed by kind and outcome",
    );
    const jobsDurationSeconds = new HistogramMetric(
        "apiv3_jobs_duration_seconds",
        "Background job execution duration in seconds",
        [0.1, 0.5, 1, 5, 15, 60, 180, 600],
    );
    const jobsQueueDepth = new GaugeMetric(
        "apiv3_jobs_queue_depth",
        "Current number of non-terminal jobs by state and kind",
    );
    const workerLastDispatchTimestampSeconds = new GaugeMetric(
        "apiv3_worker_last_dispatch_timestamp_seconds",
        "Unix timestamp of the last successful worker dispatch loop iteration",
    );
    const i18nFallbacksTotal = new CounterMetric(
        "apiv3_i18n_fallbacks_total",
        "Total localized content fallback occurrences",
    );
    const sseActiveConnections = new GaugeMetric(
        "apiv3_sse_active_connections",
        "Number of active SSE job event streams",
    );
    const rateLimitRejectionsTotal = new CounterMetric(
        "apiv3_rate_limit_rejections_total",
        "Total HTTP requests rejected by rate limiting",
    );
    const uploadReservedBytes = new GaugeMetric(
        "apiv3_upload_reserved_bytes",
        "Temporary bytes reserved by active artifact uploads",
    );
    const uploadActive = new GaugeMetric("apiv3_upload_active", "Active artifact upload streams");
    const jobsOldestQueuedSeconds = new GaugeMetric(
        "apiv3_jobs_oldest_queued_seconds",
        "Age of the oldest queued background job",
    );
    const admissionActive = new GaugeMetric(
        "apiv3_admission_active",
        "Work in progress by workload",
    );
    const admissionWaiting = new GaugeMetric(
        "apiv3_admission_waiting",
        "Work waiting for a free slot by workload",
    );
    const admissionRejectedTotal = new CounterMetric(
        "apiv3_admission_rejected_total",
        "Work refused or over the observed threshold by workload and reason",
    );
    const admissionWaitSeconds = new HistogramMetric(
        "apiv3_admission_wait_seconds",
        "Time waiting for admission in seconds",
        [0.001, 0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2, 5],
    );
    const emergencyRequestsTotal = new CounterMetric(
        "apiv3_emergency_requests_total",
        "Emergency controls by response status",
    );
    const emergencyDurationSeconds = new HistogramMetric(
        "apiv3_emergency_duration_seconds",
        "Time to process an emergency request in seconds",
        [0.001, 0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2, 5],
    );
    const authDecisionsTotal = new CounterMetric(
        "apiv3_auth_decisions_total",
        "Sign-in decisions by outcome",
    );
    const dbPoolConnections = new GaugeMetric(
        "apiv3_db_pool_connections",
        "PostgreSQL connection pool counts by state",
    );

    const all: Array<{ render(): string[]; name: string; type?: MetricType }> = [
        httpRequestsTotal,
        httpRequestDurationSeconds,
        publicCacheRequestsTotal,
        signatureVerificationsTotal,
        channelHeadSecondsUntilExpiry,
        channelHeadRenewalWindowSeconds,
        sparkleSecondsUntilExpiry,
        repoSecondsUntilExpiry,
        repoBuildDurationSeconds,
        mirrorSyncDurationSeconds,
        mirrorSyncTotal,
        jobsProcessedTotal,
        jobsDurationSeconds,
        jobsQueueDepth,
        workerLastDispatchTimestampSeconds,
        i18nFallbacksTotal,
        sseActiveConnections,
        rateLimitRejectionsTotal,
        uploadReservedBytes,
        uploadActive,
        jobsOldestQueuedSeconds,
        admissionActive,
        admissionWaiting,
        admissionRejectedTotal,
        admissionWaitSeconds,
        emergencyRequestsTotal,
        emergencyDurationSeconds,
        authDecisionsTotal,
        dbPoolConnections,
    ];

    return {
        httpRequestsTotal,
        httpRequestDurationSeconds,
        publicCacheRequestsTotal,
        signatureVerificationsTotal,
        channelHeadSecondsUntilExpiry,
        channelHeadRenewalWindowSeconds,
        sparkleSecondsUntilExpiry,
        repoSecondsUntilExpiry,
        repoBuildDurationSeconds,
        mirrorSyncDurationSeconds,
        mirrorSyncTotal,
        jobsProcessedTotal,
        jobsDurationSeconds,
        jobsQueueDepth,
        workerLastDispatchTimestampSeconds,
        i18nFallbacksTotal,
        sseActiveConnections,
        rateLimitRejectionsTotal,
        uploadReservedBytes,
        uploadActive,
        jobsOldestQueuedSeconds,
        admissionActive,
        admissionWaiting,
        admissionRejectedTotal,
        admissionWaitSeconds,
        emergencyRequestsTotal,
        emergencyDurationSeconds,
        authDecisionsTotal,
        dbPoolConnections,
        render(): string {
            const mem = process.memoryUsage();
            const runtimeLines = [
                "# HELP apiv3_process_resident_memory_bytes Resident memory size in bytes",
                "# TYPE apiv3_process_resident_memory_bytes gauge",
                `apiv3_process_resident_memory_bytes ${mem.rss}`,
                "# HELP apiv3_process_heap_used_bytes V8 heap used in bytes",
                "# TYPE apiv3_process_heap_used_bytes gauge",
                `apiv3_process_heap_used_bytes ${mem.heapUsed}`,
                "# HELP apiv3_process_uptime_seconds Process uptime in seconds",
                "# TYPE apiv3_process_uptime_seconds gauge",
                `apiv3_process_uptime_seconds ${Math.floor(process.uptime())}`,
            ];
            return [...runtimeLines, ...all.flatMap((metric) => metric.render()), ""].join("\n");
        },
        reset(): void {
            httpRequestsTotal.reset();
            httpRequestDurationSeconds.reset();
            publicCacheRequestsTotal.reset();
            signatureVerificationsTotal.reset();
            channelHeadSecondsUntilExpiry.clear();
            channelHeadRenewalWindowSeconds.clear();
            sparkleSecondsUntilExpiry.clear();
            repoSecondsUntilExpiry.clear();
            repoBuildDurationSeconds.reset();
            mirrorSyncDurationSeconds.reset();
            mirrorSyncTotal.reset();
            jobsProcessedTotal.reset();
            jobsDurationSeconds.reset();
            jobsQueueDepth.clear();
            workerLastDispatchTimestampSeconds.clear();
            i18nFallbacksTotal.reset();
            sseActiveConnections.clear();
            rateLimitRejectionsTotal.reset();
            dbPoolConnections.clear();
        },
    };
}

export function getMetrics(): MetricsRegistry {
    if (!globalForMetrics.__betterApiv3Metrics) {
        globalForMetrics.__betterApiv3Metrics = createMetricsRegistry();
    }
    return globalForMetrics.__betterApiv3Metrics;
}

export function normalizeRoutePath(pathname: string): string {
    return pathname
        .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, ":id")
        .replace(/[0-9a-f]{64}/gi, ":sha256");
}
