import { expect, test } from "bun:test";
import { packInspectionStatuses, unpackInspectionStatuses } from "../lib/inspectionSync";

test("inspection statuses round-trip with the not-inspected state retained", () => {
    const statuses = [0, 1, 2, 0, 2, 1, 0];
    const packed = packInspectionStatuses(statuses);

    expect(unpackInspectionStatuses(packed, statuses.length)).toEqual(statuses);
});

test("inspection status payloads reject invalid codes and lengths", () => {
    expect(() => packInspectionStatuses([0, 3])).toThrow();
    expect(() => unpackInspectionStatuses("", 1)).toThrow();
    expect(() => unpackInspectionStatuses("Aw", 1)).toThrow();
});
