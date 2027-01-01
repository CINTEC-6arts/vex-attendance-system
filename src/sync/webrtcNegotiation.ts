import { encodeLiveSignalPayload } from "#lib/liveSignal";

export async function createLocalWebRtcSignal(
    peer: RTCPeerConnection,
    type: "offer" | "answer",
): Promise<string> {
    const description = type === "offer"
        ? await peer.createOffer()
        : await peer.createAnswer();
    await peer.setLocalDescription(description);
    await waitForIceGathering(peer);
    const sdp = peer.localDescription?.sdp;
    if (!sdp) throw new Error(`Live sync could not create an ${type}.`);
    return encodeLiveSignalPayload(type, sdp);
}

async function waitForIceGathering(peer: RTCPeerConnection): Promise<void> {
    if (peer.iceGatheringState === "complete") return;
    await new Promise<void>((resolve) => {
        let timeout: number;
        const finish = (): void => {
            window.clearTimeout(timeout);
            peer.removeEventListener("icegatheringstatechange", checkComplete);
            resolve();
        };
        const checkComplete = (): void => {
            if (peer.iceGatheringState === "complete") finish();
        };
        timeout = window.setTimeout(finish, 2500);
        peer.addEventListener("icegatheringstatechange", checkComplete);
        checkComplete();
    });
}
