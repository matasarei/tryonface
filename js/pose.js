// Head pose and glasses placement from MediaPipe Face Landmarker landmarks.
//
// Pure maths with no DOM or three.js dependency, so it can be tested in Node.
//
// Coordinate conventions
// -----------------------
// "Image space" is the unmirrored camera frame in pixels: x to the right,
// y down, z away from the camera. MediaPipe gives x and y normalised by the
// frame width and height, and z "scaled like x", so a landmark maps to
// (x * width, y * height, z * width). This space is right-handed.
//
// The face frame has the same orientation as image space when the person
// looks straight into the camera: x from the subject's right eye towards
// their left eye, y from forehead to chin, z from the face into the head.
//
// Angles, in radians:
//   yaw   > 0  the subject turned to their own left (towards image right)
//   pitch > 0  the subject looks up
//   roll  > 0  the head tilted clockwise in the unmirrored camera image
//              (the subject's left eye, at image right, is lower)
// The angles are those of the glasses' frame on the fitted reference face
// (face-model.js): x along its outer eye corners, y along its forehead-to-
// chin line. A real face that looks straight into the camera can read a few
// degrees of pitch; the glasses ride with that frame, so this does not move
// them.
// The rotation from the face frame to image space is
//   R = Ry(-yaw) * Rx(-pitch) * Rz(roll)
// with the usual right-handed axis rotations.

import { FIT_POINTS, MODEL_EYE_SPAN } from './face-model.js';

export const LANDMARKS = Object.freeze({
    RIGHT_EYE_OUTER: 33,   // subject's right eye, outer corner (image left)
    LEFT_EYE_OUTER: 263,   // subject's left eye, outer corner (image right)
    NOSE_BRIDGE: 168,      // between the eyes, where the glasses rest
    FOREHEAD: 10,
    CHIN: 152
});

// The face mesh has 468 points, 478 with the iris points.
export const MIN_LANDMARK_COUNT = 468;

export const GLASSES_DEFAULTS = Object.freeze({
    // Total frame width in mm, the widest point of the front, which is the
    // full width of glasses/front.png. It is scaled by the fitted head (pixels
    // per cm of the reference face, a head of average adult size), not by the
    // eye corners. 136 mm is the top of the "L" band (133-136 mm) of the
    // LensCrafters size advisor (S 125-128, M 129-132, XL 137-140 mm). The
    // previous 1.45 x eye span came to 129 mm on the reference face, an "M",
    // and looked smaller than the user's own glasses in the live test.
    frameWidthMm: 136,
    // Extra offset of the frame centre in the face frame, in mm:
    // x towards the subject's left, y down, z into the head.
    offset: Object.freeze({ x: 0, y: 0, z: 0 })
});

const EPSILON = 1e-9;

export function sub(a, b) { return [a[0] - b[0], a[1] - b[1], a[2] - b[2]]; }
export function add(a, b) { return [a[0] + b[0], a[1] + b[1], a[2] + b[2]]; }
export function scale(a, s) { return [a[0] * s, a[1] * s, a[2] * s]; }
export function dot(a, b) { return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]; }
export function length(a) { return Math.hypot(a[0], a[1], a[2]); }
export function cross(a, b) {
    return [
        a[1] * b[2] - a[2] * b[1],
        a[2] * b[0] - a[0] * b[2],
        a[0] * b[1] - a[1] * b[0]
    ];
}

/** Landmark (normalised) to image space pixels. */
export function toPixels(landmark, width, height) {
    return [landmark.x * width, landmark.y * height, landmark.z * width];
}

/** Rotate v by R given as its columns (the face axes in image space). */
export function rotate(axes, v) {
    return add(add(scale(axes.xAxis, v[0]), scale(axes.yAxis, v[1])), scale(axes.zAxis, v[2]));
}

/** The face axes in image space for the given angles: R = Ry(-yaw) Rx(-pitch) Rz(roll). */
export function axesFromAngles(yaw, pitch, roll) {
    const cy = Math.cos(yaw), sy = Math.sin(yaw);
    const cp = Math.cos(pitch), sp = Math.sin(pitch);
    const cr = Math.cos(roll), sr = Math.sin(roll);
    // Ry(-yaw) * Rx(-pitch), written out.
    const a = [
        [cy, sy * sp, -sy * cp],
        [0, cp, sp],
        [sy, -cy * sp, cy * cp]
    ];
    // Columns of a * Rz(roll).
    const col = (j) => [a[0][j], a[1][j], a[2][j]];
    const c0 = col(0), c1 = col(1), c2 = col(2);
    return {
        xAxis: add(scale(c0, cr), scale(c1, sr)),
        yAxis: add(scale(c0, -sr), scale(c1, cr)),
        zAxis: c2
    };
}

/** Inverse of axesFromAngles. */
export function anglesFromAxes(axes) {
    const f = scale(axes.zAxis, -1); // the direction the face looks in
    const yaw = Math.atan2(f[0], -f[2]);
    const pitch = Math.atan2(-f[1], Math.hypot(f[0], f[2]));
    // Undo yaw and pitch on the x axis; what is left is the roll.
    const x = axes.xAxis;
    const cy = Math.cos(yaw), sy = Math.sin(yaw);
    const cp = Math.cos(pitch), sp = Math.sin(pitch);
    // Ry(yaw) * x
    const ry = [cy * x[0] + sy * x[2], x[1], -sy * x[0] + cy * x[2]];
    // Rx(pitch) * ry
    const rx = [ry[0], cp * ry[1] - sp * ry[2], sp * ry[1] + cp * ry[2]];
    const roll = Math.atan2(rx[1], rx[0]);
    return { yaw, pitch, roll };
}

/**
 * Head pose from one face's landmarks: a rigid fit (rotation, uniform scale,
 * translation) of the reference shape in face-model.js, which uses only the
 * parts of the face that expressions do not move. Blinking, squinting,
 * raising the brows, talking or opening the mouth do not enter it.
 *
 * Returns null when the landmarks cannot give a pose.
 *   anchor   image-space point where the centre of the frame goes
 *   pxPerCm  pixels per centimetre of the fitted reference face: the size
 *            of the head, not of the eyes; it does not shrink when the head
 *            turns
 *   xAxis, yAxis, zAxis  the face frame in image space (orthonormal)
 *   yaw, pitch, roll     see the top of this file
 *   fitError root mean square distance of the fitted points from the
 *            landmarks, in pixels (debug view)
 */
export function estimatePose(landmarks, width, height) {
    if (!validInput(landmarks, width, height)) {
        return null;
    }
    const targets = [];
    for (const { index, point, weight } of FIT_POINTS) {
        const target = toPixels(landmarks[index], width, height);
        if (!target.every(Number.isFinite)) {
            return null;
        }
        targets.push({ model: point, target, weight });
    }
    const fit = fitSimilarity(targets);
    if (!fit) {
        return null;
    }
    const axes = { xAxis: fit.columns[0], yAxis: fit.columns[1], zAxis: fit.columns[2] };
    const pxPerCm = fit.scale;
    const values = [...fit.translation, ...axes.xAxis, ...axes.yAxis, ...axes.zAxis, pxPerCm];
    if (!values.every(Number.isFinite) || !(pxPerCm > EPSILON)) {
        return null;
    }
    return { anchor: fit.translation, pxPerCm, ...axes, ...anglesFromAxes(axes), fitError: fit.error };
}

/**
 * The pose the way it was measured before the rigid fit: axes from the outer
 * eye corners and the forehead-to-chin line, size from the eye corners. It
 * moves with every blink and every opening of the mouth. Kept only so the
 * debug view and the tests can show the difference.
 */
export function estimatePoseFromEyeCorners(landmarks, width, height) {
    if (!validInput(landmarks, width, height)) {
        return null;
    }
    const p = (index) => toPixels(landmarks[index], width, height);
    const rightEye = p(LANDMARKS.RIGHT_EYE_OUTER);
    const leftEye = p(LANDMARKS.LEFT_EYE_OUTER);
    const bridge = p(LANDMARKS.NOSE_BRIDGE);
    const forehead = p(LANDMARKS.FOREHEAD);
    const chin = p(LANDMARKS.CHIN);

    const span = sub(leftEye, rightEye);
    const eyeSpan = length(span);
    if (!(eyeSpan > EPSILON)) {
        return null;
    }
    const xAxis = scale(span, 1 / eyeSpan);
    const down = sub(chin, forehead);
    const yRaw = sub(down, scale(xAxis, dot(down, xAxis)));
    const yLength = length(yRaw);
    if (!(yLength > EPSILON)) {
        return null;
    }
    const yAxis = scale(yRaw, 1 / yLength);
    const zAxis = cross(xAxis, yAxis);
    const axes = { xAxis, yAxis, zAxis };

    const eyeMiddle = scale(add(leftEye, rightEye), 0.5);
    const d = sub(eyeMiddle, bridge);
    const anchor = add(bridge, add(scale(xAxis, dot(d, xAxis)), scale(yAxis, dot(d, yAxis))));

    const values = [...anchor, ...xAxis, ...yAxis, ...zAxis, eyeSpan];
    if (!values.every(Number.isFinite)) {
        return null;
    }
    // Scale as if the eye corners were those of the reference face.
    return { anchor, pxPerCm: eyeSpan / MODEL_EYE_SPAN, ...axes, ...anglesFromAxes(axes) };
}

function validInput(landmarks, width, height) {
    return Boolean(landmarks) && landmarks.length >= MIN_LANDMARK_COUNT && width > 0 && height > 0;
}

/**
 * Weighted least-squares similarity transform: the rotation R, scale s and
 * translation t that minimise sum(weight * |s R model + t - target|^2)
 * (Horn 1987, rotation from the unit quaternion; Umeyama 1991 for the scale).
 * Returns { columns: R's columns, scale, translation, error } or null.
 */
export function fitSimilarity(pairs) {
    let total = 0;
    let mc = [0, 0, 0];
    let tc = [0, 0, 0];
    for (const { model, target, weight } of pairs) {
        total += weight;
        mc = add(mc, scale(model, weight));
        tc = add(tc, scale(target, weight));
    }
    if (!(total > EPSILON)) {
        return null;
    }
    mc = scale(mc, 1 / total);
    tc = scale(tc, 1 / total);

    // S[i][j] = sum(weight * model'[i] * target'[j]) over centred points.
    const S = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
    let modelSpread = 0;
    for (const { model, target, weight } of pairs) {
        const a = sub(model, mc);
        const b = sub(target, tc);
        modelSpread += weight * dot(a, a);
        for (let i = 0; i < 3; i++) {
            for (let j = 0; j < 3; j++) {
                S[i][j] += weight * a[i] * b[j];
            }
        }
    }
    if (!(modelSpread > EPSILON)) {
        return null;
    }
    const [[xx, xy, xz], [yx, yy, yz], [zx, zy, zz]] = S;
    const N = [
        [xx + yy + zz, yz - zy, zx - xz, xy - yx],
        [yz - zy, xx - yy - zz, xy + yx, zx + xz],
        [zx - xz, xy + yx, -xx + yy - zz, yz + zy],
        [xy - yx, zx + xz, yz + zy, -xx - yy + zz]
    ];
    const q = largestEigenvector(N);
    if (!q) {
        return null;
    }
    const [w, x, y, z] = q;
    const columns = [
        [w * w + x * x - y * y - z * z, 2 * (x * y + w * z), 2 * (x * z - w * y)],
        [2 * (x * y - w * z), w * w - x * x + y * y - z * z, 2 * (y * z + w * x)],
        [2 * (x * z + w * y), 2 * (y * z - w * x), w * w - x * x - y * y + z * z]
    ];
    const rotateModel = (v) => rotate({ xAxis: columns[0], yAxis: columns[1], zAxis: columns[2] }, v);

    let correlation = 0;
    for (const { model, target, weight } of pairs) {
        correlation += weight * dot(rotateModel(sub(model, mc)), sub(target, tc));
    }
    const s = correlation / modelSpread;
    if (!(s > EPSILON)) {
        return null;
    }
    const translation = sub(tc, scale(rotateModel(mc), s));

    let squared = 0;
    for (const { model, target, weight } of pairs) {
        const d = sub(add(scale(rotateModel(model), s), translation), target);
        squared += weight * dot(d, d);
    }
    return { columns, scale: s, translation, error: Math.sqrt(squared / total) };
}

/** Unit eigenvector of the largest eigenvalue of a symmetric 4x4 matrix (Jacobi rotations). */
function largestEigenvector(matrix) {
    const a = matrix.map((row) => row.slice());
    const v = [[1, 0, 0, 0], [0, 1, 0, 0], [0, 0, 1, 0], [0, 0, 0, 1]];
    for (let sweep = 0; sweep < 50; sweep++) {
        let off = 0;
        for (let p = 0; p < 3; p++) {
            for (let r = p + 1; r < 4; r++) off += a[p][r] * a[p][r];
        }
        if (off < 1e-30) break;
        for (let p = 0; p < 3; p++) {
            for (let r = p + 1; r < 4; r++) {
                if (Math.abs(a[p][r]) < 1e-300) continue;
                const theta = (a[r][r] - a[p][p]) / (2 * a[p][r]);
                const t = Math.sign(theta || 1) / (Math.abs(theta) + Math.sqrt(theta * theta + 1));
                const c = 1 / Math.sqrt(t * t + 1);
                const s = t * c;
                for (let k = 0; k < 4; k++) {
                    const akp = a[k][p];
                    const akr = a[k][r];
                    a[k][p] = c * akp - s * akr;
                    a[k][r] = s * akp + c * akr;
                }
                for (let k = 0; k < 4; k++) {
                    const apk = a[p][k];
                    const ark = a[r][k];
                    a[p][k] = c * apk - s * ark;
                    a[r][k] = s * apk + c * ark;
                }
                for (let k = 0; k < 4; k++) {
                    const vkp = v[k][p];
                    const vkr = v[k][r];
                    v[k][p] = c * vkp - s * vkr;
                    v[k][r] = s * vkp + c * vkr;
                }
            }
        }
    }
    let best = 0;
    for (let i = 1; i < 4; i++) {
        if (a[i][i] > a[best][best]) best = i;
    }
    const q = [v[0][best], v[1][best], v[2][best], v[3][best]];
    const n = Math.hypot(...q);
    if (!(n > EPSILON) || !q.every(Number.isFinite)) {
        return null;
    }
    return q.map((value) => value / n);
}

/** A pose rebuilt from (smoothed) anchor, scale and angles. */
export function poseFromAngles({ anchor, pxPerCm, yaw, pitch, roll }) {
    return { anchor, pxPerCm, ...axesFromAngles(yaw, pitch, roll), yaw, pitch, roll };
}

/**
 * Where the glasses go: a column-major 4x4 matrix for three.js (x right,
 * y up, z towards the viewer, one unit per pixel) that maps the glasses
 * model, built one unit wide with the frame centre at the origin, onto the
 * face. The model is scaled the same way in all directions, so the glasses
 * pictures keep their proportions. Also returns the frame width in pixels.
 *   options.frameWidthMm  total frame width in mm
 *   options.offset        {x, y, z} shift of the frame centre in mm (y: down)
 */
export function placeGlasses(pose, options = {}) {
    const frameWidthMm = options.frameWidthMm ?? GLASSES_DEFAULTS.frameWidthMm;
    const offset = { ...GLASSES_DEFAULTS.offset, ...(options.offset || {}) };
    const pxPerMm = pose.pxPerCm / 10;
    const width = frameWidthMm * pxPerMm;
    const centre = add(pose.anchor, scale(rotate(pose, [offset.x, offset.y, offset.z]), pxPerMm));

    // three.js space is image space with y and z flipped: S = diag(1, -1, -1).
    // The model's own frame is the face frame flipped the same way, so the
    // rotation part is S R S.
    const flip = (v) => [v[0], -v[1], -v[2]];
    const x = flip(pose.xAxis);
    const y = scale(flip(pose.yAxis), -1);
    const z = scale(flip(pose.zAxis), -1);
    const c = flip(centre);
    const matrix = [
        x[0] * width, x[1] * width, x[2] * width, 0,
        y[0] * width, y[1] * width, y[2] * width, 0,
        z[0] * width, z[1] * width, z[2] * width, 0,
        c[0], c[1], c[2], 1
    ];
    return { width, centre, matrix };
}

/** Apply a column-major 4x4 matrix to a point. */
export function transformPoint(matrix, p) {
    return [
        matrix[0] * p[0] + matrix[4] * p[1] + matrix[8] * p[2] + matrix[12],
        matrix[1] * p[0] + matrix[5] * p[1] + matrix[9] * p[2] + matrix[13],
        matrix[2] * p[0] + matrix[6] * p[1] + matrix[10] * p[2] + matrix[14]
    ];
}
