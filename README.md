# Eyewear virtual try-on
Simple video-based eyewear virtual try-on (static HTML5 demo, no build step).

Powered by:
* MediaPipe Face Landmarker (`@mediapipe/tasks-vision` 1.5.0, Apache-2.0) https://ai.google.dev/edge/mediapipe/solutions/vision/face_landmarker
* three.js 0.187.0 (MIT) https://threejs.org/

Both are loaded from jsDelivr at pinned versions (see the import map in `index.html` and `js/tracker.js`);
the face model is loaded from Google's MediaPipe model storage.

![screen](https://cloud.githubusercontent.com/assets/6638367/5941609/cd68db14-a71a-11e4-8d1c-67040e522287.jpg)

## Privacy
The camera picture is processed in the browser only. It is never uploaded or stored.

## Run locally
The camera needs `https` or `localhost`, and modules do not load from `file://`. Serve the folder:

```
python3 -m http.server 8000
```

and open http://localhost:8000/ (add `?debug=1` to start with the debug view on).

## Debug view
Tick **Debug** (or open the page with `?debug=1`) to see:
* frame rate and tracking time per frame (average and maximum over the last second);
* the face landmarks, the key points used for the pose, and the head axes
  (red: towards the wearer's left, green: up the face, blue: where the face looks);
* yaw, pitch and roll, eye span and frame width;
* a switch to turn smoothing off (the glasses then follow without filter delay but jitter more),
  and one to show the head shape that hides the far temple.

## How it works
* `js/tracker.js` runs the face landmarker on each new camera frame.
* `js/pose.js` turns the 3D landmarks into a head pose (eye corners, nose bridge, forehead and chin)
  and places the glasses; the size comes from the 3D distance between the outer eye corners,
  so it does not shrink when the head turns.
* `js/filter.js` smooths the pose with a One Euro filter. Smoothing is not free: at 30 fps, when the head
  starts turning the glasses trail by up to about 38 / 19 / 9 ms at 15 / 60 / 240 degrees per second
  (sideways movement: 38 / 21 / 10 ms at 40 / 170 / 670 px/s). The settings and these numbers are in
  `POSE_SMOOTHING` and `test/filter.test.mjs`.
* `js/renderer.js` draws the glasses with three.js in an orthographic camera that matches the video pixels.

## Tests
The pose and placement maths have tests with known landmarks (Node 20 or later, no packages needed):

```
npm test
```

## Live examples
* https://matasarei.github.io/tryonface/
