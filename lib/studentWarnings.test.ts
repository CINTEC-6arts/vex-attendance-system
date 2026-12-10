import { expect, test } from "bun:test";
import { getStudentWarnings } from "./studentWarnings";

test("student warnings detect ineligibility and missing submissions", () => {
    expect(getStudentWarnings({
        eligibleForDivision: "false",
        submittedStudentProof: "yes",
        submittedConsentForm: "0",
    })).toEqual({
        ineligible: true,
        studentProofMissing: false,
        consentFormMissing: true,
    });
});

test("empty eligibility is unknown, while empty submission fields are missing", () => {
    expect(getStudentWarnings({
        eligibleForDivision: " ",
        submittedStudentProof: "",
        submittedConsentForm: "",
    })).toEqual({
        ineligible: false,
        studentProofMissing: true,
        consentFormMissing: true,
    });
});

test("legacy data without submission fields does not produce warnings", () => {
    expect(getStudentWarnings({})).toEqual({
        ineligible: false,
        studentProofMissing: false,
        consentFormMissing: false,
    });
});
