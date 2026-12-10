export type StudentSubmissionFields = {
    eligibleForDivision?: string;
    submittedStudentProof?: string;
    submittedConsentForm?: string;
};

export type StudentWarnings = {
    ineligible: boolean;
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
    const eligibility = parseBooleanFlag(fields.eligibleForDivision);
    return {
        ineligible: eligibility === false,
        studentProofMissing: fields.submittedStudentProof !== undefined
            && parseBooleanFlag(fields.submittedStudentProof) !== true,
        consentFormMissing: fields.submittedConsentForm !== undefined
            && parseBooleanFlag(fields.submittedConsentForm) !== true,
    };
}
