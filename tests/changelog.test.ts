import { expect, test } from "bun:test";
import { createChangelogCsv, createChangelogEntry } from "../lib/changelog";
import { unzipSync, zipSync } from "fflate";

test("changelog entries export as escaped CSV with timestamps and change sources", () => {
    const entry = createChangelogEntry("event-1", {
        changeType: "attendance",
        teamCode: "1234A",
        division: "ES",
        studentName: 'Alex "A", Example',
        previousStatus: "unprocessed",
        newStatus: "present",
        source: "manual",
        deviceId: "hub-12345678",
        deviceName: "Hub (this device)",
    }, new Date("2026-12-10T12:30:00.000Z"));

    expect(entry.timestamp).toBe("2026-12-10T12:30:00.000Z");
    expect(createChangelogCsv([entry], "Event 1")).toBe(
        '\uFEFF"event","timestamp","change_type","team_code","division","student_name","previous_status","new_status","device_name","device_id","source","previous_note","new_note"\r\n'
        + '"Event 1","2026-12-10T12:30:00.000Z","attendance","1234A","ES","Alex ""A"", Example","unprocessed","present","Hub (this device)","hub-12345678","manual","",""',
    );

    const archive = unzipSync(zipSync({
        "attendance.csv": new TextEncoder().encode("event,student_name,attendance_status"),
        "changelog.csv": new TextEncoder().encode(createChangelogCsv([entry], "Event 1")),
    }));
    expect(Object.keys(archive).sort()).toEqual(["attendance.csv", "changelog.csv"]);
    const downloadedChangelog = new TextDecoder().decode(archive["changelog.csv"]);
    expect(downloadedChangelog).toContain('"previous_status","new_status","device_name","device_id","source"');
    expect(downloadedChangelog).toContain('"unprocessed","present","Hub (this device)","hub-12345678","manual"');
});

test("note changes export previous and new note text", () => {
    const entry = createChangelogEntry("event-1", {
        changeType: "student-note",
        teamCode: "1234A",
        division: "ES",
        studentName: "Alex Example",
        previousStatus: "",
        newStatus: "",
        previousNote: 'Needs "follow-up"',
        newNote: "Reviewed",
        source: "qr-sync",
    });

    expect(createChangelogCsv([entry], "Event 1")).toContain(
        '"student-note","1234A","ES","Alex Example","","","Unknown device","","qr-sync","Needs ""follow-up""","Reviewed"',
    );
});

test("student removals export their old and new active states", () => {
    const entry = createChangelogEntry("event-1", {
        changeType: "student-removal",
        teamCode: "1234A",
        division: "ES",
        studentName: "Alex Example",
        previousStatus: "active",
        newStatus: "removed",
        source: "manual",
    });

    expect(createChangelogCsv([entry], "Event 1")).toContain(
        '"student-removal","1234A","ES","Alex Example","active","removed","Unknown device","","manual"',
    );
});

test("synced student restoration exports its source device and status change", () => {
    const entry = createChangelogEntry("event-1", {
        changeType: "student-removal",
        teamCode: "1234A",
        division: "ES",
        studentName: "Alex Example",
        previousStatus: "removed",
        newStatus: "active",
        source: "live-sync",
        deviceId: "device-12345678",
        deviceName: "Device (device-1)",
    });

    expect(createChangelogCsv([entry], "Event 1")).toContain(
        '"student-removal","1234A","ES","Alex Example","removed","active","Device (device-1)","device-12345678","live-sync"',
    );
});

test("legacy entries without device identity export with an unknown-device label", () => {
    const entry = createChangelogEntry("event-1", {
        changeType: "inspection",
        teamCode: "1234A",
        division: "ES",
        studentName: "",
        previousStatus: "not-inspected",
        newStatus: "inspected",
        source: "manual",
    }, new Date("2026-12-10T12:30:00.000Z"));

    expect(entry.deviceName).toBe("Unknown device");
    expect(createChangelogCsv([entry], "Event 1")).toContain('"Unknown device","","manual"');
});
