
import { createChangelogEntry, type ChangelogChange, type ChangelogEntry } from "#lib/changelog";
import { mergeNoteEntries, type NoteEntry } from "#lib/notes";
import { removedStudentKey } from "#lib/removedStudents";
import type {
    AccessLevel,
    ParsedSyncPayload,
    SyncDevice,
    SyncNotes,
    SyncPayload,
} from "#lib/syncTypes";

export type {
    AccessLevel,
    ParsedSyncPayload,
    SyncDevice,
    SyncNotes,
    SyncPayload,
} from "#lib/syncTypes";

declare global {
    interface BarcodeDetectorOptions {
        formats?: string[];
    }
    interface DetectedBarcode {
        rawValue?: string;
    }
    class BarcodeDetector {
        constructor(options?: BarcodeDetectorOptions);
        detect(source: CanvasImageSource | HTMLVideoElement): Promise<DetectedBarcode[]>;
    }
    interface Window {
        BarcodeDetector?: typeof BarcodeDetector;
    }
}

export enum AttendanceStatus {
    UNPROCESSED = "unprocessed",
    PRESENT = "present",
    ABSENT = "absent",
    FLAGGED = "flagged"
}
export enum InspectionStatus {
    INSPECTED = "inspected",
    PARTIALLY_INSPECTED = "partially-inspected",
    NOT_INSPECTED = "not-inspected"
}
export enum Division {
    ES = "ES",
    MS = "MS"
}
export type RecordEntry = {
    teamCode: string;
    division: Division;
    organisation: string;
    name: string;
    school: string;
    image: string;
    submittedStudentProof: string;
    submittedConsentForm: string;
    withinDivisionAgeRange: string;
    duplicatedIn: string;
};
export type InspectionTeam = {
    teamCode: string;
    division: Division;
    organisation: string;
};
export type { NoteEntry } from "#lib/notes";
export type EventDefinition = {
    id: string;
    label: string;
};
export let events: EventDefinition[] = [];

export const query = <T extends Element>(selector: string): T => {
    const element = document.querySelector<T>(selector);
    if (!element) throw new Error(`Missing required element: ${selector}`);
    return element;
};
export const currentDateTime = query<HTMLTimeElement>("#current-date-time");
export const child = <T extends Element>(parent: Element, selector: string): T => {
    const element = parent.querySelector<T>(selector);
    if (!element) throw new Error(`Missing required child element: ${selector}`);
    return element;
};

function getDevicePlatform(): string {
    const platform = navigator.platform || "";
    const userAgent = navigator.userAgent || "";
    if (/win/i.test(platform)) return "Windows";
    if (/mac|iphone|ipad|ipod/i.test(platform) || /macintosh|iphone|ipad|ipod/i.test(userAgent)) {
        return "Apple";
    }
    if (/android/i.test(userAgent)) return "Android";
    if (/linux/i.test(platform) || /linux/i.test(userAgent)) return "Linux";
    return "Device";
}

function createDefaultDeviceName(deviceId: string): string {
    return `${getDevicePlatform()}-${deviceId.slice(-6)}`;
}

const deviceId = localStorage.getItem("attendance-device-id") || crypto.randomUUID();
const deviceName = localStorage.getItem("attendance-device-name")?.trim().slice(0, 40)
    || createDefaultDeviceName(deviceId);

export const state = {
    records: [] as RecordEntry[],
    teams: [] as InspectionTeam[],
    accessLevel: null as AccessLevel | null,
    liveSyncProofKey: null as CryptoKey | null,
    liveSyncProofRequired: false,
    liveSyncDeferredKey: null as CryptoKey | null,
    eventId: "",
    query: "",
    teamCode: "",
    statusFilters: [] as AttendanceStatus[],
    statusFilterMode: "team" as "student" | "team",
    divisionFilters: [] as Division[],
    inspectionFilters: [] as InspectionStatus[],
    attendance: JSON.parse(localStorage.getItem("attendance-status") || "{}") as Record<string, AttendanceStatus>,
    inspection: JSON.parse(localStorage.getItem("inspection-status") || "{}") as Record<string, InspectionStatus>,
    changelog: JSON.parse(localStorage.getItem("attendance-changelog") || "[]") as ChangelogEntry[],
    teamNotes: JSON.parse(localStorage.getItem("team-notes") || "{}") as Record<string, NoteEntry>,
    studentNotes: JSON.parse(localStorage.getItem("student-notes") || "{}") as Record<string, NoteEntry>,
    removedStudents: JSON.parse(localStorage.getItem("removed-students") || "{}") as Record<string, boolean>,
    deviceId,
    deviceName,
};
localStorage.setItem("attendance-device-id", state.deviceId);
export function setDeviceName(value: string): boolean {
    const name = value.trim().slice(0, 40) || createDefaultDeviceName(state.deviceId);
    if (name === state.deviceName) {
        deviceNameInput.value = name;
        return false;
    }
    state.deviceName = name;
    deviceNameInput.value = name;
    localStorage.setItem("attendance-device-name", name);
    return true;
}
export const searchInput = query<HTMLInputElement>("#search");
export const clearButton = query<HTMLButtonElement>("#clear");
export const eventFilter = query<HTMLSelectElement>("#event-filter");
export const teamFilter = query<HTMLSelectElement>("#team-filter");
export const divisionFilter = query<HTMLElement>("#division-filter");
export const statusFilter = query<HTMLElement>("#status-filter");
export const inspectionFilter = query<HTMLElement>("#inspection-filter");
export const statusModeToggle = query<HTMLButtonElement>("#status-mode-toggle");
export const statusFilterLabel = query<HTMLElement>("#status-filter-label");
export const clearFiltersButton = query<HTMLButtonElement>("#clear-filters");
export const controlToolbar = query<HTMLElement>(".control-toolbar");
export const results = query<HTMLElement>("#results");
export const intro = query<HTMLElement>(".intro");
export const pageEyebrow = query<HTMLElement>(".eyebrow");
export const pageTitle = query<HTMLElement>("h1");
export const resultCount = query<HTMLElement>("#result-count");
export const statusElement = query<HTMLElement>("#status");
export const deviceNameInput = query<HTMLInputElement>("#device-name-input");
deviceNameInput.value = state.deviceName;
export const loadingProgress = query<HTMLProgressElement>("#loading-progress");
export const error = query<HTMLElement>("#error");
export const errorDialog = query<HTMLDialogElement>("#error-dialog");
export const errorDialogMessage = query<HTMLElement>("#error-dialog-message");
export const errorDialogActions = query<HTMLElement>("#error-dialog-actions");
export const noteDialog = query<HTMLDialogElement>("#note-dialog");
export const noteForm = query<HTMLFormElement>("#note-form");
export const noteDialogTitle = query<HTMLElement>("#note-dialog-title");
export const noteInput = query<HTMLTextAreaElement>("#note-input");
export const cancelNoteButton = query<HTMLButtonElement>("#cancel-note");
export const closeNoteButton = query<HTMLButtonElement>("#close-note");
export const retryErrorButton = query<HTMLButtonElement>("#retry-error");
export const cancelErrorButton = query<HTMLButtonElement>("#cancel-error");
export const closeErrorButton = query<HTMLButtonElement>("#close-error");
export const passwordDialog = query<HTMLDialogElement>("#password-dialog");
export const passwordForm = query<HTMLFormElement>("#password-form");
export const passwordDialogMessage = query<HTMLElement>("#password-dialog-message");
export const passwordInput = query<HTMLInputElement>("#event-password");
export const passwordProgress = query<HTMLProgressElement>("#password-progress");
export const submitPasswordButton = query<HTMLButtonElement>("#submit-password");
export const cancelPasswordButton = query<HTMLButtonElement>("#cancel-password");
export const cancelPasswordCloseButton = query<HTMLButtonElement>("#cancel-password-close");
export const confirmDialog = query<HTMLDialogElement>("#confirm-dialog");
export const confirmDialogTitle = query<HTMLElement>("#confirm-dialog-title");
export const confirmDialogMessage = query<HTMLElement>("#confirm-dialog-message");
export const acceptConfirmButton = query<HTMLButtonElement>("#accept-confirm");
export const cancelConfirmButton = query<HTMLButtonElement>("#cancel-confirm");
export const closeConfirmButton = query<HTMLButtonElement>("#close-confirm");
export const resetButton = query<HTMLButtonElement>("#reset-attendance");
export const exportAttendanceButton = query<HTMLButtonElement>("#export-attendance");
export const retryConfidentialAccessButton = query<HTMLButtonElement>("#retry-confidential-access");
export const syncAttendanceButton = query<HTMLButtonElement>("#sync-attendance");
export const syncDialog = query<HTMLDialogElement>("#sync-dialog");
export const syncMethodDialog = query<HTMLDialogElement>("#sync-method-dialog");
export const liveSyncDialog = query<HTMLDialogElement>("#live-sync-dialog");
export const serverSyncDialog = query<HTMLDialogElement>("#server-sync-dialog");
export const closeSyncMethodButton = query<HTMLButtonElement>("#close-sync-method");
export const chooseSnapshotSyncButton = query<HTMLButtonElement>("#choose-snapshot-sync");
export const chooseLiveSyncButton = query<HTMLButtonElement>("#choose-live-sync");
export const chooseServerSyncButton = query<HTMLButtonElement>("#choose-server-sync");
export const closeLiveSyncButton = query<HTMLButtonElement>("#close-live-sync");
export const closeServerSyncButton = query<HTMLButtonElement>("#close-server-sync");
export const backSnapshotSyncButton = query<HTMLButtonElement>("#back-snapshot-sync");
export const backLiveSyncButton = query<HTMLButtonElement>("#back-live-sync");
export const backServerSyncButton = query<HTMLButtonElement>("#back-server-sync");
export const serverSyncStatus = query<HTMLElement>("#server-sync-status");
export const serverSyncHostButton = query<HTMLButtonElement>("#server-sync-host");
export const serverSyncGuestForm = query<HTMLFormElement>("#server-sync-guest-form");
export const serverSyncCodeInput = query<HTMLInputElement>("#server-sync-code");
export const serverSyncPairingCode = query<HTMLInputElement>("#server-sync-pairing-code");
export const serverSyncCodeWrap = query<HTMLElement>("#server-sync-code-wrap");
export const serverSyncGuestControls = query<HTMLFieldSetElement>("#server-sync-guest-controls");
export const serverSyncGuestHint = query<HTMLElement>("#server-sync-guest-hint");
export const serverSyncDisconnectButton = query<HTMLButtonElement>("#server-sync-disconnect");
export const copyServerSyncCodeButton = query<HTMLButtonElement>("#copy-server-sync-code");
export const syncCanvas = query<HTMLCanvasElement>("#sync-qr");
export const syncVideo = query<HTMLVideoElement>("#sync-video");
export const liveSyncCanvas = query<HTMLCanvasElement>("#live-sync-qr");
export const liveSyncVideo = query<HTMLVideoElement>("#live-sync-video");
export const syncScanCanvas = document.createElement("canvas");
export const syncScanContext = syncScanCanvas.getContext("2d", { willReadFrequently: true });
export const liveSyncScanCanvas = document.createElement("canvas");
export const liveSyncScanContext = liveSyncScanCanvas.getContext("2d", { willReadFrequently: true });
export const syncMessage = query<HTMLElement>("#sync-message");
export const liveSyncMessage = query<HTMLElement>("#live-sync-message");
export const liveDeferredSyncStatus = query<HTMLElement>("#live-deferred-sync-status");
export const hostWebRTCButton = query<HTMLButtonElement>("#host-webrtc");
export const joinWebRTCButton = query<HTMLButtonElement>("#join-webrtc");
export const disconnectWebRTCButton = query<HTMLButtonElement>("#disconnect-webrtc");
export const livePairingMethod = query<HTMLFieldSetElement>("#live-pairing-method");
export const livePairingMethodInputs = document.querySelectorAll<HTMLInputElement>('input[name="live-pairing-method"]');
export const liveManualPanel = query<HTMLElement>("#live-manual-panel");
export const liveHostOfferWrap = query<HTMLElement>("#live-host-offer-wrap");
export const liveHostOfferText = query<HTMLTextAreaElement>("#live-host-offer-text");
export const copyLiveHostOfferButton = query<HTMLButtonElement>("#copy-live-host-offer");
export const generateLiveManualOfferButton = query<HTMLButtonElement>("#generate-live-manual-offer");
export const liveHostAnswerForm = query<HTMLFormElement>("#live-host-answer-form");
export const liveHostAnswerText = query<HTMLTextAreaElement>("#live-host-answer-text");
export const liveClientOfferForm = query<HTMLFormElement>("#live-client-offer-form");
export const liveClientOfferText = query<HTMLTextAreaElement>("#live-client-offer-text");
export const liveClientAnswerWrap = query<HTMLElement>("#live-client-answer-wrap");
export const liveClientAnswerText = query<HTMLTextAreaElement>("#live-client-answer-text");
export const copyLiveClientAnswerButton = query<HTMLButtonElement>("#copy-live-client-answer");
export const regenerateLiveQrButton = query<HTMLButtonElement>("#regenerate-live-qr");
export const liveQrPanel = query<HTMLElement>("#live-qr-panel");
export const liveScannerPanel = query<HTMLElement>("#live-scanner-panel");
export const liveSyncStatus = query<HTMLElement>("#live-sync-status");
export const liveSyncSuccessDialog = query<HTMLDialogElement>("#live-sync-success-dialog");
export const liveSyncSuccessMessage = query<HTMLElement>("#live-sync-success-message");
export const liveSyncSuccessIcon = query<HTMLElement>("#live-sync-success-icon");
export const closeLiveSyncSuccessButton = query<HTMLButtonElement>("#close-live-sync-success");
export const liveConflictPendingDialog = query<HTMLDialogElement>("#live-conflict-pending-dialog");
export const liveConflictPendingMessage = query<HTMLElement>("#live-conflict-pending-message");
export const liveSyncIndicator = query<HTMLButtonElement>("#live-sync-indicator");
export const syncToast = query<HTMLElement>("#sync-toast");
export const syncToastMessage = query<HTMLElement>("#sync-toast-message");
export const cameraSelectWrap = query<HTMLElement>("#camera-select-wrap");
export const cameraSelect = query<HTMLSelectElement>("#camera-select");
export const liveCameraSelectWrap = query<HTMLElement>("#live-camera-select-wrap");
export const liveCameraSelect = query<HTMLSelectElement>("#live-camera-select");
export const liveSyncDeviceCount = query<HTMLElement>("#live-sync-device-count");
export const liveHostPeerPanel = query<HTMLElement>("#live-host-peer-panel");
export const liveHostPeerList = query<HTMLUListElement>("#live-host-peer-list");
export const liveHostPeerDialog = query<HTMLDialogElement>("#live-host-peer-dialog");
export const closeLiveHostPeersButton = query<HTMLButtonElement>("#close-live-host-peers");
export const closeSyncButton = query<HTMLButtonElement>("#close-sync");
export const syncReviewDialog = query<HTMLDialogElement>("#sync-review-dialog");
export const syncReviewSummary = query<HTMLElement>("#sync-review-summary");
export const syncStatusTally = query<HTMLElement>("#sync-status-tally");
export const syncConflictHeading = query<HTMLElement>("#sync-conflict-heading");
export const syncConflictIcon = query<HTMLElement>("#sync-conflict-icon");
export const syncConflictLabelText = query<HTMLElement>("#sync-conflict-label-text");
export const syncReviewList = query<HTMLElement>("#sync-review-list");
export const closeSyncReviewButton = query<HTMLButtonElement>("#close-sync-review");
export const applySyncReviewButton = query<HTMLButtonElement>("#apply-sync-review");
export const toggleFiltersButton = query<HTMLButtonElement>("#toggle-filters");
export const toggleFiltersIcon = query<HTMLElement>("#toggle-filters-icon");
export const toggleTeamsButton = query<HTMLButtonElement>("#toggle-teams");
export const toggleTeamsIcon = query<HTMLElement>("#toggle-teams-icon");
export const teamTemplate = query<HTMLTemplateElement>("#team-template");
export const organisationTemplate = query<HTMLTemplateElement>("#organisation-template");
export const personTemplate = query<HTMLTemplateElement>("#person-template");
export const statusButtonTemplate = query<HTMLTemplateElement>("#status-button-template");
export const emptyTemplate = query<HTMLTemplateElement>("#empty-template");
export const teamOptionTemplate = query<HTMLTemplateElement>("#team-option-template");
export const syncStatusTallyTemplate = query<HTMLTemplateElement>("#sync-status-tally-template");
export const syncReviewTableTemplate = query<HTMLTemplateElement>("#sync-review-table-template");
export const syncReviewRowTemplate = query<HTMLTemplateElement>("#sync-review-row-template");
export const expandedTeams = new Set<string>();
export const teamAnimationDuration = 260;
export const attendanceStatuses: AttendanceStatus[] = [AttendanceStatus.UNPROCESSED, AttendanceStatus.PRESENT, AttendanceStatus.ABSENT, AttendanceStatus.FLAGGED];
export const isAttendanceStatus = (value: string): value is AttendanceStatus => attendanceStatuses.includes(value as AttendanceStatus);
export const eventListPath = "events.txt";
export const maxFetchAttempts = 3;
export const preloadedImages = new Map<string, string>();

export const statusCodes: Record<AttendanceStatus, number> = {
    [AttendanceStatus.UNPROCESSED]: 0,
    [AttendanceStatus.PRESENT]: 1,
    [AttendanceStatus.ABSENT]: 2,
    [AttendanceStatus.FLAGGED]: 3,
};
export const codeStatuses: AttendanceStatus[] = [
    AttendanceStatus.UNPROCESSED,
    AttendanceStatus.PRESENT,
    AttendanceStatus.ABSENT,
    AttendanceStatus.FLAGGED,
];
export const syncRuntime = {
    liveApplyingSnapshot: false,
};
export const setEvents = (value: EventDefinition[]): void => {
    events = value;
};
export let renderPreservingScrollCallback: () => void = () => { };
export let broadcastLiveSnapshotCallback: () => Promise<void> = async () => { };
export let reconcileDeferredLiveSyncCallback: (eventId: string) => Promise<void> = async () => { };
export const setRenderPreservingScrollCallback = (callback: () => void): void => {
    renderPreservingScrollCallback = callback;
};
export const setBroadcastLiveSnapshotCallback = (callback: () => Promise<void>): void => {
    broadcastLiveSnapshotCallback = callback;
};
export const setReconcileDeferredLiveSyncCallback = (
    callback: (eventId: string) => Promise<void>,
): void => {
    reconcileDeferredLiveSyncCallback = callback;
};
export function showErrorPopup(message: string): void {
    errorDialogMessage.textContent = message;
    errorDialogActions.hidden = true;
    if (!errorDialog.open) errorDialog.showModal();
}
export function showPasswordErrorPopup(message: string): void {
    errorDialogMessage.textContent = message;
    errorDialogActions.hidden = false;
    if (!errorDialog.open) errorDialog.showModal();
}
export function confirmPopup(
    message: string,
    options: { title: string; confirmLabel: string; destructive?: boolean },
): Promise<boolean> {
    confirmDialogTitle.textContent = options.title;
    confirmDialogMessage.textContent = message;
    acceptConfirmButton.textContent = options.confirmLabel;
    acceptConfirmButton.classList.toggle("danger", options.destructive === true);
    acceptConfirmButton.classList.toggle("primary", options.destructive !== true);

    return new Promise((resolve) => {
        let settled = false;
        const finish = (accepted: boolean): void => {
            if (settled) return;
            settled = true;
            confirmDialog.close();
            acceptConfirmButton.removeEventListener("click", onAccept);
            cancelConfirmButton.removeEventListener("click", onCancel);
            closeConfirmButton.removeEventListener("click", onCancel);
            confirmDialog.removeEventListener("cancel", onDialogCancel);
            resolve(accepted);
        };
        const onAccept = (): void => finish(true);
        const onCancel = (): void => finish(false);
        const onDialogCancel = (event: Event): void => {
            event.preventDefault();
            finish(false);
        };

        acceptConfirmButton.addEventListener("click", onAccept);
        cancelConfirmButton.addEventListener("click", onCancel);
        closeConfirmButton.addEventListener("click", onCancel);
        confirmDialog.addEventListener("cancel", onDialogCancel);
        confirmDialog.showModal();
    });
}
export async function getDatasetHash(): Promise<string> {
    const canonical = JSON.stringify(state.records);
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(canonical));
    return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}
export async function getInspectionDatasetHash(): Promise<string> {
    const teams = new Map<string, InspectionTeam>();
    const source = state.accessLevel === "permissive"
        ? state.teams
        : state.records.map((record) => ({
            teamCode: record.teamCode,
            division: record.division,
            organisation: record.organisation,
        }));
    source.forEach((team) => {
        teams.set(`${team.teamCode}|${team.division}|${team.organisation}`, team);
    });
    const compare = (left: string, right: string): number => left < right ? -1 : left > right ? 1 : 0;
    const canonical = JSON.stringify([...teams.values()].sort((a, b) =>
        compare(a.teamCode, b.teamCode)
        || compare(a.division, b.division)
        || compare(a.organisation, b.organisation)
    ));
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(canonical));
    return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}
export function getEventInspectionTeams(): InspectionTeam[] {
    const source = state.accessLevel === "permissive"
        ? state.teams
        : state.records.map((record) => ({
            teamCode: record.teamCode,
            division: record.division,
            organisation: record.organisation,
        }));
    const teams = new Map<string, InspectionTeam>();
    source.forEach((team) => {
        teams.set(`${team.teamCode}|${team.division}`, team);
    });
    const compare = (left: string, right: string): number => left < right ? -1 : left > right ? 1 : 0;
    return [...teams.values()].sort((a, b) =>
        compare(a.teamCode, b.teamCode)
        || compare(a.division, b.division)
    );
}
export function attendanceKey(record: RecordEntry): string {
    return `${state.eventId}:${record.teamCode}:${record.division}:${record.name}`;
}
export function getAttendanceStatus(record: RecordEntry): AttendanceStatus {
    return state.attendance[attendanceKey(record)] || AttendanceStatus.UNPROCESSED;
}
export function isStudentRemoved(record: RecordEntry): boolean {
    return Boolean(state.removedStudents[removedStudentKey(state.eventId, record)]);
}
function updateStudentRemoved(
    record: RecordEntry,
    removed: boolean,
    source: ChangelogChange["source"],
    sourceDevice?: SyncDevice | null,
): boolean {
    const key = removedStudentKey(state.eventId, record);
    if (isStudentRemoved(record) === removed) return false;
    if (removed) state.removedStudents[key] = true;
    else delete state.removedStudents[key];
    appendChangelog({
        changeType: "student-removal",
        teamCode: record.teamCode,
        division: record.division,
        studentName: record.name,
        previousStatus: removed ? "active" : "removed",
        newStatus: removed ? "removed" : "active",
        source,
        ...getChangelogDevice(sourceDevice),
    });
    return true;
}
function saveRemovedStudents(): void {
    localStorage.setItem("removed-students", JSON.stringify(state.removedStudents));
    saveChangelog();
    if (state.accessLevel === "confidential" && !syncRuntime.liveApplyingSnapshot) {
        void broadcastLiveSnapshotCallback();
    }
}
export function setStudentRemoved(record: RecordEntry, removed: boolean): void {
    if (!updateStudentRemoved(record, removed, "manual")) return;
    saveRemovedStudents();
}
export function getRemovedStudentIndices(): number[] {
    return state.records.flatMap((record, index) => isStudentRemoved(record) ? [index] : []);
}
export function mergeRemovedStudentIndices(
    removedIndices: number[],
    source: ChangelogChange["source"],
    sourceDevice?: SyncDevice | null,
): void {
    const removedSet = new Set(removedIndices);
    let changed = false;
    state.records.forEach((record, index) => {
        changed = updateStudentRemoved(record, removedSet.has(index), source, sourceDevice) || changed;
    });
    if (changed) saveRemovedStudents();
}
export function resetEventRemovedStudents(): void {
    mergeRemovedStudentIndices([], "reset");
}
export function inspectionKey(teamCode: string, division: Division): string {
    return `${state.eventId}:${teamCode}:${division}`;
}
function createNoteEntry(teamCode: string, division: Division, note: string, studentName?: string): NoteEntry {
    return {
        eventId: state.eventId,
        teamCode,
        division,
        ...(studentName ? { studentName } : {}),
        note,
        updatedAt: new Date().toISOString(),
        deviceId: state.deviceId,
    };
}
function teamNoteKey(teamCode: string, division: Division): string {
    return JSON.stringify([state.eventId, teamCode, division]);
}
function studentNoteKey(record: RecordEntry): string {
    return JSON.stringify([state.eventId, record.teamCode, record.division, record.name]);
}
export function getTeamNote(teamCode: string, division: Division): string {
    return state.teamNotes[teamNoteKey(teamCode, division)]?.note || "";
}
export function saveTeamNote(teamCode: string, division: Division, note: string): void {
    const key = teamNoteKey(teamCode, division);
    const previousNote = state.teamNotes[key]?.note || "";
    if (previousNote === note) return;
    state.teamNotes[key] = createNoteEntry(teamCode, division, note);
    appendNoteChangelog("team-note", teamCode, division, "", previousNote, note, "manual");
    localStorage.setItem("team-notes", JSON.stringify(state.teamNotes));
    saveChangelog();
    if (state.accessLevel) void broadcastLiveSnapshotCallback();
}
export function getStudentNote(record: RecordEntry): string {
    if (state.accessLevel !== "confidential") return "";
    return state.studentNotes[studentNoteKey(record)]?.note || "";
}
export function saveStudentNote(record: RecordEntry, note: string): void {
    if (state.accessLevel !== "confidential") return;
    const key = studentNoteKey(record);
    const previousNote = state.studentNotes[key]?.note || "";
    if (previousNote === note) return;
    state.studentNotes[key] = createNoteEntry(record.teamCode, record.division, note, record.name);
    appendNoteChangelog("student-note", record.teamCode, record.division, record.name, previousNote, note, "manual");
    localStorage.setItem("student-notes", JSON.stringify(state.studentNotes));
    saveChangelog();
    void broadcastLiveSnapshotCallback();
}
export function getEventNotes(): SyncNotes {
    return {
        teams: Object.values(state.teamNotes).filter((entry) => entry.eventId === state.eventId),
        students: state.accessLevel === "confidential"
            ? Object.values(state.studentNotes).filter((entry) => entry.eventId === state.eventId)
            : [],
    };
}
export function mergeEventNotes(
    notes: SyncNotes,
    source: ChangelogChange["source"] = "qr-sync",
    sourceDevice?: SyncDevice | null,
): void {
    const previousTeamNotes = { ...state.teamNotes };
    const previousStudentNotes = { ...state.studentNotes };
    const teamNotesChanged = mergeNoteEntries(state.teamNotes, notes.teams, state.eventId, false);
    if (teamNotesChanged) {
        localStorage.setItem("team-notes", JSON.stringify(state.teamNotes));
    }
    const studentNotesChanged = state.accessLevel === "confidential"
        && mergeNoteEntries(state.studentNotes, notes.students, state.eventId, true);
    if (studentNotesChanged) {
        localStorage.setItem("student-notes", JSON.stringify(state.studentNotes));
    }
    const teamChangelogChanged = appendMergedNoteChangelog(
        previousTeamNotes,
        state.teamNotes,
        "team-note",
        source,
        sourceDevice,
    );
    const studentChangelogChanged = appendMergedNoteChangelog(
        previousStudentNotes,
        state.studentNotes,
        "student-note",
        source,
        sourceDevice,
    );
    if (teamChangelogChanged || studentChangelogChanged) saveChangelog();
    if ((teamNotesChanged || studentNotesChanged) && state.accessLevel
        && !syncRuntime.liveApplyingSnapshot) {
        void broadcastLiveSnapshotCallback();
    }
}
export function resetEventNotes(): void {
    let changed = false;
    let changelogChanged = false;
    Object.entries(state.teamNotes).forEach(([key, entry]) => {
        if (entry.eventId !== state.eventId
            || (entry.division !== "ES" && entry.division !== "MS")) return;
        const division = entry.division === "ES" ? Division.ES : Division.MS;
        if (entry.note !== "") {
            appendNoteChangelog("team-note", entry.teamCode, division, "", entry.note, "", "reset");
            changelogChanged = true;
        }
        state.teamNotes[key] = createNoteEntry(entry.teamCode, division, "");
        changed = true;
    });
    Object.entries(state.studentNotes).forEach(([key, entry]) => {
        if (entry.eventId !== state.eventId
            || (entry.division !== "ES" && entry.division !== "MS")) return;
        const division = entry.division === "ES" ? Division.ES : Division.MS;
        if (entry.note !== "") {
            appendNoteChangelog("student-note", entry.teamCode, division, entry.studentName || "", entry.note, "", "reset");
            changelogChanged = true;
        }
        state.studentNotes[key] = createNoteEntry(entry.teamCode, division, "", entry.studentName);
        changed = true;
    });
    if (!changed) return;
    localStorage.setItem("team-notes", JSON.stringify(state.teamNotes));
    localStorage.setItem("student-notes", JSON.stringify(state.studentNotes));
    if (changelogChanged) saveChangelog();
    if (state.accessLevel) void broadcastLiveSnapshotCallback();
}
export function isTeamInspected(teamCode: string, division: Division): boolean {
    return state.inspection[inspectionKey(teamCode, division)] === InspectionStatus.INSPECTED;
}
export function getTeamInspectionStatus(teamCode: string, division: Division): InspectionStatus {
    return state.inspection[inspectionKey(teamCode, division)] || InspectionStatus.NOT_INSPECTED;
}
export function saveInspection(): void {
    localStorage.setItem("inspection-status", JSON.stringify(state.inspection));
    saveChangelog();
    if (state.accessLevel && !syncRuntime.liveApplyingSnapshot) {
        void broadcastLiveSnapshotCallback();
    }
}
export function saveAttendance(): void {
    if (state.accessLevel !== "confidential") return;
    localStorage.setItem("attendance-status", JSON.stringify(state.attendance));
    saveChangelog();
    if (!syncRuntime.liveApplyingSnapshot) void broadcastLiveSnapshotCallback();
}
export function setAttendanceStatus(
    record: RecordEntry,
    status: AttendanceStatus,
    source: ChangelogChange["source"] = "manual",
    sourceDevice: SyncDevice | null | undefined = undefined,
): void {
    if (state.accessLevel !== "confidential") return;
    const previousStatus = getAttendanceStatus(record);
    if (previousStatus === status) return;
    state.attendance[attendanceKey(record)] = status;
    appendChangelog({
        changeType: "attendance",
        teamCode: record.teamCode,
        division: record.division,
        studentName: record.name,
        previousStatus,
        newStatus: status,
        source,
        ...getChangelogDevice(sourceDevice),
    });
}
export function setInspectionStatus(
    teamCode: string,
    division: Division,
    status: InspectionStatus,
    source: ChangelogChange["source"] = "manual",
    sourceDevice: SyncDevice | null | undefined = undefined,
): void {
    if (!state.accessLevel) return;
    const previousStatus = getTeamInspectionStatus(teamCode, division);
    if (previousStatus === status) return;
    const key = inspectionKey(teamCode, division);
    if (status === InspectionStatus.NOT_INSPECTED) delete state.inspection[key];
    else state.inspection[key] = status;
    appendChangelog({
        changeType: "inspection",
        teamCode,
        division,
        studentName: "",
        previousStatus,
        newStatus: status,
        source,
        ...getChangelogDevice(sourceDevice),
    });
}
export function describeSyncDevice(device: SyncDevice): string {
    const shortId = device.id.slice(0, 8);
    return device.role === "hub" ? `Hub (${shortId})` : `Device (${shortId})`;
}
function getChangelogDevice(device: SyncDevice | null | undefined): Pick<ChangelogChange, "deviceId" | "deviceName"> {
    if (device === null) return { deviceId: "", deviceName: "Unknown device" };
    const localDevice: SyncDevice = { id: state.deviceId, role: "hub" };
    const sourceDevice = device || localDevice;
    return {
        deviceId: sourceDevice.id,
        deviceName: device ? describeSyncDevice(sourceDevice) : "Hub (this device)",
    };
}
function appendChangelog(change: ChangelogChange): void {
    state.changelog.push(createChangelogEntry(state.eventId, change, new Date(), {
        id: state.deviceId,
        name: "Hub (this device)",
    }));
}
function appendNoteChangelog(
    changeType: "team-note" | "student-note",
    teamCode: string,
    division: Division,
    studentName: string,
    previousNote: string,
    newNote: string,
    source: ChangelogChange["source"],
    sourceDevice?: SyncDevice | null,
): void {
    appendChangelog({
        changeType,
        teamCode,
        division,
        studentName,
        previousStatus: "",
        newStatus: "",
        previousNote,
        newNote,
        source,
        ...getChangelogDevice(sourceDevice),
    });
}
function appendMergedNoteChangelog(
    previous: Record<string, NoteEntry>,
    current: Record<string, NoteEntry>,
    changeType: "team-note" | "student-note",
    source: ChangelogChange["source"],
    sourceDevice?: SyncDevice | null,
): boolean {
    let changed = false;
    Object.entries(current).forEach(([key, entry]) => {
        if (entry.eventId !== state.eventId || previous[key] === entry) return;
        const previousNote = previous[key]?.note || "";
        if (previousNote === entry.note) return;
        appendNoteChangelog(
            changeType,
            entry.teamCode,
            entry.division === "ES" ? Division.ES : Division.MS,
            changeType === "student-note" ? entry.studentName || "" : "",
            previousNote,
            entry.note,
            source,
            sourceDevice,
        );
        changed = true;
    });
    return changed;
}
function saveChangelog(): void {
    localStorage.setItem("attendance-changelog", JSON.stringify(state.changelog));
}
