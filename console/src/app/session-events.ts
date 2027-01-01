export function securityChannel() {
    try {
        return new BroadcastChannel("apiv3:security");
    } catch {
        return undefined;
    }
}

export function notifySecurityChange() {
    const channel = securityChannel();
    channel?.postMessage("refresh");
    channel?.close();
}

let pendingConfirmations = new AbortController();

export function actionSignal() {
    return pendingConfirmations.signal;
}

export function cancelConfirmations() {
    pendingConfirmations.abort();
    pendingConfirmations = new AbortController();
}
