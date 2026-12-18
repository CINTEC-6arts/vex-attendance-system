import { expect, test } from "bun:test";
import { getStudentWarnings } from "../lib/studentWarnings";

test("false flags warn for overage and missing submissions", () => {
    expect(getStudentWarnings({
        withinDivisionAgeRange: "false",
        submittedStudentProof: "false",
        submittedConsentForm: "false",
        image: "",
        duplicatedIn: "40200B",
    })).toEqual({
        overage: true,
        studentProofMissing: true,
        consentFormMissing: true,
        imageMissing: true,
        duplicateTeamCode: "40200B",
    });
});

test("true flags produce no warnings", () => {
    expect(getStudentWarnings({
        withinDivisionAgeRange: "true",
        submittedStudentProof: "true",
        submittedConsentForm: "true",
        image: "student.png",
        duplicatedIn: "",
    })).toEqual({
        overage: false,
        studentProofMissing: false,
        consentFormMissing: false,
        imageMissing: false,
        duplicateTeamCode: null,
    });
});

test("blank age-range value is unknown, while blank submission fields are missing", () => {
    expect(getStudentWarnings({
        withinDivisionAgeRange: " ",
        submittedStudentProof: "",
        submittedConsentForm: "",
        image: " ",
        duplicatedIn: " ",
    })).toEqual({
        overage: false,
        studentProofMissing: true,
        consentFormMissing: true,
        imageMissing: true,
        duplicateTeamCode: null,
    });
});
