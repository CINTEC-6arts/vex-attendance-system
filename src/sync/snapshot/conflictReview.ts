import type * as core from "#src/core";

type PendingSyncChoice = {
    record: core.RecordEntry;
    incoming: core.AttendanceStatus;
    sourceDevice: core.SyncDevice;
    source: "qr-sync" | "live-sync";
};

export type SyncConflictReviewDependencies = {
    statusTally: HTMLElement;
    statusTallyTemplate: HTMLTemplateElement;
    reviewTableTemplate: HTMLTemplateElement;
    reviewRowTemplate: HTMLTemplateElement;
    reviewList: HTMLElement;
    conflictHeading: HTMLElement;
    conflictIcon: HTMLElement;
    conflictLabelText: HTMLElement;
    applyReviewButton: HTMLButtonElement;
    reviewSummary: HTMLElement;
    reviewDialog: HTMLDialogElement;
    child<T extends Element>(parent: Element, selector: string): T;
    getAttendanceStatus(record: core.RecordEntry): core.AttendanceStatus;
    recordLiveAttendanceResolution(record: core.RecordEntry): void;
    setAttendanceStatus(
        record: core.RecordEntry,
        status: core.AttendanceStatus,
        source: "qr-sync" | "live-sync",
        sourceDevice: core.SyncDevice,
    ): void;
    attendanceKey(record: core.RecordEntry): string;
    isAttendanceStatus(value: unknown): value is core.AttendanceStatus;
    attendanceStatus: typeof core.AttendanceStatus;
};

export type SyncConflictReviewController = {
    clear(): void;
    add(
        record: core.RecordEntry,
        incoming: core.AttendanceStatus,
        sourceDevice: core.SyncDevice,
        source?: "qr-sync" | "live-sync",
    ): void;
    hasConflicts(): boolean;
    render(importedCounts: Map<core.AttendanceStatus, number>, importedCount: number, liveInitial: boolean): void;
    applySelected(): number;
};

export function createSyncConflictReview(
    dependencies: SyncConflictReviewDependencies,
): SyncConflictReviewController {
    const pendingChoices = new Map<string, PendingSyncChoice>();

    function clear(): void {
        pendingChoices.clear();
    }

    function add(
        record: core.RecordEntry,
        incoming: core.AttendanceStatus,
        sourceDevice: core.SyncDevice,
        source: "qr-sync" | "live-sync" = "qr-sync",
    ): void {
        pendingChoices.set(dependencies.attendanceKey(record), {
            record,
            incoming,
            sourceDevice,
            source,
        });
    }

    function render(importedCounts: Map<core.AttendanceStatus, number>, importedCount: number, liveInitial: boolean): void {
        const statuses: Array<[core.AttendanceStatus, string, string]> = [
            [dependencies.attendanceStatus.PRESENT, "Present", "check"],
            [dependencies.attendanceStatus.ABSENT, "Absent", "close"],
            [dependencies.attendanceStatus.FLAGGED, "Flagged", "flag"],
        ];
        dependencies.statusTally.replaceChildren(...statuses.map(([status, label, icon]) => {
            const item = dependencies.statusTallyTemplate.content.firstElementChild!
                .cloneNode(true) as HTMLElement;
            item.classList.add(status);
            const tallyIcon = dependencies.child<HTMLElement>(item, ".sync-tally-icon");
            tallyIcon.textContent = icon;
            tallyIcon.title = label;
            dependencies.child<HTMLElement>(item, ".sync-tally-count").textContent =
                String(importedCounts.get(status) || 0);
            dependencies.child<HTMLElement>(item, ".sync-tally-label").textContent = label;
            return item;
        }));

        const statusIcons: Record<core.AttendanceStatus, string> = {
            [dependencies.attendanceStatus.UNPROCESSED]: "question_mark",
            [dependencies.attendanceStatus.PRESENT]: "check",
            [dependencies.attendanceStatus.ABSENT]: "close",
            [dependencies.attendanceStatus.FLAGGED]: "flag",
        };
        const table = dependencies.reviewTableTemplate.content.firstElementChild!
            .cloneNode(true) as HTMLTableElement;
        const body = dependencies.child<HTMLTableSectionElement>(table, "tbody");
        for (const [key, choice] of pendingChoices) {
            const row = dependencies.reviewRowTemplate.content.firstElementChild!
                .cloneNode(true) as HTMLTableRowElement;
            const local = dependencies.getAttendanceStatus(choice.record);
            dependencies.child<HTMLElement>(row, ".sync-review-team-number").textContent =
                choice.record.teamCode;
            dependencies.child<HTMLElement>(row, ".sync-review-division").textContent =
                `${choice.record.division} · ${choice.record.organisation}`;
            dependencies.child<HTMLElement>(row, ".sync-review-person").textContent =
                choice.record.name;
            const choiceButtons = row.querySelectorAll<HTMLButtonElement>(".sync-choice-button");
            const options: Array<[string, core.AttendanceStatus, string]> = [
                ["local", local, "This device"],
                ["incoming", choice.incoming, "Other device"],
            ];
            options.forEach(([source, status, label], index) => {
                const button = choiceButtons[index];
                button.dataset.syncChoice = key;
                button.dataset.syncSource = source;
                button.dataset.syncStatus = status;
                button.setAttribute("aria-pressed", source === "local" ? "true" : "false");
                button.setAttribute("aria-label", `${label}: ${status}`);
                const icon = document.createElement("span");
                icon.className = `material-symbols-outlined sync-status-icon ${status}`;
                icon.setAttribute("aria-hidden", "true");
                icon.title = status;
                icon.textContent = statusIcons[status];
                const statusLabel = document.createElement("span");
                statusLabel.className = "sync-status-label";
                statusLabel.textContent = status;
                button.replaceChildren(icon, statusLabel);
            });
            body.append(row);
        }
        dependencies.reviewList.replaceChildren(table);
        dependencies.conflictHeading.hidden = false;
        const hasConflicts = pendingChoices.size > 0;
        dependencies.conflictIcon.textContent = hasConflicts ? "warning" : "check_circle";
        dependencies.conflictLabelText.textContent = hasConflicts
            ? "Conflicts to resolve"
            : "No conflicts to resolve";
        dependencies.conflictHeading.classList.toggle("has-conflicts", hasConflicts);
        dependencies.reviewList.hidden = !hasConflicts;
        dependencies.applyReviewButton.hidden = !hasConflicts;
        dependencies.reviewSummary.textContent = hasConflicts
            ? `${importedCount} imported successfully. ${pendingChoices.size} conflicting status${pendingChoices.size === 1 ? "" : "es"} need review.`
            : `${importedCount} status${importedCount === 1 ? "" : "es"} imported successfully.`;
        if (!liveInitial || hasConflicts) {
            if (!dependencies.reviewDialog.open) dependencies.reviewDialog.showModal();
        }
    }

    function applySelected(): number {
        let appliedCount = 0;
        dependencies.reviewList
            .querySelectorAll<HTMLButtonElement>(".sync-choice-button[aria-pressed='true']")
            .forEach((button) => {
                const choice = pendingChoices.get(button.dataset.syncChoice || "");
                const status = button.dataset.syncStatus;
                if (!choice || !status || !dependencies.isAttendanceStatus(status)) return;
                dependencies.setAttendanceStatus(choice.record, status, choice.source, choice.sourceDevice);
                if (choice.source === "live-sync") {
                    dependencies.recordLiveAttendanceResolution(choice.record);
                }
                appliedCount += 1;
            });
        return appliedCount;
    }

    return {
        clear,
        add,
        hasConflicts: () => pendingChoices.size > 0,
        render,
        applySelected,
    };
}
