export class JobError extends Error {
    constructor(
        readonly code: string,
        message: string,
        readonly retryable: boolean,
    ) {
        super(message);
        this.name = "JobError";
    }
}

export class CancelledJobError extends Error {
    constructor() {
        super("任务已取消");
        this.name = "CancelledJobError";
    }
}
