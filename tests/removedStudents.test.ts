import { expect, test } from "bun:test";
import { getActiveStudents, removedStudentKey } from "../lib/removedStudents";

test("active student filtering excludes only removed students in this event", () => {
    const students = [
        { teamCode: "1234A", division: "ES", name: "Alex" },
        { teamCode: "1234A", division: "ES", name: "Sam" },
    ];
    const removed = { [removedStudentKey("event-1", students[0])]: true };

    expect(getActiveStudents("event-1", students, removed)).toEqual([students[1]]);
    expect(getActiveStudents("event-2", students, removed)).toEqual(students);
});
