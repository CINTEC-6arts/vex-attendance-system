import * as app from "#src/app";
import { createChangelogCsv } from "#lib/changelog";
import { zipSync } from "fflate";
import * as core from "#src/core";

const currentDateTimeFormatter = new Intl.DateTimeFormat("en-GB", {
    day: "2-digit",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
});

function updateCurrentDateTime(): void {
    const now = new Date();
    core.currentDateTime.dateTime = now.toISOString();
    core.currentDateTime.textContent = currentDateTimeFormatter.format(now);
}

updateCurrentDateTime();
window.setInterval(updateCurrentDateTime, 1000);

function requestNoteText(title: string, initialValue: string): Promise<string | null> {
    core.noteDialogTitle.textContent = title;
    core.noteInput.value = initialValue;
    core.noteDialog.showModal();
    core.noteInput.focus();

    return new Promise((resolve) => {
        let settled = false;
        const finish = (note: string | null): void => {
            if (settled) return;
            settled = true;
            core.noteDialog.close();
            core.noteForm.removeEventListener("submit", onSubmit);
            core.cancelNoteButton.removeEventListener("click", onCancel);
            core.closeNoteButton.removeEventListener("click", onCancel);
            core.noteDialog.removeEventListener("cancel", onDialogCancel);
            core.noteInput.removeEventListener("keydown", onNoteKeyDown);
            resolve(note);
        };
        const onSubmit = (event: SubmitEvent): void => {
            event.preventDefault();
            finish(core.noteInput.value.trim());
        };
        const onCancel = (): void => finish(null);
        const onDialogCancel = (event: Event): void => {
            event.preventDefault();
            onCancel();
        };
        const onNoteKeyDown = (event: KeyboardEvent): void => {
            if (event.key !== "Enter" || event.shiftKey || event.isComposing) return;
            event.preventDefault();
            core.noteForm.requestSubmit();
        };

        core.noteForm.addEventListener("submit", onSubmit);
        core.cancelNoteButton.addEventListener("click", onCancel);
        core.closeNoteButton.addEventListener("click", onCancel);
        core.noteDialog.addEventListener("cancel", onDialogCancel);
        core.noteInput.addEventListener("keydown", onNoteKeyDown);
    });
}

core.searchInput.addEventListener("input", (event) => {
    core.state.query = (event.target as HTMLInputElement).value.trim();
    core.renderPreservingScrollCallback();
});

core.eventFilter.addEventListener("change", async (event) => {
    const nextEventId = (event.target as HTMLSelectElement).value;
    if (!nextEventId) {
        core.eventFilter.value = core.state.eventId;
        return;
    }
    if (nextEventId === core.state.eventId) return;
    const nextEvent = core.events.find((item) => item.id === nextEventId);
    const nextEventLabel = nextEvent?.label || "Select event...";
    if (core.state.eventId) {
        const confirmed = await core.confirmPopup(
            `Switch to ${nextEventLabel}? Attendance is tracked separately for each event.`,
            { title: "Switch event?", confirmLabel: "Switch" },
        );
        if (!confirmed) {
            core.eventFilter.value = core.state.eventId;
            return;
        }
    }
    void app.switchEvent(nextEventId);
});

core.clearButton.addEventListener("click", () => {
    core.searchInput.value = "";
    core.state.query = "";
    core.searchInput.focus();
    core.renderPreservingScrollCallback();
});

core.teamFilter.addEventListener("change", (event) => {
    core.state.teamCode = (event.target as HTMLSelectElement).value;
    core.renderPreservingScrollCallback();
});

core.statusFilter.addEventListener("change", () => {
    core.state.statusFilters = [...core.statusFilter.querySelectorAll<HTMLInputElement>("input:checked")]
        .map((input) => input.value as core.AttendanceStatus);
    core.renderPreservingScrollCallback();
});

core.statusModeToggle.addEventListener("click", () => {
    core.state.statusFilterMode = core.state.statusFilterMode === "student" ? "team" : "student";
    const teamMode = core.state.statusFilterMode === "team";
    core.statusModeToggle.setAttribute("aria-pressed", String(teamMode));
    core.statusModeToggle.setAttribute("aria-label", teamMode ? "Switch to student status filter" : "Switch to team status filter");
    core.statusModeToggle.title = teamMode ? "Switch to student status filter" : "Switch to team status filter";
    core.statusFilterLabel.textContent = teamMode ? "Team Status" : "Student Status";
    const modeIcon = core.child<HTMLElement>(core.statusModeToggle, ".material-symbols-outlined");
    modeIcon.textContent = teamMode ? "groups" : "person";
    core.renderPreservingScrollCallback();
});

core.inspectionFilter.addEventListener("change", () => {
    core.state.inspectionFilters = [...core.inspectionFilter.querySelectorAll<HTMLInputElement>("input:checked")]
        .map((input) => input.value as core.InspectionStatus);
    core.renderPreservingScrollCallback();
});

core.divisionFilter.addEventListener("change", () => {
    core.renderPreservingScrollCallback();
});

core.clearFiltersButton.addEventListener("click", () => {
    core.searchInput.value = "";
    core.teamFilter.value = "";
    core.divisionFilter.querySelectorAll<HTMLInputElement>("input").forEach((input) => { input.checked = false; });
    core.statusFilter.querySelectorAll<HTMLInputElement>("input").forEach((input) => { input.checked = false; });
    core.inspectionFilter.querySelectorAll<HTMLInputElement>("input").forEach((input) => { input.checked = false; });
    core.state.query = "";
    core.state.teamCode = "";
    core.state.statusFilters = [];
    core.state.inspectionFilters = [];
    core.renderPreservingScrollCallback();
});

core.toggleFiltersButton.addEventListener("click", () => {
    const filterControls = core.query<HTMLElement>(".filter-controls");
    const expanded = filterControls.classList.toggle("open");
    core.toggleFiltersButton.setAttribute("aria-expanded", String(expanded));
    core.toggleFiltersButton.setAttribute("aria-label", expanded ? "Hide filters" : "Show filters");
    core.toggleFiltersButton.title = expanded ? "Hide filters" : "Show filters";
    core.toggleFiltersIcon.textContent = expanded ? "filter_alt" : "filter_list";
    app.scheduleLayoutRecalculation();
});

core.toggleTeamsButton.addEventListener("click", () => {
    const groups = [...core.results.querySelectorAll<HTMLElement>(".team-group")];
    if (!groups.length) return;

    const allExpanded = groups.every((group) => !group.classList.contains("collapsed"));
    const toolbarHeight = core.controlToolbar.getBoundingClientRect().height;
    const organisationHeading = core.results.querySelector(".organisation-heading");
    const organisationHeadingHeight = organisationHeading
        ? organisationHeading.getBoundingClientRect().height
        : 42;
    const teamStickyTop = core.controlToolbar.getBoundingClientRect().top
        + toolbarHeight
        + organisationHeadingHeight
        + 10;
    const anchor = groups.find((group) => {
        const rect = group.getBoundingClientRect();
        return rect.top >= teamStickyTop && rect.top < window.innerHeight;
    }) || groups.find((group) => {
        const rect = group.getBoundingClientRect();
        return rect.bottom > teamStickyTop && rect.top < window.innerHeight;
    });
    const anchorOffset = anchor
        ? anchor.getBoundingClientRect().top - teamStickyTop
        : 0;
    const targetExpanded = !allExpanded;

    groups.forEach((group) => { app.setTeamExpanded(group, targetExpanded); });
    app.updateToggleTeamsButton();

    if (!anchor) return;
    const keepAnchor = () => {
        const currentTop = anchor.getBoundingClientRect().top;
        const currentToolbarTop = core.controlToolbar.getBoundingClientRect().top;
        const currentToolbarHeight = core.controlToolbar.getBoundingClientRect().height;
        const currentOrganisationHeading = core.results.querySelector(".organisation-heading");
        const currentOrganisationHeight = currentOrganisationHeading
            ? currentOrganisationHeading.getBoundingClientRect().height
            : organisationHeadingHeight;
        const currentTeamStickyTop = currentToolbarTop
            + currentToolbarHeight
            + currentOrganisationHeight
            + 10;
        const correction = currentTop - currentTeamStickyTop - anchorOffset;
        if (Math.abs(correction) < 0.1) return;
        window.scrollTo({
            top: Math.max(0, window.scrollY + correction),
            left: 0,
            behavior: "auto",
        });
    };
    const start = performance.now();
    const maintainAnchor = (now: number) => {
        keepAnchor();
        if (now - start < core.teamAnimationDuration) {
            requestAnimationFrame(maintainAnchor);
        } else {
            keepAnchor();
        }
    };
    requestAnimationFrame(maintainAnchor);
});

core.results.addEventListener("click", (event) => {
    const noteButton = (event.target as Element).closest<HTMLButtonElement>("[data-student-note], [data-team-note]");
    if (noteButton) {
        const teamCode = noteButton.dataset.team;
        const division = noteButton.dataset.division;
        if (!teamCode || (division !== core.Division.ES && division !== core.Division.MS)) return;
        if (noteButton.hasAttribute("data-team-note")) {
            if (!core.state.accessLevel) return;
            const scrollPosition = window.scrollY;
            void requestNoteText(
                `Team notes · ${teamCode} ${division}`,
                core.getTeamNote(teamCode, division),
            ).then((note) => {
                if (note === null) return;
                core.saveTeamNote(teamCode, division, note);
                app.renderPreservingScroll(scrollPosition);
            });
            return;
        }
        if (core.state.accessLevel !== "confidential") return;
        const studentName = noteButton.dataset.studentName;
        const record = core.state.records.find((item) =>
            item.teamCode === teamCode
            && item.division === division
            && item.name === studentName
        );
        if (!record) return;
        const scrollPosition = window.scrollY;
        void requestNoteText(`Student notes · ${record.name}`, core.getStudentNote(record))
            .then((note) => {
                if (note === null) return;
                core.saveStudentNote(record, note);
                app.renderPreservingScroll(scrollPosition);
            });
        return;
    }

    const removeStudentButton = (event.target as Element).closest<HTMLButtonElement>("[data-remove-student]");
    if (removeStudentButton) {
        if (core.state.accessLevel !== "confidential") return;
        const record = core.state.records.find((item) =>
            item.teamCode === removeStudentButton.dataset.team
            && item.division === removeStudentButton.dataset.division
            && item.name === removeStudentButton.dataset.studentName
        );
        if (!record) return;
        core.setStudentRemoved(record, !core.isStudentRemoved(record));
        core.renderPreservingScrollCallback();
        return;
    }

    const inspectionButton = (event.target as Element).closest<HTMLButtonElement>("[data-team-inspection]");
    if (inspectionButton) {
        if (!core.state.accessLevel) return;
        const team = inspectionButton.dataset.team;
        const division = inspectionButton.dataset.division;
        if (!team || (division !== core.Division.ES && division !== core.Division.MS)) return;
        const currentStatus = core.getTeamInspectionStatus(team, division);
        const nextStatus = currentStatus === core.InspectionStatus.INSPECTED
            ? core.InspectionStatus.PARTIALLY_INSPECTED
            : currentStatus === core.InspectionStatus.PARTIALLY_INSPECTED
                ? core.InspectionStatus.NOT_INSPECTED
                : core.InspectionStatus.INSPECTED;
        core.setInspectionStatus(team, division, nextStatus);
        core.saveInspection();
        core.renderPreservingScrollCallback();
        return;
    }

    const teamButton = (event.target as Element).closest<HTMLButtonElement>("[data-team-status]");
    if (teamButton) {
        if (core.state.accessLevel !== "confidential") return;
        core.state.records
            .filter((record) => record.teamCode === teamButton.dataset.team
                && record.division === teamButton.dataset.division
                && !core.isStudentRemoved(record))
            .forEach((record) => {
                const status = teamButton.dataset.teamStatus;
                if (status && core.isAttendanceStatus(status)) core.setAttendanceStatus(record, status);
            });
        core.saveAttendance();
        core.renderPreservingScrollCallback();
        return;
    }

    const button = (event.target as Element).closest<HTMLButtonElement>("[data-status]");
    if (button) {
        if (core.state.accessLevel !== "confidential") return;
        const attendance = button.dataset.attendance;
        if (!attendance) return;
        const [team, division, name] = attendance.split(":");
        const record = core.state.records.find((item) => item.teamCode === team && item.division === division && item.name === name);
        if (!record || core.isStudentRemoved(record)) return;
        if (!button.dataset.status || !core.isAttendanceStatus(button.dataset.status)) return;
        core.setAttendanceStatus(record, button.dataset.status);
        core.saveAttendance();
        core.renderPreservingScrollCallback();
        return;
    }

    const person = (event.target as Element).closest<HTMLElement>(".person-row");
    if (!person || core.state.accessLevel !== "confidential") return;
    const record = core.state.records.find((item) => item.teamCode === person.dataset.teamCode
        && item.division === person.dataset.division
        && item.name === person.dataset.personName);
    if (!record || core.isStudentRemoved(record)) return;
    const currentStatus = core.getAttendanceStatus(record);
    const nextStatus = core.attendanceStatuses[(core.attendanceStatuses.indexOf(currentStatus) + 1) % core.attendanceStatuses.length];
    core.setAttendanceStatus(record, nextStatus);
    core.saveAttendance();
    core.renderPreservingScrollCallback();
});

core.resetButton.addEventListener("click", async () => {
    if (core.state.accessLevel !== "confidential") return;
    const confirmed = await core.confirmPopup(
        "Delete all saved attendance, inspection data, notes, and removed-student marks for this event? This cannot be undone.",
        { title: "Reset event data?", confirmLabel: "Delete", destructive: true },
    );
    if (!confirmed) return;
    const eventKeyPrefix = `${core.state.eventId}:`;
    core.state.records.forEach((record) => {
        core.setAttendanceStatus(record, core.AttendanceStatus.UNPROCESSED, "reset");
    });
    Object.keys(core.state.attendance)
        .filter((key) => key.startsWith(eventKeyPrefix))
        .forEach((key) => { delete core.state.attendance[key]; });
    const inspectionTeams = new Map<string, { teamCode: string; division: core.Division }>();
    core.state.records.forEach((record) => {
        inspectionTeams.set(`${record.teamCode}|${record.division}`, {
            teamCode: record.teamCode,
            division: record.division,
        });
    });
    Object.keys(core.state.inspection)
        .filter((key) => key.startsWith(eventKeyPrefix))
        .forEach((key) => {
            const remainder = key.slice(eventKeyPrefix.length);
            const lastSeparator = remainder.lastIndexOf(":");
            if (lastSeparator < 0) return;
            const teamCode = remainder.slice(0, lastSeparator);
            const division = remainder.slice(lastSeparator + 1);
            if (division !== core.Division.ES && division !== core.Division.MS) return;
            inspectionTeams.set(`${teamCode}|${division}`, { teamCode, division });
        });
    inspectionTeams.forEach(({ teamCode, division }) => {
        core.setInspectionStatus(teamCode, division, core.InspectionStatus.NOT_INSPECTED, "reset");
    });
    Object.keys(core.state.inspection)
        .filter((key) => key.startsWith(eventKeyPrefix))
        .forEach((key) => { delete core.state.inspection[key]; });
    core.resetEventNotes();
    core.resetEventRemovedStudents();
    core.saveAttendance();
    core.saveInspection();
    app.render();
});

core.retryConfidentialAccessButton.addEventListener("click", () => {
    void app.retryConfidentialAccess();
});

core.exportAttendanceButton.addEventListener("click", () => {
    if (core.state.accessLevel !== "confidential" || !core.state.eventId) return;
    const eventName = core.events.find((event) => event.id === core.state.eventId)?.label || core.state.eventId;
    const escapeCsv = (value: string): string => `"${value.replace(/"/g, '""')}"`;
    const rows = [
        [
            "event",
            "team_code",
            "division",
            "organisation",
            "student_name",
            "school",
            "submitted_student_proof",
            "submitted_consent_form",
            "within_division_age_range",
            "student_note",
            "team_note",
            "attendance_status",
            "inspection_status",
            "removed",
        ],
        ...core.state.records.map((record) => [
            eventName,
            record.teamCode,
            record.division,
            record.organisation,
            record.name,
            record.school,
            record.submittedStudentProof || "",
            record.submittedConsentForm || "",
            record.withinDivisionAgeRange,
            core.getStudentNote(record),
            core.getTeamNote(record.teamCode, record.division),
            core.getAttendanceStatus(record),
            core.getTeamInspectionStatus(record.teamCode, record.division),
            String(core.isStudentRemoved(record)),
        ]),
    ];
    const attendanceCsv = `\uFEFF${rows.map((row) => row.map(escapeCsv).join(",")).join("\r\n")}`;
    const changelog = core.state.changelog.filter((entry) => entry.eventId === core.state.eventId);
    const changelogCsv = createChangelogCsv(changelog, eventName);
    const archive = zipSync({
        "attendance.csv": new TextEncoder().encode(attendanceCsv),
        "changelog.csv": new TextEncoder().encode(changelogCsv),
    });
    const fileName = `${core.state.eventId}-attendance@${new Date().toLocaleString("sv-SE").replace(/-|:/g, "").replace(/\s/g, "-")}.zip`;
    const url = URL.createObjectURL(new Blob([archive], { type: "application/zip" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = fileName;
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 0);
});
