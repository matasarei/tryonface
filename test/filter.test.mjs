import { test } from 'node:test';
import assert from 'node:assert/strict';
import { OneEuroFilter, FilterBank } from '../js/filter.js';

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
