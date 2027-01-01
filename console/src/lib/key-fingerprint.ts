export async function sha256Hex(bytes: Uint8Array<ArrayBuffer>) {
    const hash = await crypto.subtle.digest("SHA-256", bytes);
    return Array.from(new Uint8Array(hash), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export function fingerprint(base64: string) {
    return sha256Hex(Uint8Array.from(atob(base64), (char) => char.charCodeAt(0)));
}
