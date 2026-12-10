import { expect, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { decryptFile } from "./cryptHelper";
import { parseCSVRows } from "./csv";
import { pack } from "./pack";
import { extractTarGz } from "./zipHelper";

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
                "team_code,division,organisation,name,dob,school,image",
                '0001A,ES,"Organisation, One",Private Student,jan2020,Private School,photo.png',
                '0001A,ES,"Organisation, One",Another Student,feb2020,Private School,photo.png',
                "0002B,MS,Organisation Two,Third Student,mar2020,Private School,photo.png",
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
        expect(fs.readFileSync(path.join(confidentialExtracted, "data.csv"), "utf8"))
            .toContain("Private Student");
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
