export function createIntentionalChannelCloser() {
    const intentionallyClosedChannels = new WeakSet<RTCDataChannel>();

    function close(channel: RTCDataChannel): void {
        intentionallyClosedChannels.add(channel);
        if (channel.readyState !== "closed") channel.close();
    }

    function isIntentionallyClosed(channel: RTCDataChannel): boolean {
        return intentionallyClosedChannels.has(channel);
    }

    return {
        close,
        isIntentionallyClosed,
    };
}
