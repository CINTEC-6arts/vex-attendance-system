export type LiveSignalClipboardDependencies = {
    canWriteClipboard(): boolean;
    writeClipboard(value: string): Promise<void>;
    setMessage(message: string): void;
    showError(message: string): void;
};

export function createLiveSignalClipboard(dependencies: LiveSignalClipboardDependencies) {
    async function copy(textArea: HTMLTextAreaElement, signalName: string): Promise<void> {
        if (!dependencies.canWriteClipboard()) {
            textArea.focus();
            textArea.select();
            dependencies.showError(
                `Clipboard access is unavailable. The ${signalName} is selected; copy it manually.`,
            );
            return;
        }
        try {
            await dependencies.writeClipboard(textArea.value);
            dependencies.setMessage(`${signalName} copied. Paste it on the other device.`);
        } catch (copyError) {
            textArea.focus();
            textArea.select();
            dependencies.showError(
                `Could not copy the ${signalName}. The text is selected so you can copy it manually. ${copyError instanceof Error ? copyError.message : String(copyError)
                }`,
            );
        }
    }

    return { copy };
}
