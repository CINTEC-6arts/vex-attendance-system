import type { LiveAnswerPayload, LiveOfferPayload } from "../src/core";

export type LiveSignalPayload = LiveOfferPayload | LiveAnswerPayload;

export function encodeLiveSignalPayload(payload: LiveSignalPayload): string {
    return JSON.stringify(payload, null, 2);
}

export function decodeLiveSignalPayload(value: string): LiveSignalPayload {
    let compact: unknown;
    try {
        compact = JSON.parse(value) as unknown;
    } catch {
        throw new Error("The live-sync signal is invalid.");
    }
    if (!Array.isArray(compact)) {
        if (!compact || typeof compact !== "object") throw new Error("The live-sync signal is invalid.");
        const signal = compact as {
            t?: unknown;
            v?: unknown;
            session?: unknown;
            sdp?: unknown;
        };
        if (!signal.sdp || typeof signal.sdp !== "object") throw new Error("The live-sync signal is invalid.");
        const sdp = signal.sdp as { type?: unknown; sdp?: unknown };
        if (typeof signal.session !== "string" || typeof sdp.sdp !== "string") {
            throw new Error("The live-sync signal is invalid.");
        }
        if (signal.t === "webrtc-offer" && signal.v === 1 && sdp.type === "offer") {
            return { t: "webrtc-offer", v: 1, session: signal.session, sdp: { type: "offer", sdp: sdp.sdp } };
        }
        if (signal.t === "webrtc-answer" && signal.v === 1 && sdp.type === "answer") {
            return { t: "webrtc-answer", v: 1, session: signal.session, sdp: { type: "answer", sdp: sdp.sdp } };
        }
        throw new Error("The live-sync signal is invalid.");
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
            throw new Error("The live-sync signal is invalid.");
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
        throw new Error("The live-sync signal is invalid.");
    }
    return kind === "o"
        ? { t: "webrtc-offer", v: 1, session, sdp: { type: "offer", sdp } }
        : { t: "webrtc-answer", v: 1, session, sdp: { type: "answer", sdp } };
}
