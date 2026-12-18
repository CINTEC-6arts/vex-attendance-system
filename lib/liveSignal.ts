import type { LiveAnswerPayload, LiveOfferPayload } from "../src/core";

export type LiveSignalPayload = LiveOfferPayload | LiveAnswerPayload;

export function encodeLiveSignalPayload(payload: LiveSignalPayload): string {
    return JSON.stringify([
        payload.t === "webrtc-offer" ? "o" : "a",
        payload.session,
        payload.sdp.type,
        payload.sdp.sdp || "",
    ]);
}

export function decodeLiveSignalPayload(value: string): LiveSignalPayload {
    let compact: unknown;
    try {
        compact = JSON.parse(value) as unknown;
    } catch {
        throw new Error("The compressed live-sync QR code is invalid.");
    }
    if (!Array.isArray(compact)) {
        throw new Error("The compressed live-sync QR code is invalid.");
    }
    let kind: unknown;
    let session: unknown;
    let sdpType: unknown;
    let sdp: unknown;
    if (compact.length === 4) {
        [kind, session, sdpType, sdp] = compact;
    } else if (compact.length === 6) {
        const [legacyKind, eventId, hashPrefix, legacySession, legacySdpType, legacySdp] = compact;
        if (typeof eventId !== "string" || typeof hashPrefix !== "string") {
            throw new Error("The compressed live-sync QR code is invalid.");
        }
        kind = legacyKind;
        session = legacySession;
        sdpType = legacySdpType;
        sdp = legacySdp;
    }
    if ((kind !== "o" && kind !== "a")
        || typeof session !== "string"
        || (kind === "o" && sdpType !== "offer")
        || (kind === "a" && sdpType !== "answer")
        || typeof sdp !== "string") {
        throw new Error("The compressed live-sync QR code is invalid.");
    }
    return kind === "o"
        ? { t: "webrtc-offer", v: 1, session, sdp: { type: "offer", sdp } }
        : { t: "webrtc-answer", v: 1, session, sdp: { type: "answer", sdp } };
}
