import { describe, expect, it } from "vitest";
import { DEFAULT_PERMISSIONS } from "../../state/config";
import { approvalItems } from "../approval-items";

describe("approvalItems", () => {
    it("gives only the count for a preview with every permission off", () => {
        expect(
            approvalItems("preview", {
                ...DEFAULT_PERMISSIONS,
                statistics: false,
                rows: false,
                count: false
            })
        ).toEqual(["approval.item.count"]);
    });

    it("adds the statistics and the rows", () => {
        const permissions = { ...DEFAULT_PERMISSIONS, statistics: true, rows: true };
        expect(approvalItems("preview", permissions)).toEqual([
            "approval.item.count",
            "approval.item.statistics",
            "approval.item.rows"
        ]);
    });

    it("gives one item for the column values", () => {
        expect(approvalItems("columnValues", DEFAULT_PERMISSIONS)).toEqual([
            "approval.item.columnValues"
        ]);
    });
});

describe("approvalItems for a view", () => {
    it("gives one item for every permission set", () => {
        const sets = [
            DEFAULT_PERMISSIONS,
            { ...DEFAULT_PERMISSIONS, statistics: true, rows: true, count: true },
            { ...DEFAULT_PERMISSIONS, statistics: false, rows: false, count: false }
        ];
        for (const permissions of sets) {
            expect(approvalItems("view", permissions)).toEqual(["approval.item.view"]);
        }
    });
});
