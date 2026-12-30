import { spawnSync } from "node:child_process";
import { isAbsolute } from "node:path";
import { fileURLToPath } from "node:url";
import { checkSignature, exact, HEAD, inspectKey, pae, POLICY, requireThat } from "./protocol.mjs";

export class DeviceError extends Error {}

const PKCS11_BIN = fileURLToPath(new URL("./bin/pkcs11", import.meta.url));

export function validateDevice(device) {
    exact(device, ["module", "tokenSerial", "ckaIdHex", "pinFile"]);
    requireThat(
        isAbsolute(device.module)
            && isAbsolute(device.pinFile)
            && typeof device.tokenSerial === "string"
            && /^[\x20-\x7e]{1,16}$/.test(device.tokenSerial)
            && typeof device.ckaIdHex === "string"
            && /^(?:[0-9a-f]{2}){1,128}$/.test(device.ckaIdHex),
        "invalid device settings",
    );
}

export function signWithHardware(device, key, type, bytes) {
    requireThat(type === HEAD || type === POLICY, "unknown signing purpose");
    inspectKey(key);
    validateDevice(device);
    const message = pae(type, bytes);
    const result = spawnSync(
        PKCS11_BIN,
        [key.algorithm, device.module, device.tokenSerial, device.ckaIdHex, device.pinFile],
        {
            input: message,
            timeout: 30_000,
            killSignal: "SIGKILL",
            maxBuffer: 16_384,
            env: { PATH: "/usr/bin:/bin" },
        },
    );
    if (result.status !== 0 || result.error) {
        const code = /^\w+ failed: \w+$/m.exec(result.stderr?.toString() ?? "");
        throw new DeviceError(code?.[0] ?? "PKCS #11 device operation failed");
    }
    const signature = { keyid: key.keyid, sig: result.stdout.toString("base64") };
    try {
        checkSignature(key, message, signature);
    } catch {
        throw new DeviceError("hardware signature failed local verification");
    }
    return signature;
}
