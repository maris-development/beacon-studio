import { describe, expect, it } from "vitest";
import { DEFAULT_PERMISSIONS } from "../../state/provider-config";
import { approvalDisclosures } from "../approval-items";

describe("approvalDisclosures", () => {
    it("gives only the count for a preview with every permission off", () => {
        expect(
            approvalDisclosures("preview", {
                ...DEFAULT_PERMISSIONS,
                statistics: false,
                rows: false,
                count: false
            })
        ).toEqual(["approval.item.count"]);
    });

    it("adds the statistics and the rows", () => {
        const permissions = { ...DEFAULT_PERMISSIONS, statistics: true, rows: true };
        expect(approvalDisclosures("preview", permissions)).toEqual([
            "approval.item.count",
            "approval.item.statistics",
            "approval.item.rows"
        ]);
    });

    it("gives one item for the column values", () => {
        expect(approvalDisclosures("columnValues", DEFAULT_PERMISSIONS)).toEqual([
            "approval.item.columnValues"
        ]);
    });
});

describe("approvalDisclosures for a view", () => {
    it("gives one item for every permission set", () => {
        const sets = [
            DEFAULT_PERMISSIONS,
            { ...DEFAULT_PERMISSIONS, statistics: true, rows: true, count: true },
            { ...DEFAULT_PERMISSIONS, statistics: false, rows: false, count: false }
        ];
        for (const permissions of sets) {
            expect(approvalDisclosures("view", permissions)).toEqual(["approval.item.view"]);
        }
    });
});
