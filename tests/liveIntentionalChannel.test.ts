import { expect, test } from "bun:test";
import { createIntentionalChannelCloser } from "#src/sync/live/shared/intentionalChannel";

function createChannel(
    readyState: RTCDataChannelState,
    onClose: () => void,
): RTCDataChannel {
    return {
        readyState,
        close: onClose,
    } as unknown as RTCDataChannel;
}

test("intentional channel closer marks channels before closing them", () => {
    const closer = createIntentionalChannelCloser();
    let closeCalls = 0;
    const openChannel = createChannel("open", () => { closeCalls += 1; });
    const closedChannel = createChannel("closed", () => { closeCalls += 1; });

    expect(closer.isIntentionallyClosed(openChannel)).toBe(false);
    closer.close(openChannel);
    closer.close(closedChannel);

    expect(closer.isIntentionallyClosed(openChannel)).toBe(true);
    expect(closer.isIntentionallyClosed(closedChannel)).toBe(true);
    expect(closeCalls).toBe(1);
});
