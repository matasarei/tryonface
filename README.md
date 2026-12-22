# Eyewear virtual try-on

[![Tests](https://github.com/matasarei/tryonface/actions/workflows/test.yml/badge.svg)](https://github.com/matasarei/tryonface/actions/workflows/test.yml)
[![Live demo](https://img.shields.io/badge/demo-live-brightgreen)](https://matasarei.github.io/tryonface/)
[![Licence: GPL-3.0](https://img.shields.io/github/license/matasarei/tryonface)](LICENSE)

Try glasses on in your browser, using your camera. It is a static HTML5 page with no build step.
**Live page: https://matasarei.github.io/tryonface/**

![screen](https://cloud.githubusercontent.com/assets/6638367/5941609/cd68db14-a71a-11e4-8d1c-67040e522287.jpg)

* [MediaPipe Face Landmarker](https://ai.google.dev/edge/mediapipe/solutions/vision/face_landmarker) finds the face
  and the head pose.
* [three.js](https://threejs.org/) only draws the glasses.

The first version of this project used clmtrackr. It is kept as the tag
[`v1-clmtrackr`](https://github.com/matasarei/tryonface/tree/v1-clmtrackr).

## Privacy
The camera picture is processed in your browser only. It is never uploaded or stored.
Only the libraries and the face model are downloaded (see [Licence](#licence)).

## Run locally
The camera needs `https` or `localhost`, and modules do not load from `file://`. Serve the folder:

```
npm run serve
```

(the same as `python3 -m http.server 8000`) and open http://localhost:8000/. Add `?debug=1` to start with the
debug view on. The page needs an internet connection: MediaPipe and three.js are loaded from a CDN.

## Frame size
The **Frame width** slider sets the width of the frame in mm (110-165, default 150). It is scaled by the
fitted head, which is taken to be of average adult size, so the right value depends on the wearer's head as well
as on the frame, and it is not simply the width printed in a size guide. To match real glasses, wear them,
set the slider until the virtual frame covers them, and note the value.

In the debug view a **Height** slider moves the frame down (+) or up (-) the face in mm.
Both can be set in the address too: `?width=140&height=2`.

## Debug view
Tick **Debug** (or open the page with `?debug=1`) to see:
* frame rate and tracking time per frame;
* the face landmarks, the points the pose is fitted to, and the head axes;
* yaw, pitch and roll, the head scale, the frame width and the fit error;
* how far the glasses moved in the last second, as drawn and straight from the fit without smoothing.
  Hold the head still and blink, squint, raise the brows or talk to see what moves them;
* switches for smoothing, and for the hidden head shape that covers the far temple.

## How it works
* `js/tracker.js` runs the face landmarker on each new camera frame.
* `js/pose.js` fits a rigid reference shape to the 3D landmarks (rotation, uniform scale and position)
  and places the glasses. Like real glasses, the pose rests only on parts of the face that expressions do not move:
  the nose bridge and ridge, the temples and the sides of the head next to the ears (`js/face-model.js`).
  The eyes, brows, forehead, cheeks, mouth, jaw and chin are left out, so blinking, talking or raising the
  brows barely moves the glasses. The size follows the fitted head, so it does not shrink when the head turns.
* `js/filter.js` smooths the pose with a One Euro filter. Smoothing is not free: at 30 fps the glasses trail
  a turn that starts from rest by up to about 38 ms at 15 degrees per second, 19 ms at 60 and 9 ms at 240.
  The settings are in `POSE_SMOOTHING` and the numbers in `test/filter.test.mjs`.
* `js/renderer.js` draws the glasses with three.js in an orthographic camera that matches the video pixels.
  The temples end where they bend down behind the ear and fade out when seen almost edge-on.
* `js/camera.js` and `js/tryon-face.js` handle the camera (also a refused, missing or busy one) and tie it all together.

## Tests
No packages are needed. The tests run on Node 20, 22, 24 and 26, locally and in
[GitHub Actions](.github/workflows/test.yml):

```
npm test
```

* `test/pose.test.mjs`: pose and placement on a synthetic face (MediaPipe's canonical mesh turned by known
  angles), with made-up blinks, squints, raised brows and an open mouth that must not move the glasses.
* `test/filter.test.mjs`: the smoothing filter, its delay and what it leaves of jitter.
* `test/camera.test.mjs`: starting and stopping the camera, also in quick succession, with a fake camera.
* `test/debug.test.mjs`: the movement meter of the debug view.

## Licence
This project is licensed under [GPL-3.0](LICENSE).

`js/face-model.js` and `test/fixtures/canonical-face.mjs` contain data from
[MediaPipe](https://github.com/google-ai-edge/mediapipe) (the canonical face model), which is licensed under
Apache-2.0. The licence text is in [`LICENSES/Apache-2.0.txt`](LICENSES/Apache-2.0.txt).

The page loads [three.js](https://threejs.org/) (MIT) and `@mediapipe/tasks-vision` (Apache-2.0) from a CDN,
and the face model from Google's MediaPipe storage. They are not part of this repository.
