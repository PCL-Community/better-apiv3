import {check, sleep} from "k6";
import http from "k6/http";
import {Counter} from "k6/metrics";

const BASE_URL = __ENV.BASE_URL || "http://127.0.0.1:3000";
const SESSION_COOKIE = __ENV.SESSION_COOKIE || "";
const ORG_ID = __ENV.ORG_ID || "";
const PROJECT_ID = __ENV.PROJECT_ID || "";
const JOB_ID = __ENV.JOB_ID || "";
const snapshots = new Counter("sse_snapshots");
const JOB_URL = `${BASE_URL}/api/v3/organizations/${ORG_ID}/projects/${PROJECT_ID}/jobs/${JOB_ID}`;

if (!SESSION_COOKIE || !ORG_ID || !PROJECT_ID || !JOB_ID) {
    throw new Error("SESSION_COOKIE, ORG_ID, PROJECT_ID and JOB_ID are required");
}

export const options = {
    scenarios: {
        admin_reads: {
            executor: "constant-vus",
            vus: 10,
            duration: "1m",
            exec: "adminReads",
        },
        sse_connections: {
            executor: "constant-vus",
            vus: 20,
            duration: "1m",
            exec: "sseProbe",
        },
    },
    thresholds: {
        checks: ["rate==1"],
        sse_snapshots: ["count>0"],
        http_req_failed: ["rate<0.01"],
        "http_req_duration{endpoint:admin_jobs}": ["p(95)<300"],
        "http_req_duration{endpoint:admin_audit}": ["p(95)<300"],
    },
};

function authHeaders() {
    return {Accept: "application/json", Cookie: SESSION_COOKIE};
}

export function adminReads() {
    const auditRes = http.get(
        `${BASE_URL}/api/v3/organizations/${ORG_ID}/audit-logs?limit=25`,
        {
            headers: authHeaders(),
            tags: {endpoint: "admin_audit"},
        },
    );
    check(auditRes, {
        "audit logs 200": (r) => r.status === 200,
    });

    const jobRes = http.get(JOB_URL, {
        headers: authHeaders(),
        tags: {endpoint: "admin_jobs"},
    });
    check(jobRes, {
        "job detail 200": (r) => r.status === 200 && r.json("id") === JOB_ID,
    });

    sleep(0.5);
}

export function sseProbe() {
    // Open SSE stream with a bounded timeout to verify concurrent slot accounting & cleanup
    const res = http.get(
        `${JOB_URL}/events`,
        {
            headers: {
                ...authHeaders(),
                Accept: "text/event-stream",
            },
            timeout: "5s",
            responseCallback: http.expectedStatuses(200, 429),
            tags: {endpoint: "admin_sse"},
        },
    );
    const snapshot = res.status === 200 && res.body.includes("event: snapshot");
    snapshots.add(snapshot
        ? 1
        : 0);
    check(res, {
        "sse returns 200 or 429 (cap enforced)": (r) =>
            snapshot || (
                         r.status === 429 && r.json("code") === "RATE_LIMITED"
                     ),
    });
    sleep(1);
}
