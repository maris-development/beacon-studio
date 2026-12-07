import type { ApprovalRequest } from "../core/registry";
import type { AssistantMessageKey } from "../i18n";
import type { AssistantPermissions } from "../core/types";

/** The message keys of what the provider gets after an approval. */
export function approvalItems(
    kind: ApprovalRequest["kind"],
    permissions: AssistantPermissions
): AssistantMessageKey[] {
    if (kind === "columnValues") {
        return ["approval.item.columnValues"];
    }
    if (kind === "view") {
        return ["approval.item.view"];
    }
    // A preview always gives the count and the column names to the model.
    const items: AssistantMessageKey[] = ["approval.item.count"];
    if (permissions.statistics) {
        items.push("approval.item.statistics");
    }
    if (permissions.rows) {
        items.push("approval.item.rows");
    }
    return items;
}
