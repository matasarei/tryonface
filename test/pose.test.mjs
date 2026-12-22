// Tests for the head pose and placement maths, with landmarks built from a
// small 3D face turned by known angles. Run with: npm test (or node --test test/)

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
    LANDMARKS, MIN_LANDMARK_COUNT, GLASSES_DEFAULTS,
    estimatePose, placeGlasses, transformPoint, axesFromAngles, anglesFromAxes, rotate, dot, length, sub
} from '../js/pose.js';

const WIDTH = 640;
const HEIGHT = 480;
const DEG = Math.PI / 180;

// Key points of a face in millimetres, in the face frame (x towards the
// subject's left, y down, z into the head), origin at the nose bridge.
const FACE_MM = {
    [LANDMARKS.RIGHT_EYE_OUTER]: [-45, 5, 20],
    [LANDMARKS.LEFT_EYE_OUTER]: [45, 5, 20],
    [LANDMARKS.NOSE_BRIDGE]: [0, 0, 0],
    [LANDMARKS.FOREHEAD]: [0, -70, 15],
    [LANDMARKS.CHIN]: [0, 110, 15],
    [LANDMARKS.NOSE_TIP]: [0, 40, -22]
};
const PX_PER_MM = 1.6;           // a face about 60 cm from a 640x480 webcam
const CENTRE = [320, 250, 0];    // where the nose bridge is in the image

/** Landmarks as MediaPipe would give them for a face at the given angles. */
function makeLandmarks({ yaw = 0, pitch = 0, roll = 0, centre = CENTRE, pxPerMm = PX_PER_MM } = {}) {
    const axes = axesFromAngles(yaw, pitch, roll);
    const project = (mm) => {
        const r = rotate(axes, mm);
        const px = [centre[0] + r[0] * pxPerMm, centre[1] + r[1] * pxPerMm, centre[2] + r[2] * pxPerMm];
        return { x: px[0] / WIDTH, y: px[1] / HEIGHT, z: px[2] / WIDTH, visibility: 0 };
    };
    const filler = project([0, 0, 0]);
    const landmarks = Array.from({ length: 478 }, () => ({ ...filler }));
    for (const [index, mm] of Object.entries(FACE_MM)) {
        landmarks[index] = project(mm);
    }
    return { landmarks, axes };
}

function near(actual, expected, tolerance, message) {
    assert.ok(Math.abs(actual - expected) <= tolerance,
        `${message}: expected ${expected}, got ${actual} (tolerance ${tolerance})`);
}

function nearVec(actual, expected, tolerance, message) {
    actual.forEach((v, i) => near(v, expected[i], tolerance, `${message}[${i}]`));
}

const EYE_SPAN_PX = 90 * PX_PER_MM;
const FRAME_WIDTH_PX = EYE_SPAN_PX * GLASSES_DEFAULTS.widthToEyeSpan;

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

test('looking ahead', () => {
    const { landmarks } = makeLandmarks();
    const pose = estimatePose(landmarks, WIDTH, HEIGHT);
    assert.ok(pose);
    near(pose.yaw / DEG, 0, 1e-6, 'yaw');
    near(pose.pitch / DEG, 0, 1e-6, 'pitch');
    near(pose.roll / DEG, 0, 1e-6, 'roll');
    near(pose.eyeSpan, EYE_SPAN_PX, 1e-6, 'eye span');
    // Frame centre: sideways and height of the eye corners, depth of the bridge.
    nearVec(pose.anchor, [320, 250 + 5 * PX_PER_MM, 0], 1e-6, 'anchor');

    const placement = placeGlasses(pose);
    near(placement.width, FRAME_WIDTH_PX, 1e-6, 'frame width');
    const leftHinge = toImage(transformPoint(placement.matrix, MODEL_LEFT_HINGE));
    const rightHinge = toImage(transformPoint(placement.matrix, MODEL_RIGHT_HINGE));
    nearVec(leftHinge, [320 - FRAME_WIDTH_PX / 2, 258, 0], 1e-6, 'left hinge');
    nearVec(rightHinge, [320 + FRAME_WIDTH_PX / 2, 258, 0], 1e-6, 'right hinge');
    // Temples go back into the scene, away from the camera.
    const tip = toImage(transformPoint(placement.matrix, MODEL_TEMPLE_TIP_RIGHT));
    near(tip[2], FRAME_WIDTH_PX, 1e-6, 'temple tip depth');
});

for (const [name, yawDeg] of [['turned left', 35], ['turned right', -35], ['turned far left', 60], ['turned far right', -60]]) {
    test(name, () => {
        const { landmarks, axes } = makeLandmarks({ yaw: yawDeg * DEG });
        const pose = estimatePose(landmarks, WIDTH, HEIGHT);
        assert.ok(pose);
        // The full turn, not a damped or saturated guess.
        near(pose.yaw / DEG, yawDeg, 1e-6, 'yaw');
        near(pose.pitch / DEG, 0, 1e-6, 'pitch');
        near(pose.roll / DEG, 0, 1e-6, 'roll');
        // Size does not shrink when the head turns.
        near(pose.eyeSpan, EYE_SPAN_PX, 1e-6, 'eye span');

        const placement = placeGlasses(pose);
        near(placement.width, FRAME_WIDTH_PX, 1e-6, 'frame width');

        // The frame centre is where the face's own centre point is.
        const expectedCentre = CENTRE.map((v, i) => v + rotate(axes, [0, 5, 0])[i] * PX_PER_MM);
        nearVec(toImage(transformPoint(placement.matrix, [0, 0, 0])), expectedCentre, 1e-6, 'centre');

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
        // Each hinge sits on the line through the matching eye corner, along
        // the face's own x axis, the same way as when looking ahead.
        const toEye = sub(rightHinge, leftHinge);
        near(dot(toEye, pose.xAxis) / length(toEye), 1, 1e-9, 'hinge line along eye line');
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
    near(pose.eyeSpan, EYE_SPAN_PX, 1e-6, 'eye span');
});

test('size follows the distance to the camera', () => {
    const far = estimatePose(makeLandmarks({ pxPerMm: 0.8 }).landmarks, WIDTH, HEIGHT);
    const nearFace = estimatePose(makeLandmarks({ pxPerMm: 2.4 }).landmarks, WIDTH, HEIGHT);
    near(placeGlasses(nearFace).width / placeGlasses(far).width, 3, 1e-9, 'width ratio');
});

test('offset moves the frame in the face frame', () => {
    const pose = estimatePose(makeLandmarks({ roll: 90 * DEG }).landmarks, WIDTH, HEIGHT);
    const plain = placeGlasses(pose);
    const lowered = placeGlasses(pose, { offset: { y: 0.1 } });
    // With the head tilted 90 degrees clockwise, "down the face" is image left.
    const delta = sub(lowered.centre, plain.centre);
    nearVec(delta, [-0.1 * plain.width, 0, 0], 1e-6, 'offset direction');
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
