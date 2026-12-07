export declare class SDKError extends Error {
    readonly code: string;
    readonly status?: number;
    readonly details?: unknown;
    constructor(code: string, message: string, status?: number, details?: unknown);
}
//# sourceMappingURL=errors.d.ts.map