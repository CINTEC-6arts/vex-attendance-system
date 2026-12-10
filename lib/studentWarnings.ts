export type StudentSubmissionFields = {
    withinDivisionAgeRange: string;
    submittedStudentProof: string;
    submittedConsentForm: string;
};

export type StudentWarnings = {
    overage: boolean;
    studentProofMissing: boolean;
    consentFormMissing: boolean;
};

function parseBooleanFlag(value: string | undefined): boolean | null {
    if (value === undefined || !value.trim()) return null;
    const normalised = value.trim().toLowerCase();
    if (["true", "1", "yes", "y"].includes(normalised)) return true;
    if (["false", "0", "no", "n"].includes(normalised)) return false;
    return null;
}

export function getStudentWarnings(fields: StudentSubmissionFields): StudentWarnings {
    const withinDivisionAgeRange = parseBooleanFlag(fields.withinDivisionAgeRange);
    return {
        overage: withinDivisionAgeRange === false,
        studentProofMissing: parseBooleanFlag(fields.submittedStudentProof) !== true,
        consentFormMissing: parseBooleanFlag(fields.submittedConsentForm) !== true,
    };
}
