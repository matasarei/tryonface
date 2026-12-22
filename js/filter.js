// One Euro filter (Casiez, Roussel, Vogel, CHI 2012): a low-pass filter whose
// cut-off rises with speed. It removes jitter when the head is still and adds
// little delay when it moves fast, unlike a fixed moving average.

// Settings for the head pose. minCutoff (Hz) sets how smooth a still head
// is; beta sets how fast the filter lets go once the head moves; dCutoff (Hz)
// is how quickly it notices that the head started moving. Positions are in
// video pixels, angles in radians.
//
// Peak delay behind a head that starts turning from rest (30 fps, see
// test/filter.test.mjs), and what is left of random jitter on a still head:
//   angles     38 / 19 / 9 ms at 15 / 60 / 240 deg/s; 0.5 deg jitter -> 0.24 deg
//   positions  38 / 21 / 10 ms at 40 / 170 / 670 px/s; 1 px jitter -> 0.46 px
// The previous settings (angles beta 2, positions beta 0.02, dCutoff 1)
// trailed by 78 / 49 / 28 ms and 59 / 37 / 21 ms, and left 0.17 deg and
// 0.40 px. Turn smoothing off in the debug view to compare with no filter.
export const POSE_SMOOTHING = Object.freeze({
    x: Object.freeze({ minCutoff: 1.5, beta: 0.05, dCutoff: 2 }),
    y: Object.freeze({ minCutoff: 1.5, beta: 0.05, dCutoff: 2 }),
    z: Object.freeze({ minCutoff: 1.5, beta: 0.05, dCutoff: 2 }),
    // Pixels per cm of the head. Same filter as the earlier eye-span filter
    // (beta 0.01 per px of eye span), with beta times the 8.89 cm reference eye span.
    pxPerCm: Object.freeze({ minCutoff: 0.5, beta: 0.089, dCutoff: 1 }),
    yaw: Object.freeze({ minCutoff: 1, beta: 10, dCutoff: 2 }),
    pitch: Object.freeze({ minCutoff: 1, beta: 10, dCutoff: 2 }),
    roll: Object.freeze({ minCutoff: 1, beta: 10, dCutoff: 2 })
});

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
