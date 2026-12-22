// Ties camera, face tracker, pose maths, smoothing and rendering together.
//
// Each new camera frame is tracked once (requestVideoFrameCallback where the
// browser has it) and the glasses are drawn from that frame's landmarks, so
// the glasses never wait for a frame that is already shown.

import { openCamera, closeCamera, cameraErrorStatus } from './camera.js';
import { FaceTracker } from './tracker.js';
import { GlassesRenderer } from './renderer.js';
import { DebugView, FrameStats } from './debug.js';
import { FilterBank } from './filter.js';
import { estimatePose, placeGlasses, poseFromAngles, GLASSES_DEFAULTS } from './pose.js';

// One Euro settings: minCutoff in Hz (smoothness when still), beta (how fast
// it lets go when moving). Positions are in pixels, angles in radians.
const SMOOTHING = {
    x: { minCutoff: 1.5, beta: 0.02 },
    y: { minCutoff: 1.5, beta: 0.02 },
    z: { minCutoff: 1.5, beta: 0.02 },
    eyeSpan: { minCutoff: 0.5, beta: 0.01 },
    yaw: { minCutoff: 1, beta: 2 },
    pitch: { minCutoff: 1, beta: 2 },
    roll: { minCutoff: 1, beta: 2 }
};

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
        this.stream = null;
        this.running = false;
        this.frameRequest = null;
        this.smoothing = true;
        this.glassesOptions = { ...GLASSES_DEFAULTS };
        this.filters = new FilterBank(SMOOTHING);
        this.stats = new FrameStats();
        this.debug = new DebugView(options.debugCanvas, options.debugPanel);
        this.renderer = null;
        this.tracker = null;
        this.showOccluder = false;
        this.startId = 0;
        this.lastVideoTime = -1;
    }

    setStatus(status, error) {
        if (status === this.status) return;
        this.status = status;
        this.onStatus(status, error);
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
        const startId = ++this.startId;
        let stream;
        try {
            stream = await openCamera(this.video);
        } catch (error) {
            if (startId !== this.startId) return; // stopped while asking
            console.warn('Camera not started:', error.name, error.message);
            this.setStatus(cameraErrorStatus(error), error);
            return;
        }
        if (startId !== this.startId) {
            // Stop was pressed while the browser was asking for the camera.
            closeCamera(stream, this.video);
            return;
        }
        this.stream = stream;
        const [track] = stream.getVideoTracks();
        if (track) {
            track.addEventListener('ended', () => {
                if (this.running) {
                    this.stop();
                    this.setStatus(STATUS.CAMERA_ERROR, new Error('The camera stopped.'));
                }
            });
        }
        this.resize();
        this.filters.reset();
        this.stats.reset();
        this.running = true;
        this.setStatus(STATUS.SEARCHING);
        this.scheduleFrame();
    }

    stop() {
        this.startId++;
        this.running = false;
        this.cancelFrame();
        closeCamera(this.stream, this.video);
        this.stream = null;
        if (this.renderer) this.renderer.render(null);
        this.debug.clear();
        if (this.ready) this.setStatus(STATUS.READY);
    }

    setDebug(enabled) {
        this.debug.setEnabled(enabled);
        if (this.renderer) this.renderer.setOccluderVisible(enabled && this.showOccluder);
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
        if (pose) {
            if (this.smoothing) {
                const s = this.filters.filter({
                    x: pose.anchor[0], y: pose.anchor[1], z: pose.anchor[2],
                    eyeSpan: pose.eyeSpan, yaw: pose.yaw, pitch: pose.pitch, roll: pose.roll
                }, now);
                pose = poseFromAngles({ anchor: [s.x, s.y, s.z], eyeSpan: s.eyeSpan, yaw: s.yaw, pitch: s.pitch, roll: s.roll });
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
            this.debug.drawFrame(result.landmarks, pose);
            this.debug.showStats({
                status: this.status,
                videoSize: `${this.width} × ${this.height}`,
                delegate: this.tracker.delegate,
                ...this.stats.summary(),
                pose,
                frameWidth: placement && placement.width
            });
        }
        this.scheduleFrame();
    }
}
