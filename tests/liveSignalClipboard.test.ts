import { expect, test } from "bun:test";
import { createLiveSignalClipboard } from "#src/sync/ui/liveSignalClipboard";

function createTextArea() {
    let focused = 0;
    let selected = 0;
    const textArea = {
        value: "signal",
        focus: () => { focused += 1; },
        select: () => { selected += 1; },
    } as unknown as HTMLTextAreaElement;
    return {
        textArea,
        getFocused: () => focused,
        getSelected: () => selected,
    };
}

test("copying a signal falls back to selecting the text when clipboard access is unavailable", async () => {
    const errors: string[] = [];
    let writes = 0;
    const clipboard = createLiveSignalClipboard({
        canWriteClipboard: () => false,
        writeClipboard: async () => { writes += 1; },
        setMessage: () => {},
        showError: (message) => { errors.push(message); },
    });
    const { textArea, getFocused, getSelected } = createTextArea();

    await clipboard.copy(textArea, "offer");

    expect(getFocused()).toBe(1);
    expect(getSelected()).toBe(1);
    expect(writes).toBe(0);
    expect(errors[0]).toContain("Clipboard access is unavailable.");
});

test("copying a signal reports success and selects text if clipboard writing fails", async () => {
    const messages: string[] = [];
    const errors: string[] = [];
    const clipboard = createLiveSignalClipboard({
        canWriteClipboard: () => true,
        writeClipboard: async (value) => {
            if (value === "fail") throw new Error("permission denied");
        },
        setMessage: (message) => { messages.push(message); },
        showError: (message) => { errors.push(message); },
    });
    const successful = createTextArea();
    await clipboard.copy(successful.textArea, "offer");
    expect(messages).toEqual(["offer copied. Paste it on the other device."]);
    expect(successful.getFocused()).toBe(0);

    const failed = createTextArea();
    Object.defineProperty(failed.textArea, "value", { value: "fail" });
    await clipboard.copy(failed.textArea, "answer");
    expect(failed.getFocused()).toBe(1);
    expect(failed.getSelected()).toBe(1);
    expect(errors[0]).toContain("permission denied");
});
