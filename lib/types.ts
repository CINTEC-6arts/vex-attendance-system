export type UnpackedEventData = {
    eventName: string;
    dirName: string;
    developmentOnly?: boolean;
    confidentialPassword: string | null;
    permissivePassword: string | null;
};
export type PasswordVerifier = {
    algorithm: "argon2d";
    memoryKiB: number;
    iterations: number;
    parallelism: number;
    salt: string;
    iv: string;
    ciphertext: string;
};
export type AccessTier = "confidential" | "permissive";
export type PackedEventArchive = {
    artifactPath: string;
    isEncrypted: boolean;
    SHA256: string;
    size: number;
    passwordVerifier?: PasswordVerifier;
};
export type PackedEventData = {
    eventName: string;
    dirName: string;
    access: {
        confidential: PackedEventArchive;
        permissive: PackedEventArchive | null;
    };
};