export function bindWebRtcPeerState(
    peer: RTCPeerConnection,
    onStateChange: (peer: RTCPeerConnection) => void,
): void {
    peer.addEventListener("connectionstatechange", () => onStateChange(peer));
}

export function bindIncomingWebRtcDataChannel(
    peer: RTCPeerConnection,
    onChannel: (channel: RTCDataChannel) => void,
): void {
    peer.addEventListener("datachannel", (event) => onChannel(event.channel));
}

export function bindWebRtcDataChannelEvent(
    channel: RTCDataChannel,
    type: "open" | "close",
    handler: () => void,
): void;
export function bindWebRtcDataChannelEvent(
    channel: RTCDataChannel,
    type: "message",
    handler: (data: string) => void,
): void;
export function bindWebRtcDataChannelEvent(
    channel: RTCDataChannel,
    type: "open" | "close" | "message",
    handler: (...args: string[]) => void,
): void {
    if (type === "message") {
        channel.addEventListener("message", (event) => handler(String(event.data)));
        return;
    }
    channel.addEventListener(type, () => handler());
}
