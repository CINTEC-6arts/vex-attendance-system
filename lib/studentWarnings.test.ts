import { expect, test } from "bun:test";
import { getStudentWarnings } from "./studentWarnings";

test("false flags warn for overage and missing submissions", () => {
    expect(getStudentWarnings({
        withinDivisionAgeRange: "false",
        submittedStudentProof: "false",
        submittedConsentForm: "false",
    })).toEqual({
        overage: true,
        studentProofMissing: true,
        consentFormMissing: true,
    });
});

test("true flags produce no warnings", () => {
    expect(getStudentWarnings({
        withinDivisionAgeRange: "true",
        submittedStudentProof: "true",
        submittedConsentForm: "true",
    })).toEqual({
        overage: false,
        studentProofMissing: false,
        consentFormMissing: false,
    });
});

test("blank age-range value is unknown, while blank submission fields are missing", () => {
    expect(getStudentWarnings({
        withinDivisionAgeRange: " ",
        submittedStudentProof: "",
        submittedConsentForm: "",
    })).toEqual({
        overage: false,
        studentProofMissing: true,
        consentFormMissing: true,
    });
});
