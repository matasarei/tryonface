// One Euro filter (Casiez, Roussel, Vogel, CHI 2012): a low-pass filter whose
// cut-off rises with speed. It removes jitter when the head is still and adds
// little delay when it moves fast, unlike a fixed moving average.

function smoothingFactor(cutoffHz, dtSeconds) {
    const tau = 1 / (2 * Math.PI * cutoffHz);
    return 1 / (1 + tau / dtSeconds);
}

export class OneEuroFilter {
    /**
     * @param {object} options
     * @param {number} options.minCutoff  cut-off in Hz when still (lower: smoother)
     * @param {number} options.beta       how fast the cut-off rises with speed (higher: less lag)
     * @param {number} options.dCutoff    cut-off in Hz for the speed estimate
     */
    constructor({ minCutoff = 1, beta = 0, dCutoff = 1 } = {}) {
        this.minCutoff = minCutoff;
        this.beta = beta;
        this.dCutoff = dCutoff;
        this.reset();
    }

    reset() {
        this.lastTime = null;
        this.lastValue = 0;
        this.lastSpeed = 0;
    }

    /** Filter a value taken at timeMs (milliseconds, increasing). */
    filter(value, timeMs) {
        if (this.lastTime === null || !(timeMs > this.lastTime)) {
            const first = this.lastTime === null;
            this.lastTime = first ? timeMs : this.lastTime;
            if (first) {
                this.lastValue = value;
            }
            return this.lastValue;
        }
        const dt = (timeMs - this.lastTime) / 1000;
        const speed = (value - this.lastValue) / dt;
        const aSpeed = smoothingFactor(this.dCutoff, dt);
        this.lastSpeed = this.lastSpeed + aSpeed * (speed - this.lastSpeed);
        const cutoff = this.minCutoff + this.beta * Math.abs(this.lastSpeed);
        const a = smoothingFactor(cutoff, dt);
        this.lastValue = this.lastValue + a * (value - this.lastValue);
        this.lastTime = timeMs;
        return this.lastValue;
    }
}

/** A set of named One Euro filters, one per number. */
export class FilterBank {
    constructor(settings) {
        this.filters = {};
        for (const [name, options] of Object.entries(settings)) {
            this.filters[name] = new OneEuroFilter(options);
        }
    }

    reset() {
        Object.values(this.filters).forEach((f) => f.reset());
    }

    filter(values, timeMs) {
        const out = {};
        for (const [name, value] of Object.entries(values)) {
            const f = this.filters[name];
            out[name] = f ? f.filter(value, timeMs) : value;
        }
        return out;
    }
}
