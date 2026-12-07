import { lookup } from "node:dns/promises";
import { isIP } from "node:net";

import { ApiError } from "./errors";

function ipv4ToUint32(ip: string): number | null {
    const parts = ip.split(".");
    if (parts.length !== 4) {
        return null;
    }
    let result = 0;
    for (const part of parts) {
        if (!/^\d{1,3}$/.test(part)) {
            return null;
        }
        const value = Number(part);
        if (value < 0 || value > 255) {
            return null;
        }
        result = (
                     (
                         result << 8
                     ) | value
                 ) >>> 0;
    }
    return result;
}

function isBlockedIpv4(ip: string): boolean {
    const value = ipv4ToUint32(ip);
    if (value === null) {
        return true;
    }
    const first = (
                      value >>> 24
                  ) & 0xff;
    const second = (
                       value >>> 16
                   ) & 0xff;
    // 0.0.0.0/8 (this host / unspecified)
    if (first === 0) {
        return true;
    }
    // 10.0.0.0/8 (RFC 1918)
    if (first === 10) {
        return true;
    }
    // 100.64.0.0/10 (RFC 6598 CGNAT)
    if (first === 100 && second >= 64 && second <= 127) {
        return true;
    }
    // 127.0.0.0/8 (loopback)
    if (first === 127) {
        return true;
    }
    // 169.254.0.0/16 (link-local & cloud metadata 169.254.169.254)
    if (first === 169 && second === 254) {
        return true;
    }
    // 172.16.0.0/12 (RFC 1918)
    if (first === 172 && second >= 16 && second <= 31) {
        return true;
    }
    // 192.0.0.0/24, 192.0.2.0/24, 192.168.0.0/16
    if (first === 192 && second === 168) {
        return true;
    }
    if (first === 192 && second === 0 && (
        (
            (
                value >>> 8
            ) & 0xff
        ) === 0 || (
            (
                value >>> 8
            ) & 0xff
        ) === 2
    )) {
        return true;
    }
    // 198.18.0.0/15 (benchmarking), 198.51.100.0/24
    if (first === 198 && (
        second === 18 || second === 19
    )) {
        return true;
    }
    // 224.0.0.0/4 (multicast) and 240.0.0.0/4 (reserved / broadcast)
    return first >= 224;
}

function parseIpv6Segments(ip: string): number[] | null {
    const zoneIndex = ip.indexOf("%");
    const clean = zoneIndex >= 0
        ? ip.slice(0, zoneIndex)
        : ip;
    const lower = clean.toLowerCase();

    // Handle embedded IPv4 suffix like ::ffff:127.0.0.1
    const lastColon = lower.lastIndexOf(":");
    const tail = lastColon >= 0
        ? lower.slice(lastColon + 1)
        : "";
    let normalized = lower;
    if (tail.includes(".")) {
        const ipv4 = ipv4ToUint32(tail);
        if (ipv4 === null) {
            return null;
        }
        const hi = (
            (
                ipv4 >>> 16
            ) & 0xffff
        ).toString(16);
        const lo = (
            ipv4 & 0xffff
        ).toString(16);
        normalized = `${lower.slice(0, lastColon + 1)}${hi}:${lo}`;
    }

    const halves = normalized.split("::");
    if (halves.length > 2) {
        return null;
    }
    const left = halves[0]
        ? halves[0].split(":").filter(Boolean)
        : [];
    const right = halves.length === 2 && halves[1]
        ? halves[1].split(":").filter(Boolean)
        : [];
    const missing = 8 - (
        left.length + right.length
    );
    if (halves.length === 1 && missing !== 0) {
        return null;
    }
    if (halves.length === 2 && missing < 1) {
        return null;
    }
    const hexParts = [...left, ...Array<string>(missing).fill("0"), ...right];
    if (hexParts.length !== 8) {
        return null;
    }
    const segments: number[] = [];
    for (const part of hexParts) {
        if (!/^[0-9a-f]{1,4}$/.test(part)) {
            return null;
        }
        segments.push(Number.parseInt(part, 16));
    }
    return segments;
}

function isBlockedIpv6(ip: string): boolean {
    const segs = parseIpv6Segments(ip);
    if (!segs) {
        return true;
    }
    // :: (unspecified) and ::1 (loopback)
    const allZeroPrefix =
        segs[0] === 0 &&
        segs[1] === 0 &&
        segs[2] === 0 &&
        segs[3] === 0 &&
        segs[4] === 0 &&
        segs[5] === 0;
    if (allZeroPrefix && segs[6] === 0 && (
        segs[7] === 0 || segs[7] === 1
    )) {
        return true;
    }
    // ::ffff:0:0/96 IPv4-mapped IPv6
    if (
        segs[0] === 0 &&
        segs[1] === 0 &&
        segs[2] === 0 &&
        segs[3] === 0 &&
        segs[4] === 0 &&
        segs[5] === 0xffff
    ) {
        const ipv4 = `${(
                            segs[6]! >>> 8
                        ) & 0xff}.${segs[6]! & 0xff}.${(
                                                           segs[7]! >>> 8
                                                       ) & 0xff}.${segs[7]! & 0xff}`;
        return isBlockedIpv4(ipv4);
    }
    // 64:ff9b::/96 (NAT64 well-known prefix)
    if (
        segs[0] === 0x0064 &&
        segs[1] === 0xff9b &&
        segs[2] === 0 &&
        segs[3] === 0 &&
        segs[4] === 0 &&
        segs[5] === 0
    ) {
        const ipv4 = `${(
                            segs[6]! >>> 8
                        ) & 0xff}.${segs[6]! & 0xff}.${(
                                                           segs[7]! >>> 8
                                                       ) & 0xff}.${segs[7]! & 0xff}`;
        return isBlockedIpv4(ipv4);
    }
    // fc00::/7 (unique local)
    if ((
            segs[0]! & 0xfe00
        ) === 0xfc00) {
        return true;
    }
    // fe80::/10 (link-local)
    if ((
            segs[0]! & 0xffc0
        ) === 0xfe80) {
        return true;
    }
    // ff00::/8 (multicast)
    if ((
            segs[0]! & 0xff00
        ) === 0xff00) {
        return true;
    }
    return false;
}

export function isBlockedIpAddress(rawIp: string): boolean {
    const ip = rawIp.replace(/^\[|\]$/g, "").trim();
    const version = isIP(ip);
    if (version === 4) {
        return isBlockedIpv4(ip);
    }
    if (version === 6) {
        return isBlockedIpv6(ip);
    }
    return true;
}

function stripBrackets(hostname: string): string {
    return hostname.replace(/^\[|\]$/g, "").trim().toLowerCase().replace(/\.+$/, "");
}

export function isBlockedHostnameSyntax(hostname: string): boolean {
    const host = stripBrackets(hostname);
    if (!host) {
        return true;
    }
    if (
        host === "localhost" ||
        host.endsWith(".localhost") ||
        host.endsWith(".local") ||
        host.endsWith(".internal") ||
        host === "metadata.google.internal"
    ) {
        return true;
    }
    if (isIP(host) !== 0) {
        return isBlockedIpAddress(host);
    }
    // Block integer/hex/octal obfuscated IPv4 hostnames (e.g. 2130706433, 0x7f000001)
    if (/^(?:0x[0-9a-f]+|\d+)$/.test(host)) {
        return true;
    }
    return false;
}

export function assertSafeHostnameSyntax(hostname: string): void {
    if (isBlockedHostnameSyntax(hostname)) {
        throw ApiError.badRequest(
            "MIRROR_HOST_BLOCKED",
            "镜像主机地址不允许指向回环、内网或保留地址",
        );
    }
}

export async function assertPublicHostname(hostname: string): Promise<void> {
    if (isBlockedHostnameSyntax(hostname)) {
        throw new Error("MIRROR_HOST_BLOCKED");
    }
    const host = stripBrackets(hostname);
    if (isIP(host) !== 0) {
        if (isBlockedIpAddress(host)) {
            throw new Error("MIRROR_HOST_BLOCKED");
        }
        return;
    }
    const records = await lookup(host, { all: true, verbatim: true });
    if (records.length === 0) {
        throw new Error("MIRROR_HOST_UNRESOLVED");
    }
    for (const record of records) {
        if (isBlockedIpAddress(record.address)) {
            throw new Error("MIRROR_HOST_BLOCKED");
        }
    }
}
