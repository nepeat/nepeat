export class ExiflessError extends Error {
    name = 'ExiflessError';
    code;
    constructor(code, message) {
        super(message);
        this.code = code;
    }
}
