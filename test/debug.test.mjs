// Tests for the movement meter of the debug view. Run with: npm test

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MotionStats } from '../js/debug.js';
import { placeGlasses, poseFromAngles, GLASSES_DEFAULTS } from '../js/pose.js';

const DEG = Math.PI / 180;
const place = ({ x = 320, y = 240, pxPerCm = 10, yaw = 0, pitch = 0, roll = 0 } = {}) =>
    placeGlasses(poseFromAngles({ anchor: [x, y, 0], pxPerCm, yaw, pitch, roll }));

test('a still face does not move', () => {
    const stats = new MotionStats();
    for (let t = 0; t <= 1000; t += 33) stats.add(t, place());
    const m = stats.summary();
    assert.equal(m.centre, 0);
    assert.equal(m.width, 0);
    assert.ok(m.rotation < 1e-6);
});

test('peak-to-peak movement over the last second', () => {
    const stats = new MotionStats();
    stats.add(0, place({ x: 300 }));          // falls out of the window
    stats.add(1100, place());
    stats.add(1500, place({ x: 323, y: 244, pxPerCm: 10.2, roll: 2 * DEG }));
    stats.add(1900, place({ x: 321 }));
    const m = stats.summary();
    assert.ok(Math.abs(m.centre - 5) < 1e-9, `centre ${m.centre}`);
    assert.ok(Math.abs(m.width - 0.02 * GLASSES_DEFAULTS.frameWidthMm) < 1e-9, `width ${m.width}`);
    assert.ok(Math.abs(m.rotation - 2) < 1e-6, `rotation ${m.rotation}`);
});

test('losing the face starts over', () => {
    const stats = new MotionStats();
    stats.add(0, place());
    stats.add(33, place({ x: 330 }));
    stats.add(66, null);
    assert.equal(stats.summary(), null);
});
