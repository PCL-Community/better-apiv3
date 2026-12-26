import {check, sleep} from "k6";
import http from "k6/http";

const BASE_URL = __ENV.BASE_URL || "http://127.0.0.1:3000";
const ORG_SLUG = __ENV.ORG_SLUG || "demo-org";
const PROJECT_SLUG = __ENV.PROJECT_SLUG || "demo-project";
const CHANNEL_SLUG = __ENV.CHANNEL_SLUG || "stable";
const PLATFORM = __ENV.PLATFORM || "windows";
const ARCH = __ENV.ARCH || "x64";
const PACKAGE_FORMAT = __ENV.PACKAGE_FORMAT || "portable";
const MANIFEST_SHA = __ENV.MANIFEST_SHA || "";
const spike = __ENV.K6_PROFILE === "spike";

if (spike && !/^[0-9a-f]{64}$/.test(MANIFEST_SHA)) {
    throw new Error("K6_PROFILE=spike requires MANIFEST_SHA with 64 lowercase hexadecimal digits");
}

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
        "http_req_duration{endpoint:manifest}": ["p(95)<150", "p(99)<300"],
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

    const manifestUrl = `${BASE_URL}/v3/${ORG_SLUG}/${PROJECT_SLUG}/updates/${CHANNEL_SLUG}?platform=${PLATFORM}&arch=${ARCH}&package_format=${PACKAGE_FORMAT}`;
    const manifestRes = http.get(manifestUrl, {
        headers: {"Accept-Language": "zh-CN,zh;q=0.9,en;q=0.8"},
        tags: {endpoint: "manifest"},
    });
    check(manifestRes, {
        "manifest is 200": (r) => r.status === 200,
        "manifest has ETag when 200": (r) =>
            r.status !== 200 || Boolean(getEtag(r)),
    });

    const etag = getEtag(manifestRes);
    if (manifestRes.status === 200 && etag) {
        const condRes = http.get(manifestUrl, {
            headers: {"If-None-Match": etag},
            tags: {endpoint: "manifest"},
        });
        check(condRes, {
            "conditional manifest returns 304": (r) => r.status === 304,
        });
    }

    const annRes = http.get(
        `${BASE_URL}/v3/${ORG_SLUG}/${PROJECT_SLUG}/announcements?channel=${CHANNEL_SLUG}&locale=zh-CN`,
        {
            tags: {endpoint: "announcements"},
        },
    );
    check(annRes, {
        "announcements list is accessible": (r) =>
            r.status === 200 && Array.isArray(r.json("items")) && Boolean(getEtag(r)),
    });

    if (MANIFEST_SHA) {
        const sigRes = http.get(
            `${BASE_URL}/v3/${ORG_SLUG}/${PROJECT_SLUG}/manifests/${MANIFEST_SHA}.json.mldsa`,
            {
                tags: {endpoint: "manifest_sig"},
            },
        );
        check(sigRes, {
            "signature object is 200": (r) => r.status === 200,
        });
    }

    sleep(0.2);
}
