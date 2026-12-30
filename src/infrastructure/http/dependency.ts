import { busy } from "./admission";

export class DependencyGuard {
    private failures = 0;
    private nextProbe = 0;
    private probing = false;
    private active = 0;
    constructor(
        private readonly max: number,
        private readonly threshold = 5,
        private readonly cooldown = 10_000,
    ) {}

    async run<T>(action: () => Promise<T>, transient: (error: unknown) => boolean) {
        const probe = this.nextProbe > 0;
        if (this.active >= this.max || this.probing || Date.now() < this.nextProbe) {
            throw busy();
        }
        if (probe) {
            this.probing = true;
        }
        this.active++;
        try {
            const result = await action();
            if (probe || !this.nextProbe) {
                this.failures = 0;
                this.nextProbe = 0;
            }
            return result;
        } catch (error) {
            if (transient(error)) {
                if (++this.failures >= this.threshold) {
                    this.nextProbe = Date.now() + this.cooldown;
                }
            } else if (probe) {
                this.failures = 0;
                this.nextProbe = 0;
            }
            throw error;
        } finally {
            this.active--;
            if (probe) {
                this.probing = false;
            }
        }
    }
}
