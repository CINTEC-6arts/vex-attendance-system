import fs from "fs";
import path from "path";
import { createTarGz } from "#lib/zipHelper";
import { computeSHA256, encryptFile } from "#lib/cryptHelper";
import { parseCSVRows } from "#lib/csv";
import { type UnpackedEventData, type PackedEventArchive, type PackedEventData, type PasswordVerifier } from "#lib/types";

async function packArchive(
    eventData: UnpackedEventData,
    sourceDir: string,
    PACKED_DIR: string,
    accessTier: "confidential" | "permissive",
    password: string | null,
): Promise<PackedEventArchive> {
    const tarPath = path.join(PACKED_DIR, `${eventData.dirName}-${accessTier}.tar.gz`);
    const encryptedPath = `${tarPath}.enc`;
    await createTarGz(sourceDir, tarPath);
    fs.mkdirSync(PACKED_DIR, { recursive: true });
    let passwordVerifier: PasswordVerifier | undefined;
    let artifactPath = tarPath;
    if (password) {
        try {
            passwordVerifier = await encryptFile(tarPath, encryptedPath, password, eventData.dirName);
        } catch (error) {
            fs.rmSync(encryptedPath, { force: true });
            throw error;
        } finally {
            fs.rmSync(tarPath, { force: true });
        }
        artifactPath = encryptedPath;
    }

    const sha256Hash = await computeSHA256(artifactPath);

    return {
        artifactPath: path.basename(artifactPath),
        isEncrypted: !!password,
        SHA256: sha256Hash,
        size: fs.statSync(artifactPath).size,
        ...(passwordVerifier ? { passwordVerifier } : {}),
    };
}

function createInspectionCsv(text: string): string {
    const rows = parseCSVRows(text);
    if (rows.length < 2) throw new Error("CSV does not contain any records.");
    const headers = rows[0].map((header) => header.replace(/^\uFEFF/, "").toLowerCase());
    const columns = ["team_code", "division", "organisation"].map((header) => {
        const index = headers.indexOf(header);
        if (index < 0) throw new Error(`CSV is missing columns: ${header}.`);
        return index;
    });
    const teams = new Map<string, string[]>();
    rows.slice(1).forEach((row, rowIndex) => {
        const values = columns.map((index) => row[index] || "");
        if (!values[0] || !values[1] || !values[2]) {
            throw new Error(`CSV row ${rowIndex + 2} is missing team, division, or organisation information.`);
        }
        teams.set(JSON.stringify(values), values);
    });
    const quote = (value: string): string => /[",\r\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value;
    return [
        "team_code,division,organisation",
        ...[...teams.values()].map((values) => values.map(quote).join(",")),
    ].join("\n");
}

function createConfidentialCsv(text: string): string {
    const rows = parseCSVRows(text);
    if (rows.length < 2) throw new Error("CSV does not contain any records.");
    const headers = rows[0].map((header) => header.replace(/^\uFEFF/, "").toLowerCase());
    const dobIndex = headers.indexOf("dob");
    const includedColumns = headers.map((_, index) => index).filter((index) => index !== dobIndex);
    const quote = (value: string): string => /[",\r\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value;
    return [
        includedColumns.map((index) => quote(rows[0][index])).join(","),
        ...rows.slice(1).map((row) => includedColumns.map((index) => quote(row[index] || "")).join(",")),
    ].join("\n");
}

export async function pack(eventData: UnpackedEventData, UNPACKED_DIR: string, PACKED_DIR: string): Promise<PackedEventData> {
    const eventDirPath = path.join(UNPACKED_DIR, eventData.dirName);
    if (!fs.existsSync(eventDirPath)) throw new Error(`Directory ${eventDirPath} does not exist.`);
    if (eventData.permissivePassword && !eventData.confidentialPassword) {
        throw new Error(`A confidential password is required when permissive access is enabled for ${eventData.eventName}.`);
    }
    if (
        eventData.permissivePassword
        && eventData.permissivePassword === eventData.confidentialPassword
    ) {
        throw new Error(`Confidential and permissive passwords must differ for ${eventData.eventName}.`);
    }

    fs.mkdirSync(PACKED_DIR, { recursive: true });
    const confidentialDir = fs.mkdtempSync(path.join(PACKED_DIR, `${eventData.dirName}-confidential-`));
    let confidential: PackedEventArchive;
    try {
        const sourceDataPath = path.join(eventDirPath, "data.csv");
        fs.cpSync(eventDirPath, confidentialDir, {
            recursive: true,
            filter: (source) => path.resolve(source) !== path.resolve(sourceDataPath),
        });
        fs.writeFileSync(
            path.join(confidentialDir, "data.csv"),
            createConfidentialCsv(fs.readFileSync(sourceDataPath, "utf8")),
        );
        confidential = await packArchive(
            eventData,
            confidentialDir,
            PACKED_DIR,
            "confidential",
            eventData.confidentialPassword,
        );
    } finally {
        fs.rmSync(confidentialDir, { recursive: true, force: true });
    }
    let permissive: PackedEventArchive | null = null;
    if (eventData.permissivePassword) {
        const inspectionDir = fs.mkdtempSync(path.join(PACKED_DIR, `${eventData.dirName}-inspection-`));
        try {
            fs.writeFileSync(
                path.join(inspectionDir, "inspection.csv"),
                createInspectionCsv(fs.readFileSync(path.join(eventDirPath, "data.csv"), "utf8")),
            );
            permissive = await packArchive(
                eventData,
                inspectionDir,
                PACKED_DIR,
                "permissive",
                eventData.permissivePassword,
            );
        } finally {
            fs.rmSync(inspectionDir, { recursive: true, force: true });
        }
    }

    return {
        eventName: eventData.eventName,
        dirName: eventData.dirName,
        access: { confidential, permissive },
    };
}