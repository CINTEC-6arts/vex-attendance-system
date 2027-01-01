import { expect, test } from "bun:test";
import { encodeLiveSignalBytes, encodeLiveSignalPayload } from "#lib/liveSignal";
import { LiveSyncRole } from "#src/sync/live/shared/sessionStore";
import { createLiveSignalHandler } from "#src/sync/live/shared/signalHandling";

const fingerprint = "1F:30:4E:E5:FF:6D:2D:BC:4F:BB:2B:9E:33:62:9E:C9:54:FA:31:AA:8D:25:F2:3B:FA:97:C0:F3:FB:D3:A3:D9";
const sdp = [
    "v=0",
    "o=- 123 2 IN IP4 127.0.0.1",
    "s=-",
    "t=0 0",
    "m=application 54682 UDP/DTLS/SCTP webrtc-datachannel",
    "c=IN IP4 192.168.1.2",
    "a=candidate:1 1 udp 2122260223 192.168.1.2 54682 typ host generation 0",
    "a=ice-ufrag:HQTP",
    "a=ice-pwd:h7kLTMZ1YdfA6pZqPGW7tz0x",
    `a=fingerprint:sha-256 ${fingerprint}`,
    "",
].join("\r\n");

test("signal handler routes QR and manual offers and answers by signal role", async () => {
    const joined: string[] = [];
    const accepted: string[] = [];
    const handler = createLiveSignalHandler({
        joinOffer: async (payload) => { joined.push(payload.sdp); },
        acceptAnswer: async (payload) => { accepted.push(payload.sdp); },
    });
    const offer = encodeLiveSignalPayload("offer", sdp);
    const answer = encodeLiveSignalPayload("answer", sdp);

    expect(await handler.handleQr(offer)).toBe(true);
    expect(await handler.handleQrBytes(encodeLiveSignalBytes("answer", sdp))).toBe(true);
    await handler.handleManual(` ${offer} `, LiveSyncRole.CLIENT);
    await handler.handleManual(answer, LiveSyncRole.HOST);

    expect(joined).toHaveLength(2);
    expect(accepted).toHaveLength(2);
});

test("invalid QR signals are ignored and manual role mismatches are reported", async () => {
    const handler = createLiveSignalHandler({
        joinOffer: async () => {},
        acceptAnswer: async () => {},
    });

    expect(await handler.handleQr("not a signal")).toBe(false);
    expect(await handler.handleQrBytes(new Uint8Array())).toBe(false);
    await expect(handler.handleManual(
        encodeLiveSignalPayload("answer", sdp),
        LiveSyncRole.CLIENT,
    )).rejects.toThrow("Paste the host's WebRTC offer.");
});
