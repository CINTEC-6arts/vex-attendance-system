import { expect, test } from "bun:test";
import { decodeLiveSignalPayload, encodeLiveSignalPayload } from "../lib/liveSignal";

const fingerprint = "1F:30:4E:E5:FF:6D:2D:BC:4F:BB:2B:9E:33:62:9E:C9:54:FA:31:AA:8D:25:F2:3B:FA:97:C0:F3:FB:D3:A3:D9";

function description(candidates: string[]): string {
    return [
        "v=0",
        "o=- 123 2 IN IP4 127.0.0.1",
        "s=-",
        "t=0 0",
        "m=application 54682 UDP/DTLS/SCTP webrtc-datachannel",
        "c=IN IP4 192.168.1.2",
        ...candidates.map((candidate) => `a=${candidate}`),
        "a=ice-ufrag:HQTP",
        "a=ice-pwd:h7kLTMZ1YdfA6pZqPGW7tz0x",
        "a=fingerprint:sha-256 " + fingerprint,
        "",
    ].join("\r\n");
}

function decodeBase64Url(value: string): Uint8Array {
    const padded = value.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(value.length / 4) * 4, "=");
    return Uint8Array.from(atob(padded), (character) => character.charCodeAt(0));
}

test("single-candidate signals use the compact fixed header and reconstruct the SDP", () => {
    const token = encodeLiveSignalPayload(
        "offer",
        description(["candidate:1 1 udp 2122260223 192.168.1.2 54682 typ host generation 0"]),
    );

    expect(token).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(token).toHaveLength(92);
    expect(decodeBase64Url(token)[0]).toBe(0);
    expect(decodeLiveSignalPayload(token)).toEqual({
        type: "offer",
        sdp: expect.stringContaining("a=setup:actpass\r\n"),
    });
    expect(decodeLiveSignalPayload(token).sdp).toContain("192.168.1.2 54682 typ host");
    expect(decodeLiveSignalPayload(token).sdp).toContain(`a=fingerprint:sha-256 ${fingerprint}`);
    expect(decodeLiveSignalPayload(token).sdp).toContain("a=ice-ufrag:HQTP");
    expect(decodeLiveSignalPayload(token).sdp).toContain("a=ice-pwd:h7kLTMZ1YdfA6pZqPGW7tz0x");
});

test("answer role is encoded in bit zero", () => {
    const token = encodeLiveSignalPayload(
        "answer",
        description(["candidate:1 1 udp 2122260223 192.168.1.2 54682 typ host generation 0"]),
    );

    expect(decodeBase64Url(token)[0] & 1).toBe(1);
    expect(decodeLiveSignalPayload(token)).toMatchObject({ type: "answer" });
    expect(decodeLiveSignalPayload(token).sdp).toContain("a=setup:active");
});

test("candidate count is encoded in bits one through six", () => {
    const token = encodeLiveSignalPayload(
        "offer",
        description([
            "candidate:1 1 udp 2122260223 192.168.1.2 54682 typ host generation 0",
            "candidate:2 1 udp 2122194687 192.168.1.3 54683 typ host generation 0",
        ]),
    );
    const header = decodeBase64Url(token)[0];

    expect((header >> 1) & 0x3f).toBe(1);
    expect(decodeLiveSignalPayload(token).sdp.match(/a=candidate:/g)).toHaveLength(2);
});

test("fallback candidate lines are retained in the extension payload", () => {
    const token = encodeLiveSignalPayload(
        "offer",
        description([
            "candidate:1 1 udp 2122260223 192.168.1.2 54682 typ host generation 0",
            "candidate:2 1 udp 2122194687 host-123.local 54683 typ host generation 0",
            "candidate:3 1 tcp 1518280447 192.168.1.2 9 typ host tcptype active generation 0",
        ]),
    );
    const header = decodeBase64Url(token)[0];
    const decoded = decodeLiveSignalPayload(token);

    expect(header & 0x80).toBe(0x80);
    expect(decoded.sdp).toContain("a=candidate:2 1 udp 2122194687 host-123.local 54683 typ host generation 0");
    expect(decoded.sdp).toContain("a=candidate:3 1 tcp 1518280447 192.168.1.2 9 typ host tcptype active generation 0");
});

test("fallback-only Chromium candidates are supported", () => {
    const token = encodeLiveSignalPayload(
        "offer",
        description(["candidate:2 1 udp 2122194687 host-123.local 54683 typ host generation 0"]),
    );

    expect(decodeLiveSignalPayload(token).sdp).toContain(
        "a=candidate:2 1 udp 2122194687 host-123.local 54683 typ host generation 0",
    );
});

test("invalid descriptions and tokens are rejected", () => {
    expect(() => encodeLiveSignalPayload("offer", "v=0\r\n")).toThrow(
        "The WebRTC description is missing a SHA-256 DTLS fingerprint.",
    );
    expect(() => decodeLiveSignalPayload("not a token")).toThrow();
});
