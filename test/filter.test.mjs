import { test } from 'node:test';
import assert from 'node:assert/strict';
import { OneEuroFilter, FilterBank, POSE_SMOOTHING } from '../js/filter.js';

test('first value passes through', () => {
    const f = new OneEuroFilter({ minCutoff: 1, beta: 0 });
    assert.equal(f.filter(5, 0), 5);
});

test('jitter on a still value is reduced', () => {
    const f = new OneEuroFilter({ minCutoff: 1, beta: 0 });
    let maxError = 0;
    for (let i = 0; i < 300; i++) {
        const out = f.filter(100 + (i % 2 ? 2 : -2), i * 33);
        if (i > 30) maxError = Math.max(maxError, Math.abs(out - 100));
    }
    assert.ok(maxError < 0.5, `still output stays near 100, max error ${maxError}`);
});

test('a fast move is followed closely when beta is set', () => {
    const run = (beta) => {
        const f = new OneEuroFilter({ minCutoff: 1, beta });
        let out = 0;
        for (let i = 0; i <= 10; i++) out = f.filter(i * 20, i * 33); // 600 px/s
        return 200 - out; // how far behind the last value it is
    };
    const lagged = run(0);
    const quick = run(0.05);
    assert.ok(quick < lagged / 3, `beta reduces lag: ${quick} vs ${lagged}`);
    assert.ok(quick < 20, `less than one frame of movement behind: ${quick}`);
});

test('a repeated timestamp returns the last output', () => {
    const f = new OneEuroFilter();
    f.filter(1, 0);
    const a = f.filter(2, 33);
    assert.equal(f.filter(50, 33), a);
});

test('reset forgets the history', () => {
    const f = new OneEuroFilter();
    f.filter(1, 0);
    f.filter(2, 33);
    f.reset();
    assert.equal(f.filter(40, 66), 40);
});

test('filter bank filters named values and passes others through', () => {
    const bank = new FilterBank({ a: { minCutoff: 1 } });
    bank.filter({ a: 1, b: 1 }, 0);
    const out = bank.filter({ a: 10, b: 10 }, 33);
    assert.ok(out.a > 1 && out.a < 10);
    assert.equal(out.b, 10);
});

// --- the pose settings: delay during a turn and jitter at rest, at 30 fps

const FRAME_MS = 1000 / 30;
const DEG = Math.PI / 180;

/** Still for 1 s, then moving at `speed` units/s for `seconds`; the largest delay in ms. */
function peakDelayMs(options, speed, seconds) {
    const f = new OneEuroFilter(options);
    let peak = 0;
    for (let t = 0; t <= 1000 + seconds * 1000; t += FRAME_MS) {
        const truth = t < 1000 ? 0 : speed * (t - 1000) / 1000;
        const out = f.filter(truth, t);
        if (t > 1000) peak = Math.max(peak, (truth - out) / speed * 1000);
    }
    return peak;
}

/** Standard deviation of the output for a still value with Gaussian jitter. */
function restJitter(options, sigma) {
    let seed = 7;
    const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    const gauss = () => Math.sqrt(-2 * Math.log(random())) * Math.cos(2 * Math.PI * random());
    const f = new OneEuroFilter(options);
    const out = [];
    for (let i = 0; i < 3000; i++) {
        const v = f.filter(gauss() * sigma, i * FRAME_MS);
        if (i > 100) out.push(v);
    }
    const mean = out.reduce((a, b) => a + b, 0) / out.length;
    return Math.sqrt(out.reduce((a, b) => a + (b - mean) ** 2, 0) / out.length);
}

test('pose angles: small delay during a turn, jitter still more than halved', () => {
    const o = POSE_SMOOTHING.yaw;
    const delays = [15, 60, 240].map((v) => peakDelayMs(o, v * DEG, 45 / v));
    assert.deepEqual(delays.map(Math.round), [38, 19, 9]);
    // The old settings, for comparison.
    const old = { minCutoff: 1, beta: 2, dCutoff: 1 };
    assert.deepEqual([15, 60, 240].map((v) => Math.round(peakDelayMs(old, v * DEG, 45 / v))), [78, 49, 28]);
    const jitter = restJitter(o, 0.5 * DEG) / DEG;
    assert.ok(jitter < 0.25, `0.5 deg jitter becomes ${jitter.toFixed(3)} deg`);
});

test('pose position: small delay while the head moves sideways, jitter still more than halved', () => {
    const o = POSE_SMOOTHING.x;
    const delays = [40, 170, 670].map((v) => peakDelayMs(o, v, 0.75));
    assert.deepEqual(delays.map(Math.round), [38, 21, 10]);
    const old = { minCutoff: 1.5, beta: 0.02, dCutoff: 1 };
    assert.deepEqual([40, 170, 670].map((v) => Math.round(peakDelayMs(old, v, 0.75))), [59, 37, 21]);
    const jitter = restJitter(o, 1);
    assert.ok(jitter < 0.5, `1 px jitter becomes ${jitter.toFixed(3)} px`);
});
