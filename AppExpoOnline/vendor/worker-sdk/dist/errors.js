export class SDKError extends Error {
    code;
    status;
    details;
    constructor(code, message, status, details) {
        super(message);
        this.name = 'SDKError';
        this.code = code;
        this.status = status;
        this.details = details;
    }
}
