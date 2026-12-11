export type StudentIdentity = {
    teamCode: string;
    division: string;
    name: string;
};

export function removedStudentKey(eventId: string, student: StudentIdentity): string {
    return JSON.stringify([eventId, student.teamCode, student.division, student.name]);
}

export function getActiveStudents<T extends StudentIdentity>(
    eventId: string,
    students: T[],
    removedStudents: Record<string, boolean>,
): T[] {
    return students.filter((student) => !removedStudents[removedStudentKey(eventId, student)]);
}
