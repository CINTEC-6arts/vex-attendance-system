import * as core from "#src/core";
import {
    loadPackedEvent,
    PasswordCancelledError,
    WrongPasswordError,
} from "#src/packedData";
import { parseCSVRows } from "#lib/csv";
import { getActiveStudents } from "#lib/removedStudents";
import { getStudentWarnings } from "#lib/studentWarnings";
import type { PackedEventData } from "#lib/types";

const packedEvents = new Map<string, PackedEventData>();
let isCheckingPassword = false;
let isChangingAccess = false;
let confidentialRetryUsed = false;
let remoteDowngradeRequiresReauth = false;

core.passwordDialog.addEventListener("cancel", (cancelEvent) => {
    if (isCheckingPassword) cancelEvent.preventDefault();
});

function requestEventPassword(event: PackedEventData, confidentialOnly: boolean = false): Promise<string | null> {
    return new Promise((resolve) => {
        let settled = false;
        const removeListeners = (): void => {
            core.passwordForm.removeEventListener("submit", onSubmit);
            core.cancelPasswordButton.removeEventListener("click", onCancel);
            core.cancelPasswordCloseButton.removeEventListener("click", onCancel);
            core.passwordDialog.removeEventListener("cancel", onDialogCancel);
        };
        const finish = (password: string | null): void => {
            if (settled) return;
            settled = true;
            core.passwordDialog.close();
            removeListeners();
            resolve(password);
        };
        const onSubmit = (submitEvent: SubmitEvent): void => {
            submitEvent.preventDefault();
            if (settled) return;
            const password = core.passwordInput.value;
            core.passwordInput.value = "";
            if (!password) return;
            settled = true;
            isCheckingPassword = true;
            removeListeners();
            core.passwordDialogMessage.textContent = "Checking password…";
            core.passwordProgress.hidden = false;
            core.passwordInput.disabled = true;
            core.cancelPasswordButton.disabled = true;
            core.cancelPasswordCloseButton.disabled = true;
            core.submitPasswordButton.disabled = true;
            requestAnimationFrame(() => resolve(password));
        };
        const onCancel = (): void => {
            core.passwordInput.value = "";
            finish(null);
        };
        const onDialogCancel = (cancelEvent: Event): void => {
            cancelEvent.preventDefault();
            onCancel();
        };

        core.passwordDialogMessage.textContent = confidentialOnly
            ? `Enter the confidential password for ${event.eventName} to unlock full attendance records.`
            : event.access.permissive
                ? `Enter an access password for ${event.eventName}. The confidential password opens full attendance records; the permissive password opens inspection-only information.`
                : `Enter the confidential password to open full attendance records for ${event.eventName}.`;
        core.passwordInput.value = "";
        core.passwordProgress.hidden = true;
        core.passwordInput.disabled = false;
        core.cancelPasswordButton.disabled = false;
        core.cancelPasswordCloseButton.disabled = false;
        core.submitPasswordButton.disabled = false;
        core.passwordForm.addEventListener("submit", onSubmit);
        core.cancelPasswordButton.addEventListener("click", onCancel);
        core.cancelPasswordCloseButton.addEventListener("click", onCancel);
        core.passwordDialog.addEventListener("cancel", onDialogCancel);
        core.passwordDialog.showModal();
        core.passwordInput.focus();
    });
}

async function fetchWithRetry(url: string, signal?: AbortSignal): Promise<Response> {
    let lastError: unknown;
    for (let attempt = 1; attempt <= core.maxFetchAttempts; attempt += 1) {
        try {
            const response = await fetch(url, { signal, cache: "no-cache" });
            if (response.ok) return response;
            lastError = new Error(`${response.status} ${response.statusText}`);
        } catch (error) {
            if (signal?.aborted) throw error;
            lastError = error;
        }
        if (attempt < core.maxFetchAttempts) {
            await new Promise((resolve) => setTimeout(resolve, 250 * attempt));
        }
    }
    throw new Error(`Failed to fetch ${url} after ${core.maxFetchAttempts} attempts: ${lastError instanceof Error ? lastError.message : String(lastError)}`);
}

function getAssetPaths(eventId: string) {
    return {
        data: `packed/${eventId}/data.csv`,
        images: `packed/${eventId}/images/`,
    };
}

function updateStickyOffsets() {
    const toolbarHeight = core.controlToolbar.getBoundingClientRect().height;
    const organisationHeading = core.results.querySelector(".organisation-heading");
    const organisationHeadingHeight = organisationHeading
        ? organisationHeading.getBoundingClientRect().height
        : 42;
    document.documentElement.style.setProperty("--sticky-toolbar-height", `${toolbarHeight + 20}px`);
    document.documentElement.style.setProperty("--organisation-heading-height", `${organisationHeadingHeight}px`);
}

const stickyOffsetObserver = new ResizeObserver(updateStickyOffsets);
stickyOffsetObserver.observe(core.controlToolbar);

function getResizeAnchor(): { element: HTMLElement; top: number } | null {
    const candidates = [...core.results.querySelectorAll<HTMLElement>(".team-group")]
        .map((group) => ({ group, rect: group.getBoundingClientRect() }));
    const anchor = candidates.find(({ rect }) => rect.top <= 0 && rect.bottom > 0)
        || candidates.find(({ rect }) => rect.top >= 0 && rect.top < window.innerHeight);
    return anchor ? { element: anchor.group, top: anchor.rect.top } : null;
}

function recalculateLayoutPreservingScroll(): void {
    const scrollPosition = window.scrollY;
    const anchor = getResizeAnchor();
    core.results.querySelectorAll<HTMLElement>(".team-group:not(.collapsed) .team-members").forEach((members) => {
        const transition = members.style.transition;
        members.style.transition = "none";
        members.style.maxHeight = "none";
        members.style.maxHeight = `${members.scrollHeight}px`;
        members.style.transition = transition;
    });
    updateAbsoluteTeamGradients();
    updateStickyOffsets();
    requestAnimationFrame(() => {
        const correction = anchor && anchor.element.isConnected
            ? anchor.element.getBoundingClientRect().top - anchor.top
            : 0;
        window.scrollTo({
            top: Math.max(0, scrollPosition + correction),
            left: 0,
            behavior: "auto",
        });
    });
}

let resizeFrame = 0;
let resizeTimeout = 0;
export const scheduleLayoutRecalculation = (): void => {
    window.clearTimeout(resizeTimeout);
    cancelAnimationFrame(resizeFrame);
    resizeTimeout = window.setTimeout(() => {
        resizeFrame = requestAnimationFrame(recalculateLayoutPreservingScroll);
    }, 120);
};
window.addEventListener("resize", scheduleLayoutRecalculation, { passive: true });

let hasActiveLiveSyncConnection = (): boolean => false;

export function setLiveSyncConnectionCheck(check: () => boolean): void {
    hasActiveLiveSyncConnection = check;
}

window.addEventListener("beforeunload", (event) => {
    if (core.state.eventId || hasActiveLiveSyncConnection()) {
        event.preventDefault();
    }
});

function display(value: string) {
    return value || "-";
}

function highlightText(element: HTMLElement, value: string, query: string) {
    element.replaceChildren();
    const text = display(value);
    if (!query) {
        element.append(text);
        return;
    }

    const normalizedText = text.toLowerCase();
    const normalizedQuery = query.toLowerCase();
    let start = 0;
    let matchIndex = normalizedText.indexOf(normalizedQuery, start);
    while (matchIndex !== -1) {
        element.append(
            text.slice(start, matchIndex),
            Object.assign(document.createElement("mark"), {
                textContent: text.slice(matchIndex, matchIndex + query.length),
            }),
        );
        start = matchIndex + query.length;
        matchIndex = normalizedText.indexOf(normalizedQuery, start);
    }
    element.append(text.slice(start));
}

function parseCSV(text: string): core.RecordEntry[] {
    const rows = parseCSVRows(text);
    if (rows.length < 2) throw new Error("CSV does not contain any records.");

    const headers = rows[0].map((header) => header.replace(/^\uFEFF/, "").toLowerCase());
    const requiredHeaders = [
        "team_code",
        "division",
        "organisation",
        "name",
        "school",
        "image",
        "submittedstudentproof",
        "submittedconsentform",
        "withindivisionagerange",
    ];
    const missingHeaders = requiredHeaders.filter((header) => !headers.includes(header));
    if (missingHeaders.length) throw new Error(`CSV is missing columns: ${missingHeaders.join(", ")}.`);

    return rows.slice(1).map((cells, rowIndex) => {
        const record = Object.fromEntries(headers.map((header, index) => [header, cells[index] || ""])) as Record<string, string>;
        if (!record.team_code || !record.name) throw new Error(`CSV row ${rowIndex + 2} is missing a team or name.`);
        const division = record.division.toUpperCase();
        if (!(Object.values(core.Division) as string[]).includes(division)) {
            throw new Error(`CSV row ${rowIndex + 2} has an invalid division. Expected ES or MS.`);
        }
        return {
            teamCode: record.team_code,
            division: division as core.Division,
            organisation: record.organisation,
            name: record.name,
            school: record.school,
            image: record.image,
            submittedStudentProof: record.submittedstudentproof,
            submittedConsentForm: record.submittedconsentform,
            withinDivisionAgeRange: record.withindivisionagerange,
            duplicatedIn: record.duplicatedin || "",
        };
    });
}

function createWarningBadge(label: string, description: string): HTMLElement {
    const badge = document.createElement("span");
    badge.className = "person-warning";
    badge.title = description;
    badge.setAttribute("role", "note");
    badge.setAttribute("aria-label", description);
    const icon = document.createElement("span");
    icon.className = "material-symbols-outlined";
    icon.setAttribute("aria-hidden", "true");
    icon.textContent = "warning";
    badge.append(icon, document.createTextNode(label));
    return badge;
}

function parseInspectionCSV(text: string): core.InspectionTeam[] {
    const rows = parseCSVRows(text);
    if (rows.length < 2) throw new Error("Inspection archive does not contain any teams.");
    const headers = rows[0].map((header) => header.replace(/^\uFEFF/, "").toLowerCase());
    const requiredHeaders = ["team_code", "division", "organisation"];
    const missingHeaders = requiredHeaders.filter((header) => !headers.includes(header));
    if (missingHeaders.length) throw new Error(`Inspection archive is missing columns: ${missingHeaders.join(", ")}.`);
    const teams = new Map<string, core.InspectionTeam>();
    rows.slice(1).forEach((cells, rowIndex) => {
        const record = Object.fromEntries(headers.map((header, index) => [header, cells[index] || ""])) as Record<string, string>;
        if (!record.team_code || !record.organisation) {
            throw new Error(`Inspection CSV row ${rowIndex + 2} is missing team or organisation information.`);
        }
        const division = record.division.toUpperCase();
        if (!(Object.values(core.Division) as string[]).includes(division)) {
            throw new Error(`Inspection CSV row ${rowIndex + 2} has an invalid division. Expected ES or MS.`);
        }
        const team = {
            teamCode: record.team_code,
            division: division as core.Division,
            organisation: record.organisation,
        };
        teams.set(`${team.teamCode}|${team.division}|${team.organisation}`, team);
    });
    return [...teams.values()];
}

function broadcastLiveSyncState(): void {
    void core.broadcastLiveSnapshotCallback().catch((syncError) => {
        core.showErrorPopup(syncError instanceof Error ? syncError.message : String(syncError));
    });
}

async function reconcileDeferredLiveSync(eventId: string): Promise<void> {
    try {
        await core.reconcileDeferredLiveSyncCallback(eventId);
    } catch (syncError) {
        core.showErrorPopup(
            `Deferred confidential updates could not be reconciled: ${syncError instanceof Error ? syncError.message : String(syncError)
            }`,
        );
    }
}

function updateAccessControls(): void {
    const confidential = core.state.accessLevel === "confidential";
    const event = packedEvents.get(core.state.eventId);
    document.querySelectorAll<HTMLElement>("[data-confidential-only]").forEach((element) => {
        element.hidden = !confidential;
    });
    core.syncAttendanceButton.hidden = false;
    const syncLabel = !core.state.accessLevel
        ? "Open sync methods"
        : confidential
            ? "Sync attendance and notes"
            : "Sync inspection statuses and team notes";
    core.syncAttendanceButton.setAttribute("aria-label", syncLabel);
    core.syncAttendanceButton.title = syncLabel;
    core.chooseLiveSyncButton.hidden = false;
    core.chooseSnapshotSyncButton.hidden = !core.state.accessLevel;
    core.hostWebRTCButton.hidden = false;
    core.retryConfidentialAccessButton.hidden = (!event?.access.permissive && !remoteDowngradeRequiresReauth)
        || (core.state.accessLevel === "permissive" && confidentialRetryUsed)
        || !core.state.accessLevel;
    core.retryConfidentialAccessButton.disabled = isChangingAccess;
    const accessAction = confidential
        ? "Switch to permissive access"
        : "Try confidential access";
    core.retryConfidentialAccessButton.setAttribute("aria-label", accessAction);
    core.retryConfidentialAccessButton.title = accessAction;
    core.pageEyebrow.textContent = core.state.accessLevel === "permissive" ? "Inspection" : "Attendance";
    core.pageTitle.textContent = core.state.accessLevel === "permissive" ? "Inspect teams" : "Take attendance";
    core.intro.textContent = confidential
        ? "Find a person by team, division, or name, then mark them present or absent."
        : core.state.accessLevel === "permissive"
            ? "View organisation and team information, then update inspection status. Student information and attendance are restricted."
            : "Select an event and enter its access password.";
    core.searchInput.placeholder = core.state.accessLevel === "permissive"
        ? "Search organisations or teams..."
        : "Search...";
}

async function loadEventData(requiredTier?: core.AccessLevel) {
    const assetPaths = getAssetPaths(core.state.eventId);
    core.loadingProgress.hidden = false;
    core.loadingProgress.value = 0;
    core.loadingProgress.max = 2;
    const event = packedEvents.get(core.state.eventId);
    if (!event) throw new Error(`Packed event ${core.state.eventId} was not found.`);
    let loaded: Awaited<ReturnType<typeof loadPackedEvent>>;
    try {
        loaded = await loadPackedEvent(
            event,
            fetchWithRetry,
            (packedEvent) => packedEvent.access.confidential.isEncrypted
                || packedEvent.access.permissive?.isEncrypted
                ? requestEventPassword(packedEvent, requiredTier === "confidential")
                : "",
            (progress) => {
                core.loadingProgress.value = progress;
            },
            requiredTier,
        );
    } finally {
        isCheckingPassword = false;
        if (core.passwordDialog.open) core.passwordDialog.close();
        core.passwordInput.disabled = false;
        core.cancelPasswordButton.disabled = false;
        core.cancelPasswordCloseButton.disabled = false;
        core.submitPasswordButton.disabled = false;
        core.passwordProgress.hidden = true;
    }
    const { files, tier, liveSyncProofKey, liveSyncDeferredKey, requiresLiveSyncProof } = loaded;
    core.loadingProgress.value = 1;
    if (tier === "permissive") {
        const inspectionCsv = files.get("inspection.csv");
        if (!inspectionCsv) throw new Error(`Inspection archive for ${event.eventName} does not contain inspection.csv.`);
        const teams = parseInspectionCSV(await inspectionCsv.text());
        core.state.teams = teams;
        core.state.records = [];
        core.state.accessLevel = tier;
        core.state.liveSyncProofKey = liveSyncProofKey;
        core.state.liveSyncProofRequired = requiresLiveSyncProof;
        core.state.liveSyncDeferredKey = liveSyncDeferredKey;
        updateAccessControls();
        core.loadingProgress.hidden = true;
        return;
    }

    const csv = files.get("data.csv");
    if (!csv) throw new Error(`Archive for ${event.eventName} does not contain data.csv.`);
    const records = parseCSV(await csv.text());
    const imageUrls = [...new Set(records
        .filter((record) => record.image)
        .map((record) => `${assetPaths.images}${encodeURIComponent(record.image)}`))];
    const failedImages: string[] = [];
    core.loadingProgress.value = 2;
    core.loadingProgress.max = imageUrls.length + 2;
    await Promise.all(imageUrls.map(async (url) => {
        try {
            const fileName = `images/${decodeURIComponent(url.slice(assetPaths.images.length))}`;
            const image = files.get(fileName);
            if (!image) throw new Error(`Missing archive image: ${fileName}`);
            core.preloadedImages.set(url, URL.createObjectURL(image));
        } catch {
            failedImages.push(url);
        } finally {
            core.loadingProgress.value += 1;
        }
    }));
    core.loadingProgress.hidden = true;
    if (failedImages.length) {
        core.showErrorPopup(`${failedImages.length} image${failedImages.length === 1 ? "" : "s"} could not be preloaded; they will load normally as needed.`);
        core.error.hidden = false;
    }
    core.state.records = records;
    core.state.teams = [];
    core.state.accessLevel = tier;
    core.state.liveSyncProofKey = liveSyncProofKey;
    core.state.liveSyncProofRequired = requiresLiveSyncProof;
    core.state.liveSyncDeferredKey = liveSyncDeferredKey;
    updateAccessControls();
}

function getTeamGradient(records: core.RecordEntry[], width: number | null = null): string {
    const colors: Record<core.AttendanceStatus, string> = {
        [core.AttendanceStatus.UNPROCESSED]: "#26334e",
        [core.AttendanceStatus.PRESENT]: "#145c3d",
        [core.AttendanceStatus.ABSENT]: "#702b32",
        [core.AttendanceStatus.FLAGGED]: "#73500d",
    };
    const statuses = [core.AttendanceStatus.PRESENT, core.AttendanceStatus.ABSENT, core.AttendanceStatus.FLAGGED, core.AttendanceStatus.UNPROCESSED];
    const activeRecords = getActiveStudents(core.state.eventId, records, core.state.removedStudents);
    const total = activeRecords.length;
    let position = 0;
    const stops: string[] = [];

    if (!total) return `linear-gradient(90deg, ${colors[core.AttendanceStatus.UNPROCESSED]}, ${colors[core.AttendanceStatus.UNPROCESSED]})`;

    statuses.forEach((status) => {
        const percentage = activeRecords.filter((record) => core.getAttendanceStatus(record) === status).length / total * 100;
        if (percentage === 0) return;
        const start = width === null ? `${position}%` : `${position / 100 * width}px`;
        const end = width === null ? `${position + percentage}%` : `${(position + percentage) / 100 * width}px`;
        stops.push(`${colors[status]} ${start}`, `${colors[status]} ${end}`);
        position += percentage;
    });

    return `linear-gradient(90deg in oklab, ${stops.join(", ")})`;
}

function updateAbsoluteTeamGradients(): void {
    core.results.querySelectorAll(".team-group").forEach((group) => {
        const width = group.getBoundingClientRect().width;
        const [teamCode, division] = (group as HTMLElement).dataset.teamKey?.split("|") || [];
        const teamRecords = core.state.records.filter((record) => record.teamCode === teamCode && record.division === division);
        (group as HTMLElement).style.setProperty("--team-gradient", getTeamGradient(teamRecords, width));
        (group as HTMLElement).style.setProperty("--team-gradient-width", `${width}px`);
    });
}

function createStatusButtons(record: core.RecordEntry, currentStatus: core.AttendanceStatus): HTMLElement {
    const controls = core.statusButtonTemplate.content.firstElementChild!.cloneNode(true) as HTMLElement;
    const labels: Record<core.AttendanceStatus, string> = Object.values(core.AttendanceStatus).reduce((acc, status) => {
        acc[status] = status.charAt(0).toUpperCase() + status.slice(1);
        return acc;
    }, {} as Record<core.AttendanceStatus, string>);
    controls.querySelectorAll<HTMLButtonElement>("[data-status]").forEach((button) => {
        const value = button.dataset.status as core.AttendanceStatus;
        button.classList.toggle("selected", currentStatus === value);
        button.title = labels[value];
        button.setAttribute("aria-label", labels[value]);
        button.dataset.attendance = `${record.teamCode}:${record.division}:${record.name}`;
    });
    return controls;
}

export function setTeamExpanded(group: HTMLElement, expanded: boolean, animate = true): boolean {
    const team = group.dataset.teamKey || "";
    const heading = core.child<HTMLElement>(group, ".team-heading");
    const members = core.child<HTMLElement>(group, ".team-members");
    const currentlyExpanded = !group.classList.contains("collapsed");

    if (currentlyExpanded === expanded) return false;

    group.classList.toggle("collapsed", !expanded);
    heading.setAttribute("aria-expanded", String(expanded));
    if (expanded) {
        core.expandedTeams.add(team);
    } else {
        core.expandedTeams.delete(team);
    }

    if (!animate) {
        members.style.maxHeight = expanded ? `${members.scrollHeight}px` : "0px";
        return true;
    }

    if (expanded) {
        members.style.maxHeight = "0px";
        void members.offsetHeight;
        requestAnimationFrame(() => { members.style.maxHeight = `${members.scrollHeight}px`; });
    } else {
        members.style.maxHeight = `${members.scrollHeight}px`;
        void members.offsetHeight;
        requestAnimationFrame(() => { members.style.maxHeight = "0px"; });
    }
    return true;
}

export function updateToggleTeamsButton(): void {
    const groups = [...core.results.querySelectorAll(".team-group")];
    const allExpanded = groups.length > 0 && groups.every((group) => !group.classList.contains("collapsed"));
    core.toggleTeamsIcon.textContent = allExpanded ? "collapse_content" : "expand_content";
    core.toggleTeamsButton.setAttribute("aria-label", allExpanded ? "Collapse all teams" : "Expand all teams");
    core.toggleTeamsButton.title = allExpanded ? "Collapse all teams" : "Expand all teams";
}

function updateClearFiltersButton(): void {
    core.clearFiltersButton.disabled = !core.teamFilter.value
        && !core.divisionFilter.querySelector("input:checked")
        && !core.statusFilter.querySelector("input:checked")
        && !core.inspectionFilter.querySelector("input:checked");
}

function getTeamStatusFlags(teamRecords: core.RecordEntry[]): Set<core.AttendanceStatus> {
    teamRecords = getActiveStudents(core.state.eventId, teamRecords, core.state.removedStudents);
    const statuses = new Set<core.AttendanceStatus>();
    if (teamRecords.length && teamRecords.every((record) =>
        core.getAttendanceStatus(record) === core.AttendanceStatus.UNPROCESSED
    )) {
        statuses.add(core.AttendanceStatus.UNPROCESSED);
    }
    if (teamRecords.some((record) =>
        core.getAttendanceStatus(record) === core.AttendanceStatus.PRESENT
    )) {
        statuses.add(core.AttendanceStatus.PRESENT);
    }
    if (teamRecords.length && teamRecords.every((record) =>
        core.getAttendanceStatus(record) === core.AttendanceStatus.ABSENT
    )) {
        statuses.add(core.AttendanceStatus.ABSENT);
    }
    if (teamRecords.some((record) =>
        core.getAttendanceStatus(record) === core.AttendanceStatus.FLAGGED
    )) {
        statuses.add(core.AttendanceStatus.FLAGGED);
    }
    return statuses;
}

function appendHeadingTally(container: HTMLElement, status: string, count: number, label: string, icon: string): void {
    const tally = document.createElement("span");
    tally.className = `heading-tally ${status}`;
    tally.setAttribute("aria-label", `${count} ${label}`);
    const countElement = document.createElement("strong");
    countElement.textContent = String(count);
    const iconElement = document.createElement("span");
    iconElement.className = "material-symbols-outlined";
    iconElement.setAttribute("aria-hidden", "true");
    iconElement.title = label;
    iconElement.textContent = icon;
    tally.append(countElement, iconElement);
    container.append(tally);
}

function configureTeamNotes(group: HTMLElement, teamCode: string, division: core.Division): void {
    const note = core.getTeamNote(teamCode, division);
    const noteControl = core.child<HTMLElement>(group, ".team-note-control");
    noteControl.classList.toggle("has-note", Boolean(note));
    const preview = noteControl.querySelector<HTMLElement>(".team-note-preview");
    if (note) {
        const notePreview = preview || document.createElement("span");
        notePreview.className = "team-note-preview";
        notePreview.textContent = note;
        notePreview.title = note;
        notePreview.hidden = false;
        if (!preview) noteControl.append(notePreview);
    } else {
        preview?.remove();
    }
    const button = core.child<HTMLButtonElement>(group, "[data-team-note]");
    button.dataset.team = teamCode;
    button.dataset.division = division;
    button.setAttribute("aria-label", note ? `Edit team notes for ${teamCode}` : `Add team notes for ${teamCode}`);
    button.title = note ? "Edit team notes" : "Add team notes";
}

function renderInspectionOnly(): void {
    const query = core.state.query.toLowerCase();
    const selectedDivisions = [...core.divisionFilter.querySelectorAll<HTMLInputElement>("input:checked")]
        .map((input) => input.value);
    const selectedInspectionFilters = core.state.inspectionFilters;
    const filteredTeams = core.state.teams.filter((team) =>
        (!query || [team.teamCode, team.division, team.organisation].some((value) => value.toLowerCase().includes(query)))
        && (!core.state.teamCode || team.teamCode === core.state.teamCode)
        && (!selectedDivisions.length || selectedDivisions.includes(team.division))
        && (!selectedInspectionFilters.length || selectedInspectionFilters.includes(core.getTeamInspectionStatus(team.teamCode, team.division)))
    );
    const inspectedCount = core.state.teams.filter((team) =>
        core.getTeamInspectionStatus(team.teamCode, team.division) === core.InspectionStatus.INSPECTED
    ).length;
    const partiallyInspectedCount = core.state.teams.filter((team) =>
        core.getTeamInspectionStatus(team.teamCode, team.division) === core.InspectionStatus.PARTIALLY_INSPECTED
    ).length;
    core.resultCount.textContent = `${core.state.teams.length} teams · ${inspectedCount} inspected · ${partiallyInspectedCount} partially inspected`;
    core.clearButton.classList.toggle("visible", Boolean(core.state.query));
    updateClearFiltersButton();
    const isFiltered = Boolean(query)
        || Boolean(core.state.teamCode)
        || (selectedDivisions.length !== 0 && selectedDivisions.length !== Object.values(core.Division).length)
        || (selectedInspectionFilters.length !== 0 && selectedInspectionFilters.length !== Object.values(core.InspectionStatus).length);
    core.statusElement.textContent = `${filteredTeams.length} / ${core.state.teams.length} teams shown${isFiltered ? " · filtered" : ""}`;
    core.results.replaceChildren();
    if (!filteredTeams.length) {
        core.results.append(core.emptyTemplate.content.cloneNode(true));
        updateStickyOffsets();
        return;
    }

    const organisationGroups = new Map<string, core.InspectionTeam[]>();
    filteredTeams.forEach((team) => {
        const teams = organisationGroups.get(team.organisation) || [];
        teams.push(team);
        organisationGroups.set(team.organisation, teams);
    });
    [...organisationGroups.entries()]
        .sort(([, teamsA], [, teamsB]) => teamsA[0].teamCode.localeCompare(teamsB[0].teamCode))
        .forEach(([organisation, teams]) => {
            const organisationGroup = core.organisationTemplate.content.firstElementChild!.cloneNode(true) as HTMLElement;
            highlightText(core.child<HTMLElement>(organisationGroup, ".organisation-name"), organisation, query);
            core.child<HTMLElement>(organisationGroup, ".organisation-total").textContent =
                `${teams.length} ${teams.length === 1 ? "team" : "teams"}`;
            const tallies = core.child<HTMLElement>(organisationGroup, ".organisation-tallies");
            tallies.replaceChildren();
            const inspected = teams.filter((team) =>
                core.getTeamInspectionStatus(team.teamCode, team.division) === core.InspectionStatus.INSPECTED
            ).length;
            const partiallyInspected = teams.filter((team) =>
                core.getTeamInspectionStatus(team.teamCode, team.division) === core.InspectionStatus.PARTIALLY_INSPECTED
            ).length;
            appendHeadingTally(tallies, core.InspectionStatus.INSPECTED, inspected, "inspected teams", "fact_check");
            appendHeadingTally(tallies, core.InspectionStatus.PARTIALLY_INSPECTED, partiallyInspected, "partially inspected teams", "stroke_partial");
            organisationGroup.style.setProperty("--inspection-percentage", `${teams.length ? inspected / teams.length * 100 : 0}%`);
            const organisationTeams = core.child<HTMLElement>(organisationGroup, ".organisation-teams");

            teams.sort((a, b) => a.teamCode.localeCompare(b.teamCode)).forEach((team) => {
                const group = core.teamTemplate.content.firstElementChild!.cloneNode(true) as HTMLElement;
                const inspectionStatus = core.getTeamInspectionStatus(team.teamCode, team.division);
                group.classList.toggle("inspected", inspectionStatus === core.InspectionStatus.INSPECTED);
                group.classList.toggle("partially-inspected", inspectionStatus === core.InspectionStatus.PARTIALLY_INSPECTED);
                group.dataset.teamKey = `${team.teamCode}|${team.division}`;
                core.child<HTMLElement>(group, ".team-code").textContent = `${team.teamCode} · ${team.division}`;
                core.child<HTMLElement>(group, ".team-total").remove();
                configureTeamNotes(group, team.teamCode, team.division);
                const teamHeading = core.child<HTMLElement>(group, ".team-heading");
                teamHeading.removeAttribute("role");
                teamHeading.removeAttribute("tabindex");
                teamHeading.removeAttribute("aria-expanded");
                const teamActions = core.child<HTMLElement>(group, ".team-actions");
                teamActions.setAttribute("aria-label", "Update team inspection status");
                teamActions.querySelectorAll("[data-team-status], .divider")
                    .forEach((element) => element.remove());
                core.child<HTMLElement>(group, ".team-members-wrapper").remove();
                const inspectionButton = core.child<HTMLButtonElement>(group, "[data-team-inspection]");
                inspectionButton.dataset.team = team.teamCode;
                inspectionButton.dataset.division = team.division;
                inspectionButton.dataset.inspectionStatus = inspectionStatus;
                inspectionButton.setAttribute("aria-pressed", String(inspectionStatus !== core.InspectionStatus.NOT_INSPECTED));
                inspectionButton.title = inspectionStatus === core.InspectionStatus.INSPECTED
                    ? "Mark team as partially inspected"
                    : inspectionStatus === core.InspectionStatus.PARTIALLY_INSPECTED
                        ? "Mark team as not inspected"
                        : "Mark team as passed inspection";
                inspectionButton.setAttribute("aria-label", inspectionButton.title);
                core.child<HTMLElement>(inspectionButton, ".material-symbols-outlined").textContent =
                    inspectionStatus === core.InspectionStatus.INSPECTED
                        ? "fact_check"
                        : inspectionStatus === core.InspectionStatus.PARTIALLY_INSPECTED
                            ? "stroke_partial"
                            : "cancel_presentation";
                organisationTeams.append(group);
            });
            core.results.append(organisationGroup);
        });
    updateStickyOffsets();
}

export function render(): void {
    if (core.state.accessLevel === "permissive") {
        renderInspectionOnly();
        return;
    }
    const query = core.state.query.toLowerCase();
    const selectedDivisions = [...core.divisionFilter.querySelectorAll<HTMLInputElement>("input:checked")]
        .map((input) => input.value);
    const selectedStatuses = core.state.statusFilters;
    const selectedInspectionFilters = core.state.inspectionFilters;
    const searchFiltered = core.state.records.filter((record) => {
        const matchesQuery = !query || [record.teamCode, record.division, record.organisation, record.name]
            .some((value) => value.toLowerCase().includes(query));
        const matchesInspection = !selectedInspectionFilters.length
            || selectedInspectionFilters.includes(core.getTeamInspectionStatus(record.teamCode, record.division));
        return matchesQuery
            && (!core.state.teamCode || record.teamCode === core.state.teamCode)
            && (!selectedDivisions.length || selectedDivisions.includes(record.division))
            && matchesInspection;
    });
    const activeSearchFiltered = getActiveStudents(core.state.eventId, searchFiltered, core.state.removedStudents);
    const matchingTeams = new Set(activeSearchFiltered
        .filter((record) => {
            if (!selectedStatuses.length) return true;
            if (core.state.statusFilterMode === "team") {
                const teamRecords = activeSearchFiltered.filter((item) =>
                    item.teamCode === record.teamCode && (!selectedDivisions.length || selectedDivisions.includes(item.division))
                );
                const teamFlags = getTeamStatusFlags(teamRecords);
                return selectedStatuses.some((status) => teamFlags.has(status));
            }
            return selectedStatuses.includes(core.getAttendanceStatus(record));
        })
        .map((record) => record.teamCode));
    const filtered = selectedStatuses.length
        ? core.state.records.filter((record) => matchingTeams.has(record.teamCode)
            && (!selectedDivisions.length || selectedDivisions.includes(record.division)))
        : searchFiltered;
    const filteredTeams = new Set(filtered.map((record) => record.teamCode));
    const filteredActiveTeams = new Set(
        getActiveStudents(core.state.eventId, filtered, core.state.removedStudents)
            .map((record) => record.teamCode),
    );

    core.resultCount.replaceChildren();
    const totalTeamCount = document.createElement("strong");
    const activeRecords = getActiveStudents(core.state.eventId, core.state.records, core.state.removedStudents);
    totalTeamCount.textContent = String([...new Set(activeRecords.map((record) => record.teamCode))].length);
    const teamStatuses = activeRecords.reduce((teams, record) => {
        const team = teams.get(record.teamCode) || new Set();
        team.add(core.getAttendanceStatus(record));
        teams.set(record.teamCode, team);
        return teams;
    }, new Map());
    // A team with all members unprocessed is counted as unprocessed.
    const unprocessedTeamCount = document.createElement("strong");
    unprocessedTeamCount.textContent = String([...teamStatuses.values()].filter((statuses) => statuses.has("unprocessed") && !statuses.has("present") && !statuses.has("absent") && !statuses.has("flagged")).length);
    // A team with at least one present member is counted as present.
    const presentTeamCount = document.createElement("strong");
    presentTeamCount.textContent = String([...teamStatuses.values()].filter((statuses) => statuses.has("present")).length);
    // An absent team must have no present members.
    const absentTeamCount = document.createElement("strong");
    absentTeamCount.textContent = String([...teamStatuses.values()]
        .filter((statuses) => statuses.has("absent") && !statuses.has("present")).length);
    // A team with at least one flagged member is counted as flagged.
    const flaggedTeamCount = document.createElement("strong");
    flaggedTeamCount.textContent = String([...teamStatuses.values()].filter((statuses) => statuses.has("flagged")).length);
    const inspectedTeamCount = document.createElement("strong");
    const inspectedTeamKeys = [...new Set(core.state.records.map((record) => `${record.teamCode}|${record.division}`))]
        .filter((teamKey) => {
            const [team, division] = teamKey.split("|");
            return core.isTeamInspected(team, division as core.Division);
        });
    inspectedTeamCount.textContent = String(inspectedTeamKeys.length);
    const partiallyInspectedTeamCount = document.createElement("strong");
    const partiallyInspectedTeamKeys = [...new Set(core.state.records.map((record) => `${record.teamCode}|${record.division}`))]
        .filter((teamKey) => {
            const [team, division] = teamKey.split("|");
            return core.getTeamInspectionStatus(team, division as core.Division) === core.InspectionStatus.PARTIALLY_INSPECTED;
        });
    partiallyInspectedTeamCount.textContent = String(partiallyInspectedTeamKeys.length);
    const appendStatusTally = (count: HTMLElement, status: core.AttendanceStatus, icon: string): void => {
        const tally = document.createElement("span");
        tally.className = `attendance-tally ${status}`;
        tally.setAttribute("aria-label", `${count.textContent} ${status} teams`);
        const statusIcon = document.createElement("span");
        statusIcon.className = "material-symbols-outlined tally-icon";
        statusIcon.setAttribute("aria-hidden", "true");
        statusIcon.title = `${count.textContent} ${status} teams`;
        statusIcon.textContent = icon;
        tally.append(count, statusIcon);
        core.resultCount.append(tally);
    };
    core.resultCount.append(totalTeamCount, " teams total · ");
    appendStatusTally(unprocessedTeamCount, core.AttendanceStatus.UNPROCESSED, "question_mark");
    core.resultCount.append(" · ");
    appendStatusTally(presentTeamCount, core.AttendanceStatus.PRESENT, "check");
    core.resultCount.append(" · ");
    appendStatusTally(absentTeamCount, core.AttendanceStatus.ABSENT, "close");
    core.resultCount.append(" · ");
    appendStatusTally(flaggedTeamCount, core.AttendanceStatus.FLAGGED, "flag");
    core.resultCount.append(" · ");
    const inspectionTally = document.createElement("span");
    inspectionTally.className = "attendance-tally inspected";
    inspectionTally.setAttribute("aria-label", `${inspectedTeamCount.textContent} teams inspected`);
    const inspectionIcon = document.createElement("span");
    inspectionIcon.className = "material-symbols-outlined tally-icon";
    inspectionIcon.setAttribute("aria-hidden", "true");
    inspectionIcon.title = `${inspectedTeamCount.textContent} teams inspected`;
    inspectionIcon.textContent = "fact_check";
    inspectionTally.append(inspectedTeamCount, inspectionIcon);
    core.resultCount.append(inspectionTally);
    core.resultCount.append(" · ");
    const partialInspectionTally = document.createElement("span");
    partialInspectionTally.className = "attendance-tally partially-inspected";
    partialInspectionTally.setAttribute("aria-label", `${partiallyInspectedTeamCount.textContent} teams partially inspected`);
    const partialInspectionIcon = document.createElement("span");
    partialInspectionIcon.className = "material-symbols-outlined tally-icon";
    partialInspectionIcon.setAttribute("aria-hidden", "true");
    partialInspectionIcon.title = `${partiallyInspectedTeamCount.textContent} teams partially inspected`;
    partialInspectionIcon.textContent = "stroke_partial";
    partialInspectionTally.append(partiallyInspectedTeamCount, partialInspectionIcon);
    core.resultCount.append(partialInspectionTally);
    core.clearButton.classList.toggle("visible", Boolean(core.state.query));
    updateClearFiltersButton();
    const isFiltered = Boolean(query)
        || Boolean(core.state.teamCode)
        || (selectedDivisions.length != 0 && selectedDivisions.length != Object.values(core.Division).length)
        || (selectedStatuses.length != 0 && selectedStatuses.length != Object.values(core.AttendanceStatus).length)
        || (selectedInspectionFilters.length != 0 && selectedInspectionFilters.length != Object.values(core.InspectionStatus).length);
    core.statusElement.textContent = `${filteredActiveTeams.size} / ${totalTeamCount.textContent} shown${isFiltered ? " · filtered" : ""}`;
    core.results.replaceChildren();

    if (!filteredTeams.size) {
        core.results.append(core.emptyTemplate.content.cloneNode(true));
        updateStickyOffsets();
        return;
    }

    const groups = filtered.reduce<Record<string, core.RecordEntry[]>>((teams, record) => {
        const groupKey = `${record.teamCode}|${record.division}`;
        if (!filteredTeams.has(record.teamCode)) return teams;
        (teams[groupKey] ||= []).push(record);
        return teams;
    }, {});
    const organisationGroups = Object.entries(groups).reduce<Record<string, [string, core.RecordEntry[]][]>>((organisations, teamGroup) => {
        const organisation = teamGroup[1][0].organisation;
        (organisations[organisation] ||= []).push(teamGroup);
        return organisations;
    }, {});
    Object.entries(organisationGroups)
        .sort(([, teamsA], [, teamsB]) => {
            const firstTeamA = teamsA.map(([team]) => team).sort()[0];
            const firstTeamB = teamsB.map(([team]) => team).sort()[0];
            return firstTeamA.localeCompare(firstTeamB);
        })
        .forEach(([organisation, teams]) => {
            const organisationGroup = core.organisationTemplate.content.firstElementChild!.cloneNode(true) as HTMLElement;
            highlightText(core.child<HTMLElement>(organisationGroup, ".organisation-name"), organisation, query);
            const activeOrganisationTeams = teams.filter(([, records]) =>
                getActiveStudents(core.state.eventId, records, core.state.removedStudents).length > 0
            );
            core.child<HTMLElement>(organisationGroup, ".organisation-total").textContent = `${activeOrganisationTeams.length} ${activeOrganisationTeams.length === 1 ? "team" : "teams"}`;
            const organisationTallies = core.child<HTMLElement>(organisationGroup, ".organisation-tallies");
            const organisationStatusCounts = { unprocessed: 0, present: 0, absent: 0, flagged: 0 };
            teams.forEach(([groupKey]) => {
                const [team, division] = groupKey.split("|");
                const teamRecords = core.state.records.filter((record) => record.teamCode === team && record.division === division);
                getTeamStatusFlags(teamRecords).forEach((status) => {
                    organisationStatusCounts[status] += 1;
                });
            });
            appendHeadingTally(organisationTallies, core.AttendanceStatus.UNPROCESSED, organisationStatusCounts.unprocessed, `${core.AttendanceStatus.UNPROCESSED} teams`, "question_mark");
            appendHeadingTally(organisationTallies, core.AttendanceStatus.PRESENT, organisationStatusCounts.present, `${core.AttendanceStatus.PRESENT} teams`, "check");
            appendHeadingTally(organisationTallies, core.AttendanceStatus.ABSENT, organisationStatusCounts.absent, `${core.AttendanceStatus.ABSENT} teams`, "close");
            appendHeadingTally(organisationTallies, core.AttendanceStatus.FLAGGED, organisationStatusCounts.flagged, `${core.AttendanceStatus.FLAGGED} teams`, "flag");
            const inspectedTeamCount = teams.filter(([groupKey]) => {
                const [team, division] = groupKey.split("|");
                return core.isTeamInspected(team, division as core.Division);
            }).length;
            appendHeadingTally(organisationTallies, core.InspectionStatus.INSPECTED, inspectedTeamCount, `${core.InspectionStatus.INSPECTED} teams`, "fact_check");
            const partiallyInspectedTeamCount = teams.filter(([groupKey]) => {
                const [team, division] = groupKey.split("|");
                return core.getTeamInspectionStatus(team, division as core.Division) === core.InspectionStatus.PARTIALLY_INSPECTED;
            }).length;
            appendHeadingTally(organisationTallies, core.InspectionStatus.PARTIALLY_INSPECTED, partiallyInspectedTeamCount, "partially inspected teams", "stroke_partial");
            organisationGroup.style.setProperty("--inspection-percentage", `${teams.length ? inspectedTeamCount / teams.length * 100 : 0}%`);
            const organisationTeams = core.child<HTMLElement>(organisationGroup, ".organisation-teams");

            teams.sort(([a], [b]) => a.localeCompare(b)).forEach(([groupKey, records]) => {
                const [team, division] = groupKey.split("|");
                const group = core.teamTemplate.content.firstElementChild!.cloneNode(true) as HTMLElement;
                const teamRecords = core.state.records.filter((record) => record.teamCode === team && record.division === division);
                group.style.setProperty("--team-gradient", getTeamGradient(teamRecords));
                highlightText(core.child<HTMLElement>(group, ".team-code"), `${team} · ${division}`, query);
                const activeTeamRecords = getActiveStudents(core.state.eventId, teamRecords, core.state.removedStudents);
                const activeTeamStatusCounts = { unprocessed: 0, present: 0, absent: 0, flagged: 0 };
                activeTeamRecords.forEach((record) => {
                    activeTeamStatusCounts[core.getAttendanceStatus(record)] += 1;
                });
                const visibleActiveRecords = getActiveStudents(core.state.eventId, records, core.state.removedStudents);
                core.child<HTMLElement>(group, ".team-total").textContent =
                    `${visibleActiveRecords.length} ${visibleActiveRecords.length === 1 ? "person" : "people"}`;
                configureTeamNotes(group, team, division as core.Division);
                const inspectionStatus = core.getTeamInspectionStatus(team, division as core.Division);
                group.classList.toggle("inspected", inspectionStatus === core.InspectionStatus.INSPECTED);
                group.classList.toggle("partially-inspected", inspectionStatus === core.InspectionStatus.PARTIALLY_INSPECTED);
                const inspectionButton = core.child<HTMLButtonElement>(group, "[data-team-inspection]");
                inspectionButton.dataset.team = team;
                inspectionButton.dataset.division = division;
                inspectionButton.dataset.inspectionStatus = inspectionStatus;
                inspectionButton.setAttribute("aria-pressed", String(inspectionStatus !== core.InspectionStatus.NOT_INSPECTED));
                inspectionButton.title = inspectionStatus === core.InspectionStatus.INSPECTED
                    ? "Mark team as partially inspected"
                    : inspectionStatus === core.InspectionStatus.PARTIALLY_INSPECTED
                        ? "Mark team as not inspected"
                        : "Mark team as passed inspection";
                inspectionButton.setAttribute("aria-label", inspectionButton.title);
                core.child<HTMLElement>(inspectionButton, ".material-symbols-outlined").textContent = inspectionStatus === core.InspectionStatus.INSPECTED
                    ? "fact_check"
                    : inspectionStatus === core.InspectionStatus.PARTIALLY_INSPECTED
                        ? "stroke_partial"
                        : "cancel_presentation";
                group.querySelectorAll<HTMLButtonElement>("[data-team-status]").forEach((button) => {
                    button.dataset.team = team;
                    button.dataset.division = division;
                    const status = button.dataset.teamStatus as core.AttendanceStatus;
                    const badge = core.child<HTMLElement>(button, ".team-tally-badge");
                    badge.textContent = String(activeTeamStatusCounts[status]);
                });
                const teamHeading = core.child<HTMLElement>(group, ".team-heading");
                const members = core.child<HTMLElement>(group, ".team-members");
                const membersContent = core.child<HTMLElement>(group, ".team-members-content");
                const groupId = `${team}-${division}`;
                group.dataset.teamKey = groupKey;
                teamHeading.setAttribute("aria-controls", `team-members-${groupId}`);
                members.id = `team-members-${groupId}`;
                const nameMatchesQuery = Boolean(query) && records.some((record) => record.name.toLowerCase().includes(query));
                const isExpanded = core.expandedTeams.has(groupKey) || nameMatchesQuery;
                group.classList.toggle("collapsed", !isExpanded);
                teamHeading.setAttribute("aria-expanded", String(isExpanded));
                teamHeading.addEventListener("click", (event) => {
                    if ((event.target as Element).closest("[data-team-status], [data-team-inspection], [data-team-note]")) return;
                    setTeamExpanded(group, group.classList.contains("collapsed"));
                    updateToggleTeamsButton();
                });
                teamHeading.addEventListener("keydown", (event) => {
                    if ((event.target as Element).closest("[data-team-status], [data-team-inspection], [data-team-note]")) return;
                    if (event.key !== "Enter" && event.key !== " ") return;
                    event.preventDefault();
                    teamHeading.click();
                });

                records.forEach((record) => {
                    const person = core.personTemplate.content.firstElementChild!.cloneNode(true) as HTMLElement;
                    const currentStatus = core.getAttendanceStatus(record);
                    person.classList.add(currentStatus);
                    const removed = core.isStudentRemoved(record);
                    person.classList.toggle("removed", removed);
                    const imageFrame = core.child<HTMLElement>(person, ".person-image-frame");
                    const image = core.child<HTMLImageElement>(imageFrame, ".person-image");
                    const imagePlaceholder = core.child<HTMLElement>(imageFrame, ".person-image-placeholder");
                    image.hidden = !record.image;
                    imagePlaceholder.hidden = Boolean(record.image);
                    if (record.image) {
                        const imageUrl = `${getAssetPaths(core.state.eventId).images}${encodeURIComponent(record.image)}`;
                        const displayImageUrl = core.preloadedImages.get(imageUrl) || imageUrl;
                        imageFrame.style.setProperty("--person-image-url", `url("${displayImageUrl}")`);
                        image.src = displayImageUrl;
                        image.alt = display(record.name);
                    }
                    person.dataset.teamCode = record.teamCode;
                    person.dataset.division = record.division;
                    person.dataset.personName = record.name;
                    highlightText(person.querySelector(".person-name")!, record.name, query);
                    core.child<HTMLElement>(person, ".person-meta").textContent = display(record.school);
                    const studentWarnings = getStudentWarnings(record);
                    const warningContainer = core.child<HTMLElement>(person, ".person-warnings");
                    const warnings: Array<{
                        key: Exclude<keyof typeof studentWarnings, "duplicateTeamCode">;
                        label: string;
                        description: string;
                    }> = [
                            { key: "overage", label: "Overage", description: "Outside the division age range" },
                            { key: "studentProofMissing", label: "Student proof missing", description: "Student proof has not been submitted" },
                            { key: "consentFormMissing", label: "Consent form missing", description: "Consent form has not been submitted" },
                            { key: "imageMissing", label: "Image missing", description: "No student image is available" },
                        ];
                    warningContainer.replaceChildren(...warnings
                        .filter(({ key }) => studentWarnings[key])
                        .map(({ label, description }) => createWarningBadge(label, description)),
                        ...(studentWarnings.duplicateTeamCode
                            ? [createWarningBadge(
                                `Duplicated · Team ${studentWarnings.duplicateTeamCode}`,
                                `Duplicated registration associated with team ${studentWarnings.duplicateTeamCode}`,
                            )]
                            : []));
                    warningContainer.hidden = !warningContainer.childElementCount;
                    const studentNote = core.getStudentNote(record);
                    const noteControl = core.child<HTMLButtonElement>(person, "[data-student-note]");
                    noteControl.classList.toggle("has-note", Boolean(studentNote));
                    const studentNoteElement = noteControl.querySelector<HTMLElement>(".person-note");
                    if (studentNote) {
                        const notePreview = studentNoteElement || document.createElement("span");
                        notePreview.className = "person-note";
                        notePreview.textContent = studentNote;
                        notePreview.title = studentNote;
                        notePreview.hidden = false;
                        if (!studentNoteElement) noteControl.append(notePreview);
                    } else {
                        studentNoteElement?.remove();
                    }
                    noteControl.dataset.team = record.teamCode;
                    noteControl.dataset.division = record.division;
                    noteControl.dataset.studentName = record.name;
                    noteControl.setAttribute("aria-label", studentNote
                        ? `Edit notes for ${record.name}`
                        : `Add notes for ${record.name}`);
                    noteControl.title = studentNote ? "Edit student notes" : "Add student notes";
                    const actions = core.child<HTMLElement>(person, ".person-actions");
                    core.child<HTMLElement>(actions, ".status-placeholder").replaceWith(createStatusButtons(record, currentStatus));
                    const removeButton = core.child<HTMLButtonElement>(person, "[data-remove-student]");
                    core.child<HTMLElement>(removeButton, ".person-removed-label").hidden = !removed;
                    removeButton.dataset.team = record.teamCode;
                    removeButton.dataset.division = record.division;
                    removeButton.dataset.studentName = record.name;
                    removeButton.setAttribute("aria-label", removed ? `Restore ${record.name}` : `Mark ${record.name} as removed`);
                    removeButton.title = removed ? "Restore student" : "Mark as removed";
                    core.child<HTMLElement>(removeButton, ".material-symbols-outlined").textContent =
                        removed ? "person_add" : "person_remove";
                    actions.classList.toggle("student-removed", removed);
                    actions.querySelectorAll<HTMLButtonElement>("[data-status]").forEach((button) => {
                        button.disabled = removed;
                    });
                    membersContent.append(person);
                });
                organisationTeams.append(group);
            });
            core.results.append(organisationGroup);
            organisationGroup.querySelectorAll<HTMLElement>(".team-group").forEach((group) => {
                if (group.classList.contains("collapsed")) return;
                const members = core.child<HTMLElement>(group, ".team-members");
                members.style.transition = "none";
                members.style.maxHeight = `${members.scrollHeight}px`;
                void members.offsetHeight;
                requestAnimationFrame(() => { members.style.transition = ""; });
            });
        });
    updateToggleTeamsButton();
    updateAbsoluteTeamGradients();
    updateStickyOffsets();
}

export function renderPreservingScroll(scrollPosition: number = window.scrollY): void {
    render();
    requestAnimationFrame(() => {
        window.scrollTo({ top: scrollPosition, left: 0, behavior: "instant" });
    });
}

function populateTeams() {
    core.teamFilter.replaceChildren(new Option("All teams", ""));
    [...new Set((core.state.accessLevel === "permissive"
        ? core.state.teams.map((team) => team.teamCode)
        : core.state.records.map((record) => record.teamCode)).filter(Boolean))]
        .sort()
        .forEach((team) => {
            const option = core.teamOptionTemplate.content.firstElementChild!.cloneNode(true) as HTMLOptionElement;
            option.value = team;
            option.textContent = team;
            core.teamFilter.append(option);
        });
}

function populateEvents() {
    core.eventFilter.replaceChildren(new Option("Select event...", ""));
    core.events.forEach((event) => {
        core.eventFilter.append(new Option(event.label, event.id));
    });
    core.eventFilter.value = core.state.eventId;
}

async function loadEvents() {
    const response = await fetchWithRetry("data/dataList.json");
    const packedEventData = await response.json() as PackedEventData[];
    if (!Array.isArray(packedEventData) || !packedEventData.length) {
        throw new Error("No packed events were found.");
    }
    packedEvents.clear();
    packedEventData.forEach((event) => packedEvents.set(event.dirName, event));
    core.setEvents(packedEventData.map((event) => ({
        id: event.dirName,
        label: event.eventName,
    })));

    core.state.eventId = "";
}

function clearEventFilters() {
    core.searchInput.value = "";
    core.teamFilter.value = "";
    core.divisionFilter.querySelectorAll<HTMLInputElement>("input").forEach((input) => { input.checked = false; });
    core.statusFilter.querySelectorAll<HTMLInputElement>("input").forEach((input) => { input.checked = false; });
    core.inspectionFilter.querySelectorAll<HTMLInputElement>("input").forEach((input) => { input.checked = false; });
    core.state.query = "";
    core.state.teamCode = "";
    core.state.statusFilters = [];
    core.state.inspectionFilters = [];
    core.expandedTeams.clear();
}

export async function switchEvent(eventId: string) {
    if (eventId && !core.events.some((event) => event.id === eventId)) return;
    confidentialRetryUsed = false;
    remoteDowngradeRequiresReauth = false;
    core.state.eventId = eventId;
    core.state.accessLevel = null;
    core.state.liveSyncProofKey = null;
    core.state.liveSyncProofRequired = false;
    core.state.liveSyncDeferredKey = null;
    core.state.records = [];
    core.state.teams = [];
    updateAccessControls();
    broadcastLiveSyncState();
    if (eventId) {
        core.eventFilter.querySelector('option[value=""]')?.remove();
    }
    clearEventFilters();
    core.results.replaceChildren();
    core.error.hidden = true;
    if (!eventId) {
        populateTeams();
        populateEvents();
        core.eventFilter.value = "";
        core.statusElement.textContent = "Select an event to load records";
        render();
        return;
    }
    core.statusElement.textContent = "Loading event records...";
    try {
        await loadEventData();
        if (core.state.accessLevel === "confidential") await reconcileDeferredLiveSync(eventId);
        broadcastLiveSyncState();
        populateTeams();
        core.statusElement.textContent = core.state.accessLevel === "permissive"
            ? `${core.state.teams.length} teams available for inspection`
            : `${core.state.records.length} total entries`;
        render();
    } catch (loadError) {
        core.state.accessLevel = null;
        core.state.liveSyncProofKey = null;
        core.state.liveSyncProofRequired = false;
        core.state.liveSyncDeferredKey = null;
        core.state.records = [];
        core.state.teams = [];
        updateAccessControls();
        broadcastLiveSyncState();
        populateTeams();
        render();
        core.loadingProgress.hidden = true;
        if (loadError instanceof PasswordCancelledError) {
            await switchEvent("");
        } else if (loadError instanceof WrongPasswordError) {
            core.showPasswordErrorPopup(loadError.message);
        } else {
            core.showErrorPopup(`Unable to load event records: ${loadError instanceof Error ? loadError.message : String(loadError)}`);
        }
        core.statusElement.textContent = "Unable to load event records";
    }
}

function downgradeToPermissive(remote: boolean = false): void {
    if (!core.state.eventId || core.state.accessLevel !== "confidential") return;
    if (!remote) remoteDowngradeRequiresReauth = false;
    const teams = new Map<string, core.InspectionTeam>();
    core.state.records.forEach((record) => {
        const team = {
            teamCode: record.teamCode,
            division: record.division,
            organisation: record.organisation,
        };
        teams.set(`${team.teamCode}|${team.division}|${team.organisation}`, team);
    });
    const imagePrefix = `${getAssetPaths(core.state.eventId).images}`;
    core.preloadedImages.forEach((url, key) => {
        if (!key.startsWith(imagePrefix)) return;
        URL.revokeObjectURL(url);
        core.preloadedImages.delete(key);
    });
    core.state.teams = [...teams.values()];
    core.state.records = [];
    core.state.accessLevel = "permissive";
    core.state.liveSyncProofKey = null;
    core.state.liveSyncProofRequired = false;
    core.state.liveSyncDeferredKey = null;
    confidentialRetryUsed = false;
    updateAccessControls();
    populateTeams();
    core.statusElement.textContent = `${core.state.teams.length} teams available for inspection`;
    render();
    broadcastLiveSyncState();
}

export function applyRemotePermissiveDowngrade(): boolean {
    const alreadyForced = remoteDowngradeRequiresReauth;
    remoteDowngradeRequiresReauth = true;
    downgradeToPermissive(true);
    updateAccessControls();
    return !alreadyForced;
}

export async function retryConfidentialAccess(): Promise<void> {
    if (!core.state.eventId) return;
    if (core.state.accessLevel === "confidential") {
        const confirmed = await core.confirmPopup(
            "Permissive mode hides student information, but saved attendance statuses and student names in this device's changelog will remain stored locally. Continue?",
            { title: "Switch to permissive mode?", confirmLabel: "Switch" },
        );
        if (!confirmed) return;
        downgradeToPermissive();
        return;
    }
    if (core.state.accessLevel !== "permissive" || confidentialRetryUsed || isChangingAccess) return;
    const inspectionTeams = core.state.teams;
    isChangingAccess = true;
    updateAccessControls();
    try {
        await loadEventData("confidential");
        await reconcileDeferredLiveSync(core.state.eventId);
        confidentialRetryUsed = true;
        remoteDowngradeRequiresReauth = false;
        updateAccessControls();
        broadcastLiveSyncState();
        populateTeams();
        core.statusElement.textContent = `${core.state.records.length} total entries`;
        render();
    } catch (loadError) {
        if (loadError instanceof PasswordCancelledError) return;
        core.state.accessLevel = "permissive";
        core.state.records = [];
        core.state.teams = inspectionTeams;
        core.state.liveSyncDeferredKey = null;
        updateAccessControls();
        broadcastLiveSyncState();
        populateTeams();
        render();
        core.loadingProgress.hidden = true;
        if (loadError instanceof WrongPasswordError) {
            core.showErrorPopup("The confidential password is incorrect. You can continue in permissive mode.");
        } else {
            core.showErrorPopup(`Unable to unlock confidential access: ${loadError instanceof Error ? loadError.message : String(loadError)}`);
        }
    } finally {
        isChangingAccess = false;
        updateAccessControls();
    }
}

export async function retryCurrentEventPassword(): Promise<void> {
    const eventId = core.state.eventId;
    if (!eventId) return;
    await switchEvent(eventId);
}

export async function cancelCurrentEventPassword(): Promise<void> {
    core.errorDialog.close();
    await switchEvent("");
}

core.setRenderPreservingScrollCallback(renderPreservingScroll);


export function initApp(): void {
    core.statusElement.textContent = "Loading core.events...";
    void loadEvents()
        .then(() => {
            populateEvents();
            return switchEvent(core.state.eventId);
        })
        .catch((loadError) => {
            core.showErrorPopup(`Unable to load core.events: ${loadError instanceof Error ? loadError.message : String(loadError)}`);
            core.statusElement.textContent = "Unable to load core.events";
        });
}
