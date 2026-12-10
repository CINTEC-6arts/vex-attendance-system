import { expect, test } from "bun:test";
import { getStudentWarnings } from "./studentWarnings";

test("false flags warn for ineligibility and missing submissions", () => {
    expect(getStudentWarnings({
        eligibleForDivision: "false",
        submittedStudentProof: "false",
        submittedConsentForm: "false",
    })).toEqual({
        ineligible: true,
        studentProofMissing: true,
        consentFormMissing: true,
    });
});

test("true flags produce no warnings", () => {
    expect(getStudentWarnings({
        eligibleForDivision: "true",
        submittedStudentProof: "true",
        submittedConsentForm: "true",
    })).toEqual({
        ineligible: false,
        studentProofMissing: false,
        consentFormMissing: false,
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
