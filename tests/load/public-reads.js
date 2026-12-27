import {check, sleep} from "k6";
import crypto from "k6/crypto";
import encoding from "k6/encoding";
import http from "k6/http";

const BASE_URL = __ENV.BASE_URL || "http://127.0.0.1:3000";
const ORG_SLUG = __ENV.ORG_SLUG || "demo-org";
const PROJECT_SLUG = __ENV.PROJECT_SLUG || "demo-project";
const CHANNEL_SLUG = __ENV.CHANNEL_SLUG || "stable";
const spike = __ENV.K6_PROFILE === "spike";

export const options = {
    scenarios: {
        public_reads: {
            executor: "ramping-vus",
            startVUs: spike
                ? 5
                : 10,
            stages: spike
                ? [
                    {duration: "6s", target: 30},
                    {duration: "4s", target: 300},
                    {duration: "20s", target: 300},
                    {duration: "3s", target: 10},
                    {duration: "8s", target: 10},
                    {duration: "2s", target: 0},
                ]
                : [
                    {duration: "30s", target: 50},
                    {duration: "2m", target: 150},
                    {duration: "30s", target: 0},
                ],
        },
    },
    thresholds: {
        checks: ["rate==1"],
        http_req_failed: ["rate<0.005"],
        "http_req_duration{endpoint:head}": ["p(95)<150", "p(99)<300"],
        "http_req_duration{endpoint:index}": ["p(95)<150", "p(99)<300"],
        "http_req_duration{endpoint:announcements}": ["p(95)<150", "p(99)<300"],
        "http_req_duration{endpoint:ready}": ["p(95)<100"],
    },
};

function getEtag(response) {
    return response.headers.Etag || response.headers.ETag || response.headers.etag;
}

export default function publicReads() {
    const readyRes = http.get(`${BASE_URL}/v3/ready`, {
        tags: {endpoint: "ready"},
    });
    check(readyRes, {
        "ready is 200": (r) => r.status === 200,
    });

    const project = `${BASE_URL}/v3/${ORG_SLUG}/${PROJECT_SLUG}`;
    const headUrl = `${project}/channels/${CHANNEL_SLUG}/head`;
    const head = http.get(headUrl, {
        tags: {endpoint: "head"},
    });
    check(head, {
        "channel head is signed and cacheable": (r) =>
            r.status === 200 && Boolean(getEtag(r)) && r.json("signatures").length === 2,
    });

    const etag = getEtag(head);
    if (head.status === 200 && etag) {
        const condRes = http.get(headUrl, {
            headers: {"If-None-Match": etag},
            tags: {endpoint: "head"},
        });
        check(condRes, {
            "conditional head returns 304": (r) => r.status === 304,
        });
        const payload = JSON.parse(encoding.b64decode(head.json("payload"), "std", "s"));
        const hash = payload.index.sha256;
        const index = http.get(`${project}/indexes/${hash}.json`, {
            tags: {endpoint: "index"},
        });
        check(index, {
            "index matches the signed digest": (r) => r.status === 200 && crypto.sha256(
                r.body,
                "hex",
            ) === hash,
        });
    }

    const annRes = http.get(
        `${project}/announcements?channel=${CHANNEL_SLUG}&locale=zh-CN`,
        {
            tags: {endpoint: "announcements"},
        },
    );
    check(annRes, {
        "announcements list is accessible": (r) =>
            r.status === 200 && Array.isArray(r.json("items")) && Boolean(getEtag(r)),
    });

    sleep(0.2);
}
