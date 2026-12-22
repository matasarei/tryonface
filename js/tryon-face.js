// Ties camera, face tracker, pose maths, smoothing and rendering together.
//
// Each new camera frame is tracked once (requestVideoFrameCallback where the
// browser has it) and the glasses are drawn from that frame's landmarks, so
// the glasses never wait for a frame that is already shown.

import { CameraSession, cameraErrorStatus } from './camera.js';
import { FaceTracker } from './tracker.js';
import { GlassesRenderer } from './renderer.js';
import { DebugView, FrameStats, MotionStats } from './debug.js';
import { FilterBank, POSE_SMOOTHING } from './filter.js';
import { estimatePose, estimatePoseFromEyeCorners, placeGlasses, poseFromAngles, GLASSES_DEFAULTS } from './pose.js';

export const STATUS = Object.freeze({
    LOADING: 'loading',
    LOAD_ERROR: 'load-error',
    READY: 'ready',
    STARTING: 'starting',
    SEARCHING: 'searching',
    TRACKING: 'tracking',
    CAMERA_DENIED: 'camera-denied',
    CAMERA_MISSING: 'camera-missing',
    CAMERA_BUSY: 'camera-busy',
    CAMERA_ERROR: 'camera-error',
    TRACKING_ERROR: 'tracking-error'
});

export class TryOnFace {
    /**
     * @param {object} options
     * @param {HTMLElement} options.container  wraps the video and canvases; sized to the video
     * @param {HTMLVideoElement} options.video
     * @param {HTMLCanvasElement} options.overlay      glasses (WebGL)
     * @param {HTMLCanvasElement} options.debugCanvas  landmarks (2D)
     * @param {HTMLElement} options.debugPanel
     * @param {{front: string, left: string, right: string}} options.glasses  image URLs
     * @param {(status: string, error?: Error) => void} [options.onStatus]
     */
    constructor(options) {
        this.options = options;
        this.video = options.video;
        this.container = options.container;
        this.onStatus = options.onStatus || (() => {});
        this.status = null;
        this.camera = new CameraSession(options.video);
        this.running = false;
        this.frameRequest = null;
        this.smoothing = true;
        this.glassesOptions = { frameWidthMm: GLASSES_DEFAULTS.frameWidthMm, offset: { ...GLASSES_DEFAULTS.offset } };
        this.filters = new FilterBank(POSE_SMOOTHING);
        this.stats = new FrameStats();
        // Debug: how far the glasses moved in the last second, as drawn
        // (smoothed), straight from the fit, and with the old eye-corner method.
        this.motion = { drawn: new MotionStats(), fit: new MotionStats(), eyeCorners: new MotionStats() };
        this.debug = new DebugView(options.debugCanvas, options.debugPanel);
        this.renderer = null;
        this.tracker = null;
        this.showOccluder = false;
        this.lastVideoTime = -1;
    }

    setStatus(status, error) {
        if (status === this.status) return;
        this.status = status;
        if (!this.running) this.showIdleDebug();
        this.onStatus(status, error);
    }

    /** Debug panel while nothing is tracked: the status, no stale numbers. */
    showIdleDebug() {
        this.debug.clear();
        this.debug.showStats({ status: this.status, delegate: this.tracker && this.tracker.delegate });
    }

    /** Load the model and the glasses images. Call once. */
    async init() {
        this.setStatus(STATUS.LOADING);
        try {
            this.renderer = new GlassesRenderer(this.options.overlay);
            const [tracker] = await Promise.all([
                FaceTracker.create(),
                this.renderer.load(this.options.glasses)
            ]);
            this.tracker = tracker;
            this.setStatus(STATUS.READY);
        } catch (error) {
            console.warn('Try-on could not load:', error);
            this.setStatus(STATUS.LOAD_ERROR, error);
        }
    }

    get ready() {
        return Boolean(this.tracker && this.renderer);
    }

    async start() {
        if (!this.ready || this.running || this.status === STATUS.STARTING) return;
        this.setStatus(STATUS.STARTING);
        let stream;
        try {
            stream = await this.camera.open();
        } catch (error) {
            console.warn('Camera not started:', error.name, error.message);
            this.setStatus(cameraErrorStatus(error), error);
            return;
        }
        if (!stream) return; // Stop (or Stop and Start) was pressed meanwhile
        const [track] = stream.getVideoTracks();
        if (track) {
            track.addEventListener('ended', () => {
                if (this.running && this.camera.stream === stream) {
                    this.stop();
                    this.setStatus(STATUS.CAMERA_ERROR, new Error('The camera stopped.'));
                }
            });
        }
        this.resize();
        this.filters.reset();
        this.stats.reset();
        this.resetMotion();
        this.running = true;
        this.setStatus(STATUS.SEARCHING);
        this.scheduleFrame();
    }

    stop() {
        this.running = false;
        this.cancelFrame();
        this.camera.close();
        this.filters.reset();
        this.stats.reset();
        this.resetMotion();
        if (this.renderer) this.renderer.render(null);
        if (this.ready) this.setStatus(STATUS.READY);
        this.showIdleDebug();
    }

    resetMotion() {
        for (const stats of Object.values(this.motion)) stats.reset();
    }

    setDebug(enabled) {
        this.debug.setEnabled(enabled);
        if (!this.running) this.showIdleDebug();
        if (this.renderer) this.renderer.setOccluderVisible(enabled && this.showOccluder);
    }

    /** Total frame width in mm (size control). */
    setFrameWidth(mm) {
        this.glassesOptions.frameWidthMm = mm;
    }

    /** Move the frame down the face (negative: up), in mm (height control). */
    setFrameDrop(mm) {
        this.glassesOptions.offset = { ...this.glassesOptions.offset, y: mm };
    }

    setSmoothing(enabled) {
        this.smoothing = enabled;
        this.filters.reset();
    }

    setOccluderVisible(visible) {
        this.showOccluder = visible;
        if (this.renderer) this.renderer.setOccluderVisible(visible && this.debug.enabled);
    }

    resize() {
        const width = this.video.videoWidth || 640;
        const height = this.video.videoHeight || 480;
        this.width = width;
        this.height = height;
        this.container.style.aspectRatio = `${width} / ${height}`;
        this.renderer.setSize(width, height);
        this.debug.setSize(width, height);
    }

    scheduleFrame() {
        if (!this.running) return;
        if (typeof this.video.requestVideoFrameCallback === 'function') {
            const id = this.video.requestVideoFrameCallback(() => this.processFrame());
            this.frameRequest = { cancel: () => this.video.cancelVideoFrameCallback(id) };
        } else {
            // Without frame callbacks, poll once per display frame and skip
            // frames the camera has not replaced yet.
            const id = requestAnimationFrame(() => {
                if (this.video.currentTime === this.lastVideoTime) {
                    this.scheduleFrame();
                    return;
                }
                this.lastVideoTime = this.video.currentTime;
                this.processFrame();
            });
            this.frameRequest = { cancel: () => cancelAnimationFrame(id) };
        }
    }

    cancelFrame() {
        if (this.frameRequest) {
            this.frameRequest.cancel();
            this.frameRequest = null;
        }
    }

    processFrame() {
        this.frameRequest = null;
        if (!this.running) return;
        if (this.video.videoWidth !== this.width || this.video.videoHeight !== this.height) {
            this.resize();
        }
        const now = performance.now();
        let result;
        try {
            result = this.tracker.detect(this.video, now);
        } catch (error) {
            console.error('Face tracking failed:', error);
            this.stop();
            this.setStatus(STATUS.TRACKING_ERROR, error);
            return;
        }
        this.stats.add(now, result.ms);

        let pose = estimatePose(result.landmarks, this.width, this.height);
        let placement = null;
        if (this.debug.enabled) {
            const old = estimatePoseFromEyeCorners(result.landmarks, this.width, this.height);
            this.motion.fit.add(now, pose && placeGlasses(pose, this.glassesOptions));
            this.motion.eyeCorners.add(now, old && placeGlasses(old, this.glassesOptions));
        }
        if (pose) {
            if (this.smoothing) {
                const s = this.filters.filter({
                    x: pose.anchor[0], y: pose.anchor[1], z: pose.anchor[2],
                    pxPerCm: pose.pxPerCm, yaw: pose.yaw, pitch: pose.pitch, roll: pose.roll
                }, now);
                pose = {
                    ...poseFromAngles({ anchor: [s.x, s.y, s.z], pxPerCm: s.pxPerCm, yaw: s.yaw, pitch: s.pitch, roll: s.roll }),
                    fitError: pose.fitError
                };
            }
            placement = placeGlasses(pose, this.glassesOptions);
            this.setStatus(STATUS.TRACKING);
        } else {
            // Start fresh when the face comes back, instead of sliding over from where it left.
            this.filters.reset();
            this.setStatus(STATUS.SEARCHING);
        }
        this.renderer.render(placement ? placement.matrix : null);

        if (this.debug.enabled) {
            this.motion.drawn.add(now, placement);
            this.debug.drawFrame(result.landmarks, pose);
            this.debug.showStats({
                status: this.status,
                videoSize: `${this.width} × ${this.height}`,
                delegate: this.tracker.delegate,
                ...this.stats.summary(),
                pose,
                frameWidth: placement && placement.width,
                frameWidthMm: this.glassesOptions.frameWidthMm,
                motion: {
                    drawn: this.motion.drawn.summary(),
                    fit: this.motion.fit.summary(),
                    eyeCorners: this.motion.eyeCorners.summary()
                }
            });
        }
        this.scheduleFrame();
    }
}
