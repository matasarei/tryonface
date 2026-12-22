// Debug view for the live test: landmarks and pose axes drawn over the video,
// plus frame rate and tracking time. Text goes into an HTML panel, not onto
// the canvas, because the canvas is mirrored together with the video.

import { LANDMARKS, add, scale, sub, length, dot } from './pose.js';
import { FIT_POINTS } from './face-model.js';

const FIT_INDICES = FIT_POINTS.map((p) => p.index);
const EYE_CORNERS = [LANDMARKS.RIGHT_EYE_OUTER, LANDMARKS.LEFT_EYE_OUTER];
const WINDOW_MS = 1000;

export class FrameStats {
    constructor() {
        this.frames = [];
    }

    reset() {
        this.frames = [];
    }

    /** Record one processed frame: when it was processed and how long tracking took. */
    add(nowMs, trackingMs) {
        this.frames.push({ t: nowMs, ms: trackingMs });
        while (this.frames.length && this.frames[0].t < nowMs - WINDOW_MS) {
            this.frames.shift();
        }
    }

    summary() {
        const n = this.frames.length;
        if (n < 2) {
            return { fps: 0, trackingMs: n ? this.frames[0].ms : 0, trackingMsMax: n ? this.frames[0].ms : 0 };
        }
        const span = (this.frames[n - 1].t - this.frames[0].t) / 1000;
        const times = this.frames.map((f) => f.ms);
        return {
            fps: span > 0 ? (n - 1) / span : 0,
            trackingMs: times.reduce((a, b) => a + b, 0) / n,
            trackingMsMax: Math.max(...times)
        };
    }
}

/**
 * How far the glasses moved over the last second, peak to peak: the frame
 * centre in pixels, the frame width in pixels and the largest rotation
 * between any two frames in degrees. Hold the head still and blink: these
 * numbers are the movement the blink causes.
 */
export class MotionStats {
    constructor() {
        this.samples = [];
    }

    reset() {
        this.samples = [];
    }

    /** Record a placement from placeGlasses(); null (no face) starts over. */
    add(nowMs, placement) {
        if (!placement) {
            this.reset();
            return;
        }
        const m = placement.matrix;
        const unit = (v) => scale(v, 1 / length(v));
        this.samples.push({
            t: nowMs,
            centre: placement.centre,
            width: placement.width,
            axes: [unit([m[0], m[1], m[2]]), unit([m[4], m[5], m[6]]), unit([m[8], m[9], m[10]])]
        });
        while (this.samples.length && this.samples[0].t < nowMs - WINDOW_MS) {
            this.samples.shift();
        }
    }

    summary() {
        const n = this.samples.length;
        if (n < 2) return null;
        let centre = 0;
        let rotation = 0;
        let minWidth = Infinity;
        let maxWidth = -Infinity;
        for (let i = 0; i < n; i++) {
            const a = this.samples[i];
            minWidth = Math.min(minWidth, a.width);
            maxWidth = Math.max(maxWidth, a.width);
            for (let j = i + 1; j < n; j++) {
                const b = this.samples[j];
                const d = sub(a.centre, b.centre);
                centre = Math.max(centre, Math.hypot(d[0], d[1]));
                const trace = dot(a.axes[0], b.axes[0]) + dot(a.axes[1], b.axes[1]) + dot(a.axes[2], b.axes[2]);
                rotation = Math.max(rotation, Math.acos(Math.min(1, Math.max(-1, (trace - 1) / 2))));
            }
        }
        return { centre, width: maxWidth - minWidth, rotation: rotation * 180 / Math.PI };
    }
}

export class DebugView {
    constructor(canvas, panel) {
        this.canvas = canvas;
        this.ctx = canvas.getContext('2d');
        this.panel = panel;
        this.enabled = false;
    }

    setEnabled(enabled) {
        this.enabled = enabled;
        this.canvas.hidden = !enabled;
        this.panel.hidden = !enabled;
        if (!enabled) this.clear();
    }

    setSize(width, height) {
        this.canvas.width = width;
        this.canvas.height = height;
    }

    clear() {
        this.ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
    }

    /** Draw landmarks (normalised) and the pose axes (image space). */
    drawFrame(landmarks, pose) {
        if (!this.enabled) return;
        const { ctx } = this;
        const w = this.canvas.width;
        const h = this.canvas.height;
        this.clear();
        if (!landmarks) return;

        ctx.fillStyle = 'rgba(0, 255, 0, 0.6)';
        for (const p of landmarks) {
            ctx.fillRect(p.x * w - 1, p.y * h - 1, 2, 2);
        }
        // Yellow: the points the pose is fitted to. Red: the eye corners,
        // which the pose no longer uses (they move when you blink).
        const dots = (indices, colour, radius) => {
            ctx.fillStyle = colour;
            for (const index of indices) {
                const p = landmarks[index];
                if (!p) continue;
                ctx.beginPath();
                ctx.arc(p.x * w, p.y * h, radius, 0, 2 * Math.PI);
                ctx.fill();
            }
        };
        dots(FIT_INDICES, 'rgba(255, 220, 0, 0.95)', 3.5);
        dots(EYE_CORNERS, 'rgba(255, 40, 40, 0.95)', 2.5);
        if (!pose) return;
        const length = pose.pxPerCm * 5;
        const axis = (dir, colour) => {
            const end = add(pose.anchor, scale(dir, length));
            ctx.strokeStyle = colour;
            ctx.lineWidth = 2;
            ctx.beginPath();
            ctx.moveTo(pose.anchor[0], pose.anchor[1]);
            ctx.lineTo(end[0], end[1]);
            ctx.stroke();
        };
        axis(pose.xAxis, '#ff3030');              // towards the wearer's left
        axis(scale(pose.yAxis, -1), '#30ff30');   // up the face
        axis(scale(pose.zAxis, -1), '#3080ff');   // where the face looks
    }

    showStats(info) {
        if (!this.enabled) return;
        const deg = (r) => (typeof r === 'number' ? (r * 180 / Math.PI).toFixed(1) : '-');
        const motion = (m) => (m
            ? `${m.centre.toFixed(1)} px, width ${m.width.toFixed(1)} px, ${m.rotation.toFixed(2)}°` : '-');
        const num = (v, d = 1) => (typeof v === 'number' && Number.isFinite(v) ? v.toFixed(d) : '-');
        const rows = [
            ['Status', info.status],
            ['Video', info.videoSize || '-'],
            ['Delegate', info.delegate || '-'],
            ['Frame rate', typeof info.fps === 'number' ? `${num(info.fps)} fps` : '-'],
            ['Tracking time', typeof info.trackingMs === 'number'
                ? `${num(info.trackingMs)} ms (max ${num(info.trackingMsMax)} ms)` : '-'],
            ['Face', info.pose ? 'found' : 'none'],
            ['Yaw / pitch / roll', info.pose ? `${deg(info.pose.yaw)}° / ${deg(info.pose.pitch)}° / ${deg(info.pose.roll)}°` : '-'],
            ['Head scale', info.pose ? `${num(info.pose.pxPerCm, 2)} px per cm` : '-'],
            ['Frame width', info.frameWidth ? `${num(info.frameWidth)} px (${num(info.frameWidthMm, 0)} mm)` : '-'],
            ['Fit error', info.pose && typeof info.pose.fitError === 'number' ? `${num(info.pose.fitError)} px` : '-'],
            ['Moved in 1 s, drawn', motion(info.motion && info.motion.drawn)],
            ['Moved in 1 s, fit', motion(info.motion && info.motion.fit)],
            ['Moved in 1 s, eye corners (old)', motion(info.motion && info.motion.eyeCorners)]
        ];
        this.panel.replaceChildren(...rows.map(([name, value]) => {
            const row = document.createElement('div');
            const label = document.createElement('span');
            label.textContent = `${name}: `;
            row.append(label, String(value ?? '-'));
            return row;
        }));
    }
}
