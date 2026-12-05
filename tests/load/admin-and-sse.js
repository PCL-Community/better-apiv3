import http from "k6/http";
import {check, sleep} from "k6";

const BASE_URL = __ENV.BASE_URL || "http://127.0.0.1:3000";
const SESSION_COOKIE = __ENV.SESSION_COOKIE || "";
const ORG_ID = __ENV.ORG_ID || "";
const PROJECT_ID = __ENV.PROJECT_ID || "";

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
        http_req_failed: ["rate<0.01"],
        "http_req_duration{endpoint:admin_jobs}": ["p(95)<300"],
        "http_req_duration{endpoint:admin_audit}": ["p(95)<300"],
    },
};

function authHeaders() {
    const headers = {Accept: "application/json"};
    if (SESSION_COOKIE) {
        headers.Cookie = SESSION_COOKIE;
    }
    return headers;
}

export function adminReads() {
    if (!SESSION_COOKIE || !ORG_ID) {
        sleep(1);
        return;
    }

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

    if (PROJECT_ID) {
        const jobsRes = http.get(
            `${BASE_URL}/api/v3/organizations/${ORG_ID}/projects/${PROJECT_ID}/jobs?limit=25`,
            {
                headers: authHeaders(),
                tags: {endpoint: "admin_jobs"},
            },
        );
        check(jobsRes, {
            "jobs list 200": (r) => r.status === 200,
        });
    }

    sleep(0.5);
}

export function sseProbe() {
    if (!SESSION_COOKIE || !ORG_ID || !PROJECT_ID) {
        sleep(1);
        return;
    }

    // Open SSE stream with a bounded timeout to verify concurrent slot accounting & cleanup
    const res = http.get(
        `${BASE_URL}/api/v3/organizations/${ORG_ID}/projects/${PROJECT_ID}/jobs/events`,
        {
            headers: {
                ...authHeaders(),
                Accept: "text/event-stream",
            },
            timeout: "5s",
            tags: {endpoint: "admin_sse"},
        },
    );
    check(res, {
        "sse returns 200 or 429 (cap enforced)": (r) =>
            r.status === 200 || r.status === 429 || r.status === 0,
    });
    sleep(1);
}
