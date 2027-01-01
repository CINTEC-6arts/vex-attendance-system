export function updatePairingCodeSlots(input: HTMLInputElement): void {
    const slots = input.parentElement?.querySelectorAll<HTMLElement>(".server-sync-code-slot");
    if (!slots || slots.length !== 8) {
        throw new Error("The pairing code display must contain exactly eight slots.");
    }

    const code = input.value.replace(/[\s-]/g, "").toUpperCase().slice(0, slots.length);
    const active = document.activeElement === input && !input.readOnly && !input.disabled;
    const currentIndex = code.length < slots.length ? code.length : -1;
    slots.forEach((slot, index) => {
        slot.textContent = code[index] ?? "";
        slot.dataset.filled = String(index < code.length);
        slot.dataset.current = String(active && index === currentIndex);
    });
}

export function bindPairingCodeSlots(input: HTMLInputElement): void {
    const update = (): void => updatePairingCodeSlots(input);
    input.addEventListener("input", update);
    input.addEventListener("focus", update);
    input.addEventListener("blur", update);
    update();
}
