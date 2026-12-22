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

## Frame size
The **Frame width** slider sets the total width of the frame in mm. It is scaled by the fitted head,
which is taken to be of average adult size, so it does not depend on the eye corners, and the pictures
keep their proportions. The default of 150 mm was chosen in a live test against real glasses on a real
face. Because the head scale assumes an average head, the right value depends on the wearer's head as
well as on the frame, so it is not simply the width printed in a size guide. As background: size guides
put adult frames at about 129-140 mm (medium to extra large in the LensCrafters size advisor), and
136 mm looked too small in that test. The temples and the hidden head shape keep their size in mm when
the frame gets wider.
To match real glasses, wear them, set the slider until the virtual frame covers them, and note the
value. In the debug view a **Height** slider moves the frame down (+) or up (-) the face in mm.
Both can be set in the address too: `?width=140&height=2`.

## Debug view
Tick **Debug** (or open the page with `?debug=1`) to see:
* frame rate and tracking time per frame (average and maximum over the last second);
* the face landmarks, the points the pose is fitted to (yellow), and the head axes
  (red: towards the wearer's left, green: up the face, blue: where the face looks);
* yaw, pitch and roll, the head scale (px per cm), the frame width and the fit error;
* how far the glasses moved in the last second (centre and width in px, angle in degrees, peak to peak):
  as drawn, and straight from the fit without smoothing.
  Hold the head still and blink, squint, raise the brows or talk to see what that moves;
* a switch to turn smoothing off (the glasses then follow without filter delay but jitter more),
  and one to show the head shape that hides the far temple.

## How it works
* `js/tracker.js` runs the face landmarker on each new camera frame.
* `js/pose.js` fits a rigid reference shape to the 3D landmarks (rotation, uniform scale and position,
  weighted least squares) and places the glasses. Like real glasses, the pose rests only on parts
  of the face that expressions do not move: the nose bridge and ridge, the temples and the sides of
  the head next to the ears (`js/face-model.js`, points from MediaPipe's canonical face model).
  Eyes, brows, forehead, cheeks, mouth, jaw and chin are left out, so expressions barely move the
  glasses. In the synthetic tests a blink, a squint and an open mouth do not move them at all, and
  raised brows move them 0.17 px. In a live test the glasses moved, within one second, 1.2 px and
  0.53 degrees while blinking (4.6 px and 0.74 degrees with a pose from the eye corners), and 5.3 px
  and 1.33 degrees while talking and raising the brows (6.2 px and 5.34 degrees), most likely
  because the head itself moved. The size follows the fitted head (frame width in mm times its
  scale), so it does not shrink when the head turns.
* `js/filter.js` smooths the pose with a One Euro filter. Smoothing is not free: at 30 fps, when the head
  starts turning the glasses trail by up to about 38 / 19 / 9 ms at 15 / 60 / 240 degrees per second
  (sideways movement: 38 / 21 / 10 ms at 40 / 170 / 670 px/s). The settings and these numbers are in
  `POSE_SMOOTHING` and `test/filter.test.mjs`.
* `js/renderer.js` draws the glasses with three.js in an orthographic camera that matches the video pixels.
  The temples end where they bend down behind the ear, and fade out when seen almost edge-on.

## Tests
Tested with Node 20, 22, 24 and 26, no packages needed:

```
npm test
```

* `test/pose.test.mjs`: pose and placement with known landmarks. The test faces are synthetic:
  MediaPipe's canonical face mesh turned by known angles (looking ahead, turned left and right,
  tilted, looking up and down, nearer and further), with made-up blinks, squints, raised brows and
  an open mouth that must not move the glasses.
* `test/filter.test.mjs`: the smoothing filter, its delay and what it leaves of jitter.
* `test/camera.test.mjs`: starting and stopping the camera, also in quick succession, with a fake camera.
* `test/debug.test.mjs`: the movement meter of the debug view.

## Live examples
* https://matasarei.github.io/tryonface/
