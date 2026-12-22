// The rigid reference shape that the head pose is fitted to.
//
// Real glasses rest on the nose and the ears, so their position, size and
// angle must come from the parts of the face that expressions do not move.
// The points below are those parts of MediaPipe's canonical face model: the
// nose bridge and ridge, and the temples and the sides of the head next to
// the ears. Left out on purpose: the eyes and eyelids (blinking, squinting),
// the brows and the forehead (its skin moves when the brows go up), the
// cheeks (smiling, squinting), the mouth, the jaw and the chin (talking,
// opening the mouth), and the nose tip (it moves with the upper lip).
// The sides of the head give the fit its height and width, the nose ridge
// its depth.
//
// MediaPipe's own facial transformation matrix is not used: its fit gives the
// eye corners (33, 133, 263, 362), the jaw (136, 365) and the lower cheeks
// (205, 425) a large weight, so it moves with blinks and with the mouth.
//
// Coordinates: canonical_face_model.obj from
// https://github.com/google-ai-edge/mediapipe
// (mediapipe/modules/face_geometry/data), Copyright The MediaPipe Authors,
// Apache License 2.0. Centimetres; x towards the subject's left, y up,
// z out of the face.

const CANONICAL = Object.freeze({
    // Nose bridge and ridge, down to above the nose tip.
    168: [0, 3.271027, 5.236015],
    6: [0, 2.473255, 5.788627],
    197: [0, 1.728369, 6.316750],
    195: [0, 1.059413, 6.774605],
    // Sides of the head in front of the ears and the temples, both sides.
    234: [-7.664182, 0.673132, -2.435867],
    454: [7.664182, 0.673132, -2.435867],
    127: [-7.743095, 2.364999, -2.005167],
    356: [7.743095, 2.364999, -2.005167],
    162: [-7.555811, 4.106811, -0.991917],
    389: [7.555811, 4.106811, -0.991917],
    21: [-7.087960, 5.434801, 0.099620],
    251: [7.087960, 5.434801, 0.099620],
    54: [-6.279331, 6.615427, 1.425850],
    284: [6.279331, 6.615427, 1.425850],
    // Not fitted; they only define the glasses' frame below.
    10: [0, 8.261778, 4.481535],
    33: [-4.445859, 2.663991, 3.173422],
    263: [4.445859, 2.663991, 3.173422],
    152: [0, -9.403378, 4.264492]
});

// Weight of each fitted point. With the upper forehead as well, a synthetic
// brow raise moved the glasses 0.6 px; without it, 0.2 px, for 0.28 px
// instead of 0.23 px of noise (test/pose.test.mjs).
export const FIT_WEIGHTS = Object.freeze({
    168: 1, 6: 1, 197: 1, 195: 1,
    234: 1, 454: 1, 127: 1, 356: 1, 162: 1, 389: 1, 21: 1, 251: 1, 54: 1, 284: 1
});

const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const scale = (a, s) => [a[0] * s, a[1] * s, a[2] * s];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const unit = (a) => scale(a, 1 / Math.hypot(a[0], a[1], a[2]));
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];

// Canonical point in the face frame of pose.js (x to the subject's left, y down, z into the head).
const face = (index) => {
    const [x, y, z] = CANONICAL[index];
    return [x, -y, -z];
};

// The glasses' frame on the canonical face, built the same way as before the
// rigid fit (x along the outer eye corners, y from forehead to chin), so a
// neutral face gives exactly the same placement as before.
const xAxis = unit(sub(face(263), face(33)));
const down = sub(face(152), face(10));
const yAxis = unit(sub(down, scale(xAxis, dot(down, xAxis))));
const zAxis = cross(xAxis, yAxis);
// Frame centre: the depth of the nose bridge, at the height and sideways
// position of the middle of the outer eye corners.
const bridge = face(168);
const eyeMiddle = scale(add(face(33), face(263)), 0.5);
const toEyes = sub(eyeMiddle, bridge);
const anchor = add(bridge, add(scale(xAxis, dot(toEyes, xAxis)), scale(yAxis, dot(toEyes, yAxis))));

/** Distance between the outer eye corners of the model (cm). */
export const MODEL_EYE_SPAN = Math.hypot(...sub(face(263), face(33)));

/**
 * The fitted points in the glasses' frame, origin at the frame centre:
 * [{ index, point: [x, y, z], weight }].
 */
export const FIT_POINTS = Object.freeze(Object.entries(FIT_WEIGHTS).map(([index, weight]) => {
    const d = sub(face(Number(index)), anchor);
    return Object.freeze({ index: Number(index), point: [dot(d, xAxis), dot(d, yAxis), dot(d, zAxis)], weight });
}));
