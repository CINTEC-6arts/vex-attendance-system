export function packInspectionStatuses(statusCodes: readonly number[]): string {
    const bytes = new Uint8Array(Math.ceil(statusCodes.length / 4));
    statusCodes.forEach((statusCode, index) => {
        if (!Number.isInteger(statusCode) || statusCode < 0 || statusCode > 2) {
            throw new Error("Inspection statuses contain an invalid status code.");
        }
        bytes[Math.floor(index / 4)] |= statusCode << ((index % 4) * 2);
    });
    let binary = "";
    bytes.forEach((byte) => { binary += String.fromCharCode(byte); });
    return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function unpackInspectionStatuses(value: string, count: number): number[] {
    if (!Number.isInteger(count) || count < 0) {
        throw new Error("Inspection status count is invalid.");
    }
    const padded = value.replace(/-/g, "+").replace(/_/g, "/")
        .padEnd(Math.ceil(value.length / 4) * 4, "=");
    const binary = atob(padded);
    const requiredBytes = Math.ceil(count / 4);
    if (binary.length !== requiredBytes) {
        throw new Error("This sync payload does not contain valid inspection statuses.");
    }
    const statusCodes = Array.from({ length: count }, (_, index) =>
        binary.charCodeAt(Math.floor(index / 4)) >> ((index % 4) * 2) & 3
    );
    if (statusCodes.some((statusCode) => statusCode > 2)) {
        throw new Error("This sync payload contains an invalid inspection status.");
    }
    const usedBitsInLastByte = count % 4 * 2;
    if (requiredBytes && usedBitsInLastByte
        && (binary.charCodeAt(requiredBytes - 1) >> usedBitsInLastByte) !== 0) {
        throw new Error("This sync payload contains invalid inspection status padding.");
    }
    return statusCodes;
}
