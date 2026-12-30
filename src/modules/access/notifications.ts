import { publishJobUpdate, subscribeJobEvents } from "@/modules/jobs/events";

function topic(userId: string, organizationId?: string) {
    return "access:" + JSON.stringify([userId, organizationId]);
}

export function notifySessionEnded(userId: string) {
    publishJobUpdate(topic(userId));
}

export function notifyAccessChange(userId: string, organizationId: string) {
    publishJobUpdate(topic(userId, organizationId));
}

export function notifyRuleRemoved(organizationId: string) {
    publishJobUpdate("access:organization:" + organizationId);
}

export function watchAccess(userId: string, organizationId: string, wake: () => void) {
    const unsubscribeSession = subscribeJobEvents(topic(userId), wake);
    const unsubscribeMembership = subscribeJobEvents(topic(userId, organizationId), wake);
    const unsubscribeOrganization = subscribeJobEvents(
        "access:organization:" + organizationId,
        wake,
    );
    return () => {
        unsubscribeOrganization();
        unsubscribeSession();
        unsubscribeMembership();
    };
}
