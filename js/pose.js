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
// Pitch is measured against the forehead-to-chin line, so a real face that
// looks straight into the camera reads a few degrees; the glasses ride with
// that frame, so this does not move them.
// The rotation from the face frame to image space is
//   R = Ry(-yaw) * Rx(-pitch) * Rz(roll)
// with the usual right-handed axis rotations.

export const LANDMARKS = Object.freeze({
    RIGHT_EYE_OUTER: 33,   // subject's right eye, outer corner (image left)
    LEFT_EYE_OUTER: 263,   // subject's left eye, outer corner (image right)
    NOSE_BRIDGE: 168,      // between the eyes, where the glasses rest
    FOREHEAD: 10,
    CHIN: 152,
    NOSE_TIP: 1
});

// The face mesh has 468 points, 478 with the iris points.
export const MIN_LANDMARK_COUNT = 468;

export const GLASSES_DEFAULTS = Object.freeze({
    // Frame width as a multiple of the distance between the outer eye corners
    // (about 90 mm for an adult; a frame is about 130-140 mm wide).
    widthToEyeSpan: 1.45,
    // Extra offset of the frame centre in the face frame, in frame widths:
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
 * Head pose from one face's landmarks.
 *
 * Returns null when the landmarks cannot give a pose.
 *   anchor   image-space point where the centre of the frame goes: the depth
 *            of the nose bridge, at the height and sideways position of the
 *            middle of the outer eye corners
 *   eyeSpan  3D distance between the outer eye corners in pixels; it does
 *            not shrink when the head turns
 *   xAxis, yAxis, zAxis  the face frame in image space (orthonormal)
 *   yaw, pitch, roll     see the top of this file
 */
export function estimatePose(landmarks, width, height) {
    if (!landmarks || landmarks.length < MIN_LANDMARK_COUNT || !(width > 0) || !(height > 0)) {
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
    return { anchor, eyeSpan, ...axes, ...anglesFromAxes(axes) };
}

/** A pose rebuilt from (smoothed) anchor, eye span and angles. */
export function poseFromAngles({ anchor, eyeSpan, yaw, pitch, roll }) {
    return { anchor, eyeSpan, ...axesFromAngles(yaw, pitch, roll), yaw, pitch, roll };
}

/**
 * Where the glasses go: a column-major 4x4 matrix for three.js (x right,
 * y up, z towards the viewer, one unit per pixel) that maps the glasses
 * model, built one unit wide with the frame centre at the origin, onto the
 * face. Also returns the frame width in pixels.
 */
export function placeGlasses(pose, options = {}) {
    const widthToEyeSpan = options.widthToEyeSpan ?? GLASSES_DEFAULTS.widthToEyeSpan;
    const offset = { ...GLASSES_DEFAULTS.offset, ...(options.offset || {}) };
    const width = pose.eyeSpan * widthToEyeSpan;
    const centre = add(pose.anchor, scale(rotate(pose, [offset.x, offset.y, offset.z]), width));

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
