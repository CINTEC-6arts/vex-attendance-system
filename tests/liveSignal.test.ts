import { expect, test } from "bun:test";
import { decodeLiveSignalPayload, encodeLiveSignalPayload } from "../lib/liveSignal";

test("live signaling contains no event or fingerprint data", () => {
    const encoded = encodeLiveSignalPayload({
        t: "webrtc-offer",
        v: 1,
        session: "session-1",
        sdp: { type: "offer", sdp: "offer-sdp" },
    });

    expect(JSON.parse(encoded)).toEqual(["o", "session-1", "offer", "offer-sdp"]);
    expect(decodeLiveSignalPayload(encoded)).toEqual({
        t: "webrtc-offer",
        v: 1,
        session: "session-1",
        sdp: { type: "offer", sdp: "offer-sdp" },
    });
});

test("legacy signaling tuples remain readable without event binding", () => {
    expect(decodeLiveSignalPayload(JSON.stringify([
        "a",
        "event-1",
        "fingerprint",
        "session-1",
        "answer",
        "answer-sdp",
    ]))).toEqual({
        t: "webrtc-answer",
        v: 1,
        session: "session-1",
        sdp: { type: "answer", sdp: "answer-sdp" },
    });
});

test("invalid live signaling tuples are rejected", () => {
    expect(() => decodeLiveSignalPayload(JSON.stringify(["o", "session-1", "answer", "sdp"])))
        .toThrow("The compressed live-sync QR code is invalid.");
});
