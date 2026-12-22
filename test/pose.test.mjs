// Tests for the head pose and placement maths. Run with: npm test
//
// The faces here are synthetic: MediaPipe's canonical face mesh (a generic
// mesh, not a person; see fixtures/canonical-face.mjs), turned by known
// angles and projected into a 640x480 frame the way MediaPipe reports
// landmarks. The expressions (blink, squint, raised brows, open mouth) are
// made-up movements of the eyelid, eye corner, brow, cheek, lip and jaw
// points, sized like the real thing but not measured from a real face.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
    LANDMARKS, MIN_LANDMARK_COUNT, GLASSES_DEFAULTS,
    estimatePose, estimatePoseFromEyeCorners, fitSimilarity, placeGlasses, transformPoint,
    axesFromAngles, anglesFromAxes, rotate, dot, length, sub, add, scale, cross
} from '../js/pose.js';
import { FIT_WEIGHTS } from '../js/face-model.js';
import { CANONICAL_FACE, GROUPS } from './fixtures/canonical-face.mjs';

const WIDTH = 640;
const HEIGHT = 480;
const DEG = Math.PI / 180;

// Live test at f076587: eye span 88.1 px, looking ahead (frame then 127.7 px wide).
const EYE_SPAN_PX = 88.1;
const CENTRE = [320, 230, 0];    // where the frame centre is in the image

// Canonical mesh (cm, y up, z out) in the face frame of pose.js (y down, z in).
const toFace = ([x, y, z]) => [x, -y, -z];

// The glasses' frame on the neutral mesh, built here independently of
// face-model.js: x along the outer eye corners, y from forehead to chin,
// origin at the bridge depth, level with the middle of the eye corners.
const NEUTRAL = CANONICAL_FACE.map(toFace);
const MESH_EYE_SPAN = length(sub(NEUTRAL[263], NEUTRAL[33]));
const PX_PER_CM = EYE_SPAN_PX / MESH_EYE_SPAN;
const FRAME_WIDTH_PX = PX_PER_CM * GLASSES_DEFAULTS.frameWidthMm / 10;
const FRAME = (() => {
    const x = scale(sub(NEUTRAL[263], NEUTRAL[33]), 1 / MESH_EYE_SPAN);
    const down = sub(NEUTRAL[152], NEUTRAL[10]);
    const yRaw = sub(down, scale(x, dot(down, x)));
    const y = scale(yRaw, 1 / length(yRaw));
    const z = cross(x, y);
    const eyeMiddle = scale(add(NEUTRAL[33], NEUTRAL[263]), 0.5);
    const d = sub(eyeMiddle, NEUTRAL[168]);
    const origin = add(NEUTRAL[168], add(scale(x, dot(d, x)), scale(y, dot(d, y))));
    return { x, y, z, origin };
})();
const inFrame = (p) => {
    const d = sub(p, FRAME.origin);
    return [dot(d, FRAME.x), dot(d, FRAME.y), dot(d, FRAME.z)];
};

/**
 * Landmarks as MediaPipe would give them for the canonical face at the given
 * angles, with an optional expression applied to the mesh first (in mesh
 * coordinates) and optional noise in pixels per landmark.
 */
function makeLandmarks({
    yaw = 0, pitch = 0, roll = 0, centre = CENTRE, eyeSpanPx = EYE_SPAN_PX, expression = null, noise = null
} = {}) {
    const axes = axesFromAngles(yaw, pitch, roll);
    const pxPerCm = eyeSpanPx / MESH_EYE_SPAN;
    const mesh = expression ? expression(CANONICAL_FACE.map((p) => p.slice())) : CANONICAL_FACE;
    const landmarks = mesh.map((p, i) => {
        const px = add(centre, scale(rotate(axes, inFrame(toFace(p))), pxPerCm));
        const n = noise ? noise(i) : [0, 0, 0];
        return { x: (px[0] + n[0]) / WIDTH, y: (px[1] + n[1]) / HEIGHT, z: (px[2] + n[2]) / WIDTH };
    });
    // The 10 iris points; the pose does not use them.
    for (let i = 0; i < 10; i++) landmarks.push({ ...landmarks[i < 5 ? 468 - 1 : 0] });
    return { landmarks, axes };
}

function near(actual, expected, tolerance, message) {
    assert.ok(Math.abs(actual - expected) <= tolerance,
        `${message}: expected ${expected}, got ${actual} (tolerance ${tolerance})`);
}

function nearVec(actual, expected, tolerance, message) {
    actual.forEach((v, i) => near(v, expected[i], tolerance, `${message}[${i}]`));
}

// Corners of the glasses model, one unit wide, in its own three.js frame.
const MODEL_LEFT_HINGE = [-0.5, 0, 0];   // image left: subject's right
const MODEL_RIGHT_HINGE = [0.5, 0, 0];   // image right: subject's left
const MODEL_TEMPLE_TIP_RIGHT = [0.5, 0, -1]; // end of the subject's left temple

/** three.js space back to image space. */
const toImage = (p) => [p[0], -p[1], -p[2]];

test('angles round-trip through the axes', () => {
    for (const [yaw, pitch, roll] of [[0, 0, 0], [30, 0, 0], [-40, 10, 5], [15, -20, -25], [60, 25, 30]]) {
        const back = anglesFromAxes(axesFromAngles(yaw * DEG, pitch * DEG, roll * DEG));
        near(back.yaw / DEG, yaw, 1e-9, 'yaw');
        near(back.pitch / DEG, pitch, 1e-9, 'pitch');
        near(back.roll / DEG, roll, 1e-9, 'roll');
    }
});

test('axes follow the documented directions', () => {
    // Turned to the subject's left: the face looks towards image right.
    const left = axesFromAngles(30 * DEG, 0, 0);
    assert.ok(-left.zAxis[0] > 0.4, 'forward points to image right');
    // Looking up: forward points up in the image (negative y).
    const up = axesFromAngles(0, 20 * DEG, 0);
    assert.ok(-up.zAxis[1] < -0.3, 'forward points up (negative image y)');
    // Tilted clockwise: the eye line goes down to the right.
    const tilt = axesFromAngles(0, 0, 15 * DEG);
    assert.ok(tilt.xAxis[1] > 0.2, 'x axis goes down to the right');
});

test('the fit recovers a known rotation, scale and shift', () => {
    const axes = axesFromAngles(0.4, -0.2, 0.3);
    const model = [[1, 2, 3], [-2, 0.5, 1], [0, -3, 2], [4, 1, -1], [-1, -1, -2]];
    const pairs = model.map((m, i) => ({
        model: m, target: add(scale(rotate(axes, m), 2.5), [10, -4, 7]), weight: 1 + i
    }));
    const fit = fitSimilarity(pairs);
    near(fit.scale, 2.5, 1e-9, 'scale');
    nearVec(fit.translation, [10, -4, 7], 1e-9, 'translation');
    nearVec(fit.columns[0], axes.xAxis, 1e-9, 'x axis');
    nearVec(fit.columns[1], axes.yAxis, 1e-9, 'y axis');
    nearVec(fit.columns[2], axes.zAxis, 1e-9, 'z axis');
    near(fit.error, 0, 1e-9, 'error');
    // The quaternion fit gives a rotation, never a mirror image.
    near(dot(cross(fit.columns[0], fit.columns[1]), fit.columns[2]), 1, 1e-9, 'right-handed');
});

test('looking ahead: same place and size as the eye-corner method on a neutral face', () => {
    const { landmarks } = makeLandmarks();
    const pose = estimatePose(landmarks, WIDTH, HEIGHT);
    assert.ok(pose);
    near(pose.yaw / DEG, 0, 1e-6, 'yaw');
    near(pose.pitch / DEG, 0, 1e-6, 'pitch');
    near(pose.roll / DEG, 0, 1e-6, 'roll');
    near(pose.pxPerCm, PX_PER_CM, 1e-6, 'head scale');
    near(pose.fitError, 0, 1e-6, 'fit error');
    nearVec(pose.anchor, CENTRE, 1e-6, 'anchor');

    const placement = placeGlasses(pose);
    near(placement.width, FRAME_WIDTH_PX, 1e-6, 'frame width');
    // 136 mm on the live test's face: 134.8 px instead of the 127.7 px that looked too small.
    near(placement.width, 134.75, 0.01, 'frame width on the live test face');
    const old = placeGlasses(estimatePoseFromEyeCorners(landmarks, WIDTH, HEIGHT));
    nearVec(placement.matrix, old.matrix, 1e-6, 'same matrix as the eye-corner method');

    const leftHinge = toImage(transformPoint(placement.matrix, MODEL_LEFT_HINGE));
    const rightHinge = toImage(transformPoint(placement.matrix, MODEL_RIGHT_HINGE));
    nearVec(leftHinge, [320 - FRAME_WIDTH_PX / 2, 230, 0], 1e-6, 'left hinge');
    nearVec(rightHinge, [320 + FRAME_WIDTH_PX / 2, 230, 0], 1e-6, 'right hinge');
    // Temples go back into the scene, away from the camera.
    const tip = toImage(transformPoint(placement.matrix, MODEL_TEMPLE_TIP_RIGHT));
    near(tip[2], FRAME_WIDTH_PX, 1e-6, 'temple tip depth');
});

for (const [name, yawDeg] of [['turned left', 35], ['turned right', -35], ['turned far left', 60], ['turned far right', -60]]) {
    test(name, () => {
        const { landmarks } = makeLandmarks({ yaw: yawDeg * DEG });
        const pose = estimatePose(landmarks, WIDTH, HEIGHT);
        assert.ok(pose);
        // The full turn, not a damped or saturated guess.
        near(pose.yaw / DEG, yawDeg, 1e-6, 'yaw');
        near(pose.pitch / DEG, 0, 1e-6, 'pitch');
        near(pose.roll / DEG, 0, 1e-6, 'roll');
        // Size does not shrink when the head turns.
        near(pose.pxPerCm, PX_PER_CM, 1e-6, 'head scale');

        const placement = placeGlasses(pose);
        near(placement.width, FRAME_WIDTH_PX, 1e-6, 'frame width');
        nearVec(toImage(transformPoint(placement.matrix, [0, 0, 0])), CENTRE, 1e-6, 'centre');

        // The hinges move with the head: projected width is cos(yaw) of the
        // full width, and the hinge on the side the face turns to is further away.
        const leftHinge = toImage(transformPoint(placement.matrix, MODEL_LEFT_HINGE));
        const rightHinge = toImage(transformPoint(placement.matrix, MODEL_RIGHT_HINGE));
        near(rightHinge[0] - leftHinge[0], FRAME_WIDTH_PX * Math.cos(yawDeg * DEG), 1e-6, 'projected width');
        if (yawDeg > 0) {
            assert.ok(rightHinge[2] > leftHinge[2], 'subject-left hinge is further from the camera');
        } else {
            assert.ok(leftHinge[2] > rightHinge[2], 'subject-right hinge is further from the camera');
        }
        // The hinge line runs along the face's own eye line.
        const p = (i) => [landmarks[i].x * WIDTH, landmarks[i].y * HEIGHT, landmarks[i].z * WIDTH];
        const eyeLine = sub(p(LANDMARKS.LEFT_EYE_OUTER), p(LANDMARKS.RIGHT_EYE_OUTER));
        const hingeLine = sub(rightHinge, leftHinge);
        near(dot(eyeLine, hingeLine) / (length(eyeLine) * length(hingeLine)), 1, 1e-9, 'hinge line along eye line');
    });
}

test('tilted', () => {
    const rollDeg = 20;
    const { landmarks } = makeLandmarks({ roll: rollDeg * DEG });
    const pose = estimatePose(landmarks, WIDTH, HEIGHT);
    near(pose.yaw / DEG, 0, 1e-6, 'yaw');
    near(pose.pitch / DEG, 0, 1e-6, 'pitch');
    near(pose.roll / DEG, rollDeg, 1e-6, 'roll');
    const placement = placeGlasses(pose);
    const leftHinge = toImage(transformPoint(placement.matrix, MODEL_LEFT_HINGE));
    const rightHinge = toImage(transformPoint(placement.matrix, MODEL_RIGHT_HINGE));
    const angle = Math.atan2(rightHinge[1] - leftHinge[1], rightHinge[0] - leftHinge[0]);
    near(angle / DEG, rollDeg, 1e-6, 'frame tilt matches eye line');
    near(placement.width, FRAME_WIDTH_PX, 1e-6, 'frame width');
});

test('looking up and down', () => {
    for (const pitchDeg of [20, -20]) {
        const { landmarks } = makeLandmarks({ pitch: pitchDeg * DEG });
        const pose = estimatePose(landmarks, WIDTH, HEIGHT);
        near(pose.pitch / DEG, pitchDeg, 1e-6, 'pitch');
        near(pose.yaw / DEG, 0, 1e-6, 'yaw');
        near(pose.roll / DEG, 0, 1e-6, 'roll');
    }
});

test('turned, tilted and looking up at once', () => {
    const { landmarks } = makeLandmarks({ yaw: 25 * DEG, pitch: 10 * DEG, roll: -15 * DEG });
    const pose = estimatePose(landmarks, WIDTH, HEIGHT);
    near(pose.yaw / DEG, 25, 1e-6, 'yaw');
    near(pose.pitch / DEG, 10, 1e-6, 'pitch');
    near(pose.roll / DEG, -15, 1e-6, 'roll');
    near(pose.pxPerCm, PX_PER_CM, 1e-6, 'head scale');
});

test('size follows the distance to the camera', () => {
    const far = estimatePose(makeLandmarks({ eyeSpanPx: 44 }).landmarks, WIDTH, HEIGHT);
    const nearFace = estimatePose(makeLandmarks({ eyeSpanPx: 132 }).landmarks, WIDTH, HEIGHT);
    near(placeGlasses(nearFace).width / placeGlasses(far).width, 3, 1e-9, 'width ratio');
});

test('offset moves the frame in the face frame, in mm', () => {
    const pose = estimatePose(makeLandmarks({ roll: 90 * DEG }).landmarks, WIDTH, HEIGHT);
    const plain = placeGlasses(pose);
    const lowered = placeGlasses(pose, { offset: { y: 4 } });
    // With the head tilted 90 degrees clockwise, "down the face" is image left.
    const delta = sub(lowered.centre, plain.centre);
    nearVec(delta, [-0.4 * PX_PER_CM, 0, 0], 1e-6, 'offset direction');
    near(lowered.width, plain.width, 1e-9, 'same size');
});

test('frame width is in mm of the fitted head and keeps the proportions', () => {
    for (const [yaw, eyeSpanPx] of [[0, EYE_SPAN_PX], [35 * DEG, EYE_SPAN_PX], [0, 60]]) {
        const pose = estimatePose(makeLandmarks({ yaw, eyeSpanPx }).landmarks, WIDTH, HEIGHT);
        const pxPerCm = eyeSpanPx / MESH_EYE_SPAN;
        for (const mm of [120, 136, 150]) {
            const placement = placeGlasses(pose, { frameWidthMm: mm });
            near(placement.width, pxPerCm * mm / 10, 1e-6, `width at ${mm} mm`);
            // Same scale along all three model axes: the pictures are not stretched.
            const m = placement.matrix;
            const lengths = [[m[0], m[1], m[2]], [m[4], m[5], m[6]], [m[8], m[9], m[10]]].map(length);
            lengths.forEach((l) => near(l, placement.width, 1e-6, 'axis scale'));
        }
    }
});

test('frame width follows the head, not the eye corners', () => {
    // Eye corners 5 mm further apart on each side (a different face, or a
    // tracker that places them differently): the frame keeps its size.
    const widerEyes = (mesh) => {
        mesh[33][0] -= 0.5;
        mesh[263][0] += 0.5;
        return mesh;
    };
    const plain = placeGlasses(estimatePose(makeLandmarks().landmarks, WIDTH, HEIGHT));
    const wide = placeGlasses(estimatePose(makeLandmarks({ expression: widerEyes }).landmarks, WIDTH, HEIGHT));
    near(wide.width, plain.width, 1e-9, 'width');
});

test('bad input gives no pose', () => {
    assert.equal(estimatePose(null, WIDTH, HEIGHT), null);
    assert.equal(estimatePose([], WIDTH, HEIGHT), null);
    assert.equal(estimatePose(makeLandmarks().landmarks.slice(0, MIN_LANDMARK_COUNT - 1), WIDTH, HEIGHT), null);
    assert.equal(estimatePose(makeLandmarks().landmarks, 0, HEIGHT), null);
    const collapsed = makeLandmarks().landmarks.map(() => ({ x: 0.5, y: 0.5, z: 0 }));
    assert.equal(estimatePose(collapsed, WIDTH, HEIGHT), null);
    const broken = makeLandmarks().landmarks;
    broken[LANDMARKS.NOSE_BRIDGE] = { x: NaN, y: 0.5, z: 0 };
    assert.equal(estimatePose(broken, WIDTH, HEIGHT), null);
});

// ---------------------------------------------------------------------------
// Expressions. Each one moves mesh points (cm, y up, z out) and leaves the rest.

const EYES = [
    { outer: 33, inner: 133 },
    { outer: 263, inner: 362 }
];
const BROWS = new Set([...GROUPS.rightBrow, ...GROUPS.leftBrow]);
const LIPS = new Set(GROUPS.lips);
const eyeCentre = (eye, mesh) => scale(add(mesh[eye.outer], mesh[eye.inner]), 0.5);
const OPENING = CANONICAL_FACE[159][1] - CANONICAL_FACE[145][1]; // eye opening, 0.67 cm

/** Close the eyelids by `amount` (1: shut) and pull the eye corners in by `cornerShift` cm. */
function lids(mesh, amount, cornerShift) {
    const original = mesh.map((p) => p.slice());
    for (const eye of EYES) {
        const c = eyeCentre(eye, original);
        original.forEach((p, i) => {
            const dx = Math.abs(p[0] - c[0]);
            const dy = p[1] - c[1];
            if (dx > 2.2 || dy < -0.6 || dy > 1.3 || BROWS.has(i)) return;
            const across = Math.max(0, 1 - Math.max(0, dx - 1.4) / 0.8);
            if (dy > 0) {
                // Upper lid and the skin above it down; the lid edge comes down to the eye line.
                const fall = Math.max(0, 1 - Math.max(0, dy - OPENING / 2) / 0.9);
                mesh[i][1] -= amount * Math.min(dy, OPENING / 2 + 0.05) * fall * across;
            } else {
                mesh[i][1] += amount * 0.1 * across; // lower lid up a little
            }
        });
        for (const corner of [eye.outer, eye.inner]) {
            const towards = Math.sign(c[0] - original[corner][0]);
            mesh[corner][0] += towards * cornerShift;
            mesh[corner][1] -= cornerShift * 0.6;
        }
    }
    return mesh;
}

const EXPRESSIONS = {
    blink: (mesh) => lids(mesh, 1, 0.15),
    squint(mesh) {
        const original = mesh.map((p) => p.slice());
        lids(mesh, 0.5, 0.2);
        for (const eye of EYES) {
            const c = eyeCentre(eye, original);
            original.forEach((p, i) => {
                const dx = Math.abs(p[0] - c[0]);
                const below = c[1] - p[1];
                // Cheek under the eye pushed up.
                if (dx < 2.5 && below > 0.5 && below < 2.5) mesh[i][1] += 0.2 * (1 - (below - 0.5) / 2);
            });
        }
        for (const i of BROWS) mesh[i][1] -= 0.2; // brows pulled down
        return mesh;
    },
    'raised brows'(mesh) {
        const original = mesh.map((p) => p.slice());
        original.forEach((p, i) => {
            const side = Math.max(0, 1 - Math.max(0, Math.abs(p[0]) - 4) / 3);
            if (BROWS.has(i)) {
                mesh[i][1] += 0.8;
            } else if (p[1] > 5) {
                // Forehead skin moves up, less towards the hairline and the sides.
                mesh[i][1] += 0.8 * Math.max(0, 1 - (p[1] - 5) / 4) * side;
            }
        });
        // Upper lids follow a little.
        for (const eye of EYES) {
            const c = eyeCentre(eye, original);
            original.forEach((p, i) => {
                const dy = p[1] - c[1];
                if (Math.abs(p[0] - c[0]) < 2 && dy > 0.2 && dy < 2 && !BROWS.has(i)) mesh[i][1] += 0.1;
            });
        }
        return mesh;
    },
    'open mouth'(mesh) {
        // The jaw turns 12 degrees about the hinge in front of the ears; the
        // upper lip moves up 1.5 mm; the cheeks in between follow part way.
        const hinge = [0, 0.5, -3];
        const angle = 12 * DEG;
        const mouthLine = CANONICAL_FACE[61][1];
        const upperLip = CANONICAL_FACE[13][1];
        mesh.forEach((p, i) => {
            let share = 0;
            if (LIPS.has(i)) share = p[1] < upperLip - 0.2 ? 1 : 0;
            else if (p[1] <= mouthLine) share = 1;
            else if (p[1] < -1.5) share = (-1.5 - p[1]) / (-1.5 - mouthLine);
            if (share > 0) {
                const a = angle * share;
                const y = p[1] - hinge[1];
                const z = p[2] - hinge[2];
                mesh[i][1] = hinge[1] + y * Math.cos(a) - z * Math.sin(a);
                mesh[i][2] = hinge[2] + y * Math.sin(a) + z * Math.cos(a);
            } else if (LIPS.has(i)) {
                mesh[i][1] += 0.15;
            }
        });
        return mesh;
    }
};

/** How far the glasses move between two placements: centre (px), width (px), rotation (deg). */
function movement(before, after) {
    const centre = length(sub(after.centre, before.centre));
    const width = Math.abs(after.width - before.width);
    // Rotation between the two frames: angle of Ra^T Rb.
    const cols = (m) => [[m[0], m[1], m[2]], [m[4], m[5], m[6]], [m[8], m[9], m[10]]]
        .map((c) => scale(c, 1 / length(c)));
    const a = cols(before.matrix);
    const b = cols(after.matrix);
    const trace = dot(a[0], b[0]) + dot(a[1], b[1]) + dot(a[2], b[2]);
    const rotation = Math.acos(Math.min(1, Math.max(-1, (trace - 1) / 2))) / DEG;
    return { centre, width, rotation };
}

const fmt = (m) => `centre ${m.centre.toFixed(2)} px, width ${m.width.toFixed(2)} px, angle ${m.rotation.toFixed(2)}°`;

const EXPRESSION_LIMITS = {
    // None of the fitted points move in these, so nothing may move at all.
    blink: { centre: 0.01, width: 0.01, rotation: 0.01 },
    squint: { centre: 0.01, width: 0.01, rotation: 0.01 },
    'open mouth': { centre: 0.01, width: 0.01, rotation: 0.01 },
    // Raised brows also lift the forehead skin, and in this synthetic face a
    // little at the top of the temples (landmarks 54 and 284).
    'raised brows': { centre: 0.25, width: 0.2, rotation: 0.05 }
};

for (const [name, expression] of Object.entries(EXPRESSIONS)) {
    for (const [view, yaw] of [['looking ahead', 0], ['turned 30°', 30 * DEG]]) {
        test(`${name}, ${view}: the glasses stay put`, (t) => {
            const neutral = makeLandmarks({ yaw }).landmarks;
            const moved = makeLandmarks({ yaw, expression }).landmarks;
            // The expression really moves the face: the eye corners, brows or chin.
            const shift = (i) => Math.hypot((moved[i].x - neutral[i].x) * WIDTH, (moved[i].y - neutral[i].y) * HEIGHT);
            assert.ok(Math.max(shift(33), shift(263), shift(152), shift(105), shift(334)) > 1, 'the face moves');

            const before = movement(
                placeGlasses(estimatePoseFromEyeCorners(neutral, WIDTH, HEIGHT)),
                placeGlasses(estimatePoseFromEyeCorners(moved, WIDTH, HEIGHT)));
            const after = movement(
                placeGlasses(estimatePose(neutral, WIDTH, HEIGHT)),
                placeGlasses(estimatePose(moved, WIDTH, HEIGHT)));
            t.diagnostic(`eye corners and chin (f076587): ${fmt(before)}`);
            t.diagnostic(`rigid fit: ${fmt(after)}`);

            const limit = EXPRESSION_LIMITS[name];
            assert.ok(after.centre <= limit.centre, `centre moved ${after.centre} px`);
            assert.ok(after.width <= limit.width, `width changed ${after.width} px`);
            assert.ok(after.rotation <= limit.rotation, `turned ${after.rotation}°`);
        });
    }
}

test('the fit leaves out the eyes, brows, mouth, jaw and chin', () => {
    const moving = new Set([...GROUPS.rightEye, ...GROUPS.leftEye, ...BROWS, ...GROUPS.lips,
        152, 148, 176, 149, 150, 136, 172, 58, 377, 400, 378, 379, 365, 397, 288, 1, 4]);
    for (const index of Object.keys(FIT_WEIGHTS)) {
        assert.ok(!moving.has(Number(index)), `landmark ${index} moves with expressions`);
    }
});

test('random landmark noise moves the glasses less than with the eye corners', (t) => {
    // 0.5 px of noise on every landmark coordinate, 300 frames, fixed seed.
    let seed = 12345;
    const random = () => {
        seed = (seed * 1103515245 + 12345) % 2147483648;
        return seed / 2147483648;
    };
    const gauss = () => Math.sqrt(-2 * Math.log(random() + 1e-12)) * Math.cos(2 * Math.PI * random());
    const keys = ['centre', 'width', 'rotation'];
    const spread = { old: { centre: [], width: [], rotation: [] }, fit: { centre: [], width: [], rotation: [] } };
    const neutral = makeLandmarks().landmarks;
    const refOld = placeGlasses(estimatePoseFromEyeCorners(neutral, WIDTH, HEIGHT));
    const refFit = placeGlasses(estimatePose(neutral, WIDTH, HEIGHT));
    for (let frame = 0; frame < 300; frame++) {
        const noise = () => [gauss() * 0.5, gauss() * 0.5, gauss() * 0.5];
        const noisy = makeLandmarks({ noise }).landmarks;
        const mOld = movement(refOld, placeGlasses(estimatePoseFromEyeCorners(noisy, WIDTH, HEIGHT)));
        const mFit = movement(refFit, placeGlasses(estimatePose(noisy, WIDTH, HEIGHT)));
        for (const key of keys) {
            spread.old[key].push(mOld[key]);
            spread.fit[key].push(mFit[key]);
        }
    }
    const rms = (values) => Math.sqrt(values.reduce((s, v) => s + v * v, 0) / values.length);
    const summary = (s) => Object.fromEntries(keys.map((key) => [key, rms(s[key])]));
    const old = summary(spread.old);
    const fit = summary(spread.fit);
    t.diagnostic(`eye corners and chin, RMS: ${fmt(old)}`);
    t.diagnostic(`rigid fit, RMS: ${fmt(fit)}`);
    for (const key of keys) assert.ok(fit[key] < old[key], key);
});
