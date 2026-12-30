import type { Database } from "@/infrastructure/db";
import { type AutomationChannel, type AutomationPlan } from "@/infrastructure/db/schema";
import { ApiError } from "@/infrastructure/http/errors";
import { requireLockedOrganizationRole, requireOrganizationRole } from "@/modules/access/service";

import { parseApproval } from "./protocol";

export const approvalRevoked = "APPROVAL_REVOKED";

export async function requirePlanApproval(
    plan: AutomationPlan,
    config: AutomationChannel,
    tx?: Pick<Database, "select">,
    followUp = false,
) {
    if (plan.publishedAt && !followUp) {
        return;
    }
    const approval = parseApproval(plan.approval);
    if (approval.mode === "scheduled") {
        return;
    }
    const rejected = () => ApiError.conflict(approvalRevoked, "发布授权已撤销，请重新确认发布");
    if (
        !plan.approvedBy
        || !plan.approvalKey
        || !plan.approvalSig
        || plan.revision !== config.revision
        || !config.settings.enabled
        || !config.settings.approvalKeys.includes(plan.approvalKey)
    ) {
        throw rejected();
    }
    try {
        const access = tx
            ? await requireLockedOrganizationRole(tx, plan.approvedBy, approval.orgId, "maintainer")
            : await requireOrganizationRole(plan.approvedBy, approval.orgId, "maintainer");
        if (
            access.publishRevokedAtVersion > (plan.approvedAccessVersion ?? 0)
            || access.accessVersion < (plan.approvedAccessVersion ?? 0)
            || access.policyVersion < (plan.approvedPolicyVersion ?? 0)
        ) {
            throw rejected();
        }
    } catch (error) {
        if (error instanceof ApiError && [403, 404].includes(error.status)) {
            throw rejected();
        }
        throw error;
    }
}
