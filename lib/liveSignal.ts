export type LiveSignalDescription = {
    type: "offer" | "answer";
    sdp: string;
};

type Candidate = {
    address: string;
    port: number;
};

const ipv4CandidateSentinel = new Uint8Array(6);

function isIpv4(value: string): boolean {
    const octets = value.split(".");
    return octets.length === 4 && octets.every((octet) => {
        if (!/^\d{1,3}$/.test(octet)) return false;
        const number = Number(octet);
        return number >= 0 && number <= 255;
    });
}

function toAscii(value: string, label: string): Uint8Array {
    const bytes = new Uint8Array(value.length);
    for (let index = 0; index < value.length; index += 1) {
        const code = value.charCodeAt(index);
        if (code > 0x7f) throw new Error(`The ${label} must contain ASCII characters only.`);
        bytes[index] = code;
    }
    return bytes;
}

function fromAscii(bytes: Uint8Array, label: string): string {
    if (bytes.some((byte) => byte > 0x7f)) throw new Error(`The ${label} is not valid ASCII.`);
    const chunks: string[] = [];
    for (let offset = 0; offset < bytes.length; offset += 0x8000) {
        chunks.push(String.fromCharCode(...bytes.subarray(offset, offset + 0x8000)));
    }
    return chunks.join("");
}

function parseCandidateAddress(line: string): { address: string; port: number; transport: string; type: string } {
    const candidateLine = line.replace(/^a=/, "");
    if (!candidateLine.startsWith("candidate:") || /[\u0000-\u001f\u007f]/.test(candidateLine)) {
        throw new Error("The WebRTC description contains an invalid ICE candidate.");
    }
    const fields = candidateLine.split(/\s+/);
    if (!fields[0]?.startsWith("candidate:") || fields.length < 8 || fields[6]?.toLowerCase() !== "typ") {
        throw new Error("The WebRTC description contains an invalid ICE candidate.");
    }
    const port = Number(fields[5]);
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
        throw new Error("The WebRTC description contains an invalid ICE candidate port.");
    }
    return { address: fields[4], port, transport: fields[2].toLowerCase(), type: fields[7].toLowerCase() };
}

function parseDescription(sdp: string): {
    fingerprint: Uint8Array;
    ufrag: Uint8Array;
    password: Uint8Array;
    ipv4Candidates: Candidate[];
    fallbackCandidates: string[];
} {
    const lines = sdp.split(/\r?\n/);
    const fingerprintLine = lines.find((line) => line.startsWith("a=fingerprint:sha-256 "));
    const fingerprintHex = fingerprintLine?.slice("a=fingerprint:sha-256 ".length).replace(/:/g, "");
    if (!fingerprintHex || !/^[0-9a-f]{64}$/i.test(fingerprintHex)) {
        throw new Error("The WebRTC description is missing a SHA-256 DTLS fingerprint.");
    }
    const fingerprint = new Uint8Array(32);
    for (let index = 0; index < fingerprint.length; index += 1) {
        fingerprint[index] = Number.parseInt(fingerprintHex.slice(index * 2, index * 2 + 2), 16);
    }

    const ufragLine = lines.find((line) => line.startsWith("a=ice-ufrag:"));
    const passwordLine = lines.find((line) => line.startsWith("a=ice-pwd:"));
    if (!ufragLine || !passwordLine) throw new Error("The WebRTC description is missing ICE credentials.");
    const ufrag = toAscii(ufragLine.slice("a=ice-ufrag:".length), "ICE username fragment");
    const password = toAscii(passwordLine.slice("a=ice-pwd:".length), "ICE password");
    if (!ufrag.length || ufrag.length > 255 || !password.length || password.length > 255) {
        throw new Error("The ICE credentials must each contain between 1 and 255 ASCII bytes.");
    }

    const ipv4Candidates: Candidate[] = [];
    const fallbackCandidates: string[] = [];
    lines.filter((line) => line.startsWith("a=candidate:")).forEach((line) => {
        const candidate = parseCandidateAddress(line);
        if (candidate.transport === "udp" && candidate.type === "host" && isIpv4(candidate.address)) {
            ipv4Candidates.push({ address: candidate.address, port: candidate.port });
        } else {
            fallbackCandidates.push(line.slice(2));
        }
    });
    if (ipv4Candidates.length > 64) throw new Error("The compact signal supports at most 64 IPv4 UDP host candidates.");
    if (fallbackCandidates.length > 255) throw new Error("The compact signal supports at most 255 fallback candidates.");
    if (!ipv4Candidates.length && !fallbackCandidates.length) {
        throw new Error("The WebRTC description has no usable ICE candidates.");
    }
    return { fingerprint, ufrag, password, ipv4Candidates, fallbackCandidates };
}

function bytesToBase64Url(bytes: Uint8Array): string {
    let binary = "";
    bytes.forEach((byte) => { binary += String.fromCharCode(byte); });
    return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function base64UrlToBytes(value: string): Uint8Array {
    if (!/^[A-Za-z0-9_-]+$/.test(value)) throw new Error("The compact WebRTC signal is not valid Base64URL.");
    const padded = value.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(value.length / 4) * 4, "=");
    let binary: string;
    try {
        binary = atob(padded);
    } catch {
        throw new Error("The compact WebRTC signal is not valid Base64URL.");
    }
    return Uint8Array.from(binary, (character) => character.charCodeAt(0));
}

function writeUint16(bytes: Uint8Array, offset: number, value: number): void {
    new DataView(bytes.buffer).setUint16(offset, value, false);
}

function readUint16(bytes: Uint8Array, offset: number): number {
    return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint16(offset, false);
}

function ipv4Bytes(value: string): Uint8Array {
    return Uint8Array.from(value.split(".").map(Number));
}

function ipv4Text(bytes: Uint8Array): string {
    return [...bytes].join(".");
}

function buildSdp(type: LiveSignalDescription["type"], fingerprint: Uint8Array, ufrag: string, password: string, candidates: string[]): string {
    const fingerprintText = [...fingerprint]
        .map((byte) => byte.toString(16).padStart(2, "0").toUpperCase())
        .join(":");
    const originId = crypto.getRandomValues(new Uint32Array(1))[0];
    return [
        "v=0",
        `o=- ${originId} 2 IN IP4 127.0.0.1`,
        "s=-",
        "t=0 0",
        "a=group:BUNDLE 0",
        "a=extmap-allow-mixed",
        "a=msid-semantic: WMS",
        "m=application 9 UDP/DTLS/SCTP webrtc-datachannel",
        "c=IN IP4 0.0.0.0",
        ...candidates.map((candidate) => `a=${candidate}`),
        `a=ice-ufrag:${ufrag}`,
        `a=ice-pwd:${password}`,
        "a=ice-options:trickle",
        `a=fingerprint:sha-256 ${fingerprintText}`,
        `a=setup:${type === "offer" ? "actpass" : "active"}`,
        "a=mid:0",
        "a=sctp-port:5000",
        "a=max-message-size:262144",
        "",
    ].join("\r\n");
}

export function encodeLiveSignalBytes(type: LiveSignalDescription["type"], sdp: string): Uint8Array {
    const { fingerprint, ufrag, password, ipv4Candidates, fallbackCandidates } = parseDescription(sdp);
    const hasIpv4Candidates = ipv4Candidates.length > 0;
    const candidateCount = hasIpv4Candidates ? ipv4Candidates.length : 1;
    const extensionLength = fallbackCandidates.reduce(
        (total, candidate) => {
            const candidateLength = toAscii(candidate, "fallback candidate").length;
            if (!candidateLength || candidateLength > 65535) {
                throw new Error("A fallback candidate exceeds the compact protocol's 16-bit length limit.");
            }
            return total + 2 + candidateLength;
        },
        fallbackCandidates.length ? 1 : 0,
    );
    const bytes = new Uint8Array(
        1 + fingerprint.length + 1 + ufrag.length + 1 + password.length
        + candidateCount * 6 + extensionLength,
    );
    bytes[0] = ((candidateCount - 1) << 1)
        | (type === "answer" ? 1 : 0)
        | (fallbackCandidates.length ? 0x80 : 0);
    bytes.set(fingerprint, 1);
    let offset = 1 + fingerprint.length;
    bytes[offset++] = ufrag.length;
    bytes.set(ufrag, offset);
    offset += ufrag.length;
    bytes[offset++] = password.length;
    bytes.set(password, offset);
    offset += password.length;
    if (hasIpv4Candidates) {
        ipv4Candidates.forEach((candidate) => {
            bytes.set(ipv4Bytes(candidate.address), offset);
            writeUint16(bytes, offset + 4, candidate.port);
            offset += 6;
        });
    } else {
        bytes.set(ipv4CandidateSentinel, offset);
        offset += ipv4CandidateSentinel.length;
    }
    if (fallbackCandidates.length) {
        bytes[offset++] = fallbackCandidates.length;
        fallbackCandidates.forEach((candidate) => {
            const candidateBytes = toAscii(candidate, "fallback candidate");
            writeUint16(bytes, offset, candidateBytes.length);
            offset += 2;
            bytes.set(candidateBytes, offset);
            offset += candidateBytes.length;
        });
    }
    return bytes;
}

export function encodeLiveSignalPayload(type: LiveSignalDescription["type"], sdp: string): string {
    return bytesToBase64Url(encodeLiveSignalBytes(type, sdp));
}

export function decodeLiveSignalTokenBytes(value: string): Uint8Array {
    return base64UrlToBytes(value);
}

export function decodeLiveSignalBytes(bytes: Uint8Array): LiveSignalDescription {
    if (bytes.length < 1 + 32 + 1 + 1 + 1 + 6) throw new Error("The compact WebRTC signal is incomplete.");
    const header = bytes[0];
    const type = header & 1 ? "answer" : "offer";
    const candidateCount = ((header >> 1) & 0x3f) + 1;
    const hasExtensions = Boolean(header & 0x80);
    const fingerprint = bytes.slice(1, 33);
    let offset = 33;
    const ufragLength = bytes[offset++];
    if (!ufragLength || offset + ufragLength >= bytes.length) throw new Error("The compact WebRTC signal has invalid ICE credentials.");
    const ufrag = fromAscii(bytes.slice(offset, offset + ufragLength), "ICE username fragment");
    offset += ufragLength;
    const passwordLength = bytes[offset++];
    if (!passwordLength || offset + passwordLength > bytes.length) throw new Error("The compact WebRTC signal has invalid ICE credentials.");
    const password = fromAscii(bytes.slice(offset, offset + passwordLength), "ICE password");
    offset += passwordLength;

    const candidates: string[] = [];
    let hasIpv4Sentinel = false;
    for (let index = 0; index < candidateCount; index += 1) {
        if (offset + 6 > bytes.length) throw new Error("The compact WebRTC signal has an incomplete candidate list.");
        const addressBytes = bytes.slice(offset, offset + 4);
        const port = readUint16(bytes, offset + 4);
        offset += 6;
        if (!port && addressBytes.every((byte) => byte === 0)) {
            if (candidateCount !== 1 || index !== 0) throw new Error("The compact WebRTC signal has an invalid candidate placeholder.");
            hasIpv4Sentinel = true;
            continue;
        }
        if (!port) throw new Error("The compact WebRTC signal contains an invalid candidate port.");
        const address = ipv4Text(addressBytes);
        candidates.push(`candidate:${index + 1} 1 udp ${2122260223 - index * 65536} ${address} ${port} typ host generation 0`);
    }

    if (hasExtensions) {
        if (offset >= bytes.length) throw new Error("The compact WebRTC signal is missing its fallback candidates.");
        const extensionCount = bytes[offset++];
        if (!extensionCount) throw new Error("The compact WebRTC signal has an empty fallback candidate list.");
        for (let index = 0; index < extensionCount; index += 1) {
            if (offset + 2 > bytes.length) throw new Error("The compact WebRTC signal has an incomplete fallback candidate.");
            const candidateLength = readUint16(bytes, offset);
            offset += 2;
            if (!candidateLength || offset + candidateLength > bytes.length) {
                throw new Error("The compact WebRTC signal has an invalid fallback candidate length.");
            }
            const candidate = fromAscii(bytes.slice(offset, offset + candidateLength), "fallback candidate");
            parseCandidateAddress(candidate);
            candidates.push(candidate);
            offset += candidateLength;
        }
    }
    if (offset !== bytes.length) throw new Error("The compact WebRTC signal contains unexpected trailing data.");
    if (hasIpv4Sentinel && !hasExtensions) throw new Error("The compact WebRTC signal has no usable ICE candidates.");
    return { type, sdp: buildSdp(type, fingerprint, ufrag, password, candidates) };
}

export function decodeLiveSignalPayload(value: string): LiveSignalDescription {
    return decodeLiveSignalBytes(decodeLiveSignalTokenBytes(value));
}
