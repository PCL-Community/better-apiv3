import { readFileSync } from "node:fs";
import { signWithHardware } from "./device.mjs";
import {
    exact,
    json,
    load,
    POLICY,
    requireThat,
    validatePolicies,
    verifyEnvelope,
} from "./protocol.mjs";

export function rootCommand([operation, payloadPath, rootsPath, ...inputs]) {
    const bytes = readFileSync(payloadPath);
    const roots = load(rootsPath);
    validatePolicies(json(bytes), roots, Date.now());
    if (operation === "sign" && inputs.length === 1) {
        const config = load(inputs[0]);
        exact(config, ["keyid", "device"]);
        const key = roots.find((record) => record.keyid === config.keyid);
        requireThat(key, "device not authorized for root");
        return signWithHardware(config.device, key, POLICY, bytes);
    }
    if (operation === "merge" && inputs.length === 2) {
        const delegation = {
            payloadType: POLICY,
            payload: bytes.toString("base64"),
            signatures: inputs.map(load),
        };
        verifyEnvelope(delegation, POLICY, roots);
        return { roots, delegation };
    }
    throw new Error("Usage: root.mjs sign POLICY ROOTS DEVICE | merge POLICY ROOTS SIG_A SIG_B");
}

if (import.meta.main) {
    process.stdout.write(`${JSON.stringify(rootCommand(process.argv.slice(2)))}
`);
}
