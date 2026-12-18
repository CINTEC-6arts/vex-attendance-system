import { expect, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { decryptFile } from "../lib/cryptHelper";
import { parseCSVRows } from "../lib/csv";
import { pack } from "../lib/pack";
import { loadPackedEvent } from "../src/packedData";
import { extractTarGz } from "../lib/zipHelper";

test("archive fetches are versioned by their digest", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "vex-archive-cache-test-"));
    try {
        const source = path.join(root, "source");
        const eventDir = path.join(source, "event-test");
        const output = path.join(root, "output");
        fs.mkdirSync(eventDir, { recursive: true });
        fs.writeFileSync(
            path.join(eventDir, "data.csv"),
            "team_code,division,organisation,name\n0001A,ES,Test Org,Test Student",
        );

        const packed = await pack({
            eventName: "Test event",
            dirName: "event-test",
            confidentialPassword: null,
            permissivePassword: null,
        }, source, output);
        const archive = packed.access.confidential;
        const archiveBytes = fs.readFileSync(path.join(output, archive.artifactPath));
        let requestedUrl = "";

        const loaded = await loadPackedEvent(packed, async (url) => {
            requestedUrl = url;
            return new Response(archiveBytes);
        });

        expect(requestedUrl).toBe(
            `data/${encodeURIComponent(archive.artifactPath)}?v=${encodeURIComponent(archive.SHA256)}`,
        );
        expect(loaded.files.has("data.csv")).toBe(true);
    } finally {
        fs.rmSync(root, { recursive: true, force: true });
    }
});

test("permissive archive contains only distinct team inspection data", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "vex-access-tier-test-"));
    try {
        const source = path.join(root, "source");
        const eventDir = path.join(source, "event-test");
        const output = path.join(root, "output");
        fs.mkdirSync(path.join(eventDir, "images"), { recursive: true });
        fs.writeFileSync(
            path.join(eventDir, "data.csv"),
            [
                "team_code,division,organisation,name,dob,school,image,submittedStudentProof,submittedConsentForm,withinDivisionAgeRange",
                '0001A,ES,"Organisation, One",Private Student,private-dob-1,Private School,photo.png,yes,no,yes',
                '0001A,ES,"Organisation, One",Another Student,private-dob-2,Private School,photo.png,no,yes,yes',
                "0002B,MS,Organisation Two,Third Student,private-dob-3,,,yes,yes,",
            ].join("\n"),
        );
        fs.writeFileSync(path.join(eventDir, "images", "photo.png"), "private image");

        const packed = await pack({
            eventName: "Test event",
            dirName: "event-test",
            confidentialPassword: "confidential-test-password",
            permissivePassword: "inspection-test-password",
        }, source, output);
        const archive = packed.access.permissive;
        expect(archive?.isEncrypted).toBe(true);
        if (!archive) throw new Error("Permissive archive was not created.");

        const tarPath = path.join(root, "inspection.tar.gz");
        const extracted = path.join(root, "extracted");
        await decryptFile(path.join(output, archive.artifactPath), tarPath, "inspection-test-password");
        await extractTarGz(tarPath, extracted);

        expect(fs.readdirSync(extracted)).toEqual(["inspection.csv"]);
        const csv = fs.readFileSync(path.join(extracted, "inspection.csv"), "utf8");
        const rows = parseCSVRows(csv);
        expect(rows).toEqual([
            ["team_code", "division", "organisation"],
            ["0001A", "ES", "Organisation, One"],
            ["0002B", "MS", "Organisation Two"],
        ]);
        expect(csv).not.toContain("Private Student");
        expect(csv).not.toContain("Private School");

        const confidentialTar = path.join(root, "confidential.tar.gz");
        const confidentialExtracted = path.join(root, "confidential-extracted");
        await decryptFile(
            path.join(output, packed.access.confidential.artifactPath),
            confidentialTar,
            "confidential-test-password",
        );
        await extractTarGz(confidentialTar, confidentialExtracted);
        const confidentialCsv = fs.readFileSync(path.join(confidentialExtracted, "data.csv"), "utf8");
        const confidentialRows = parseCSVRows(confidentialCsv);
        expect(confidentialRows[0]).toEqual([
            "team_code",
            "division",
            "organisation",
            "name",
            "school",
            "image",
            "submittedStudentProof",
            "submittedConsentForm",
            "withinDivisionAgeRange",
        ]);
        expect(confidentialRows[1]).toEqual([
            "0001A",
            "ES",
            "Organisation, One",
            "Private Student",
            "Private School",
            "photo.png",
            "yes",
            "no",
            "yes",
        ]);
        expect(confidentialRows[3]).toEqual([
            "0002B",
            "MS",
            "Organisation Two",
            "Third Student",
            "",
            "",
            "yes",
            "yes",
            "",
        ]);
        expect(confidentialCsv).not.toContain("private-dob");
        expect(fs.existsSync(path.join(confidentialExtracted, "images", "photo.png"))).toBe(true);
    } finally {
        fs.rmSync(root, { recursive: true, force: true });
    }
});

test("pack rejects identical access passwords", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "vex-access-tier-test-"));
    try {
        const eventDir = path.join(root, "event-test");
        fs.mkdirSync(eventDir);
        await expect(pack({
            eventName: "Test event",
            dirName: "event-test",
            confidentialPassword: "same-password",
            permissivePassword: "same-password",
        }, root, path.join(root, "output"))).rejects.toThrow("must differ");
    } finally {
        fs.rmSync(root, { recursive: true, force: true });
    }
});
