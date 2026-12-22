// Debug view for the live test: landmarks and pose axes drawn over the video,
// plus frame rate and tracking time. Text goes into an HTML panel, not onto
// the canvas, because the canvas is mirrored together with the video.

import { LANDMARKS, add, scale } from './pose.js';

const KEY_POINTS = Object.values(LANDMARKS);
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
        ctx.fillStyle = 'rgba(255, 40, 40, 0.95)';
        for (const index of KEY_POINTS) {
            const p = landmarks[index];
            if (!p) continue;
            ctx.beginPath();
            ctx.arc(p.x * w, p.y * h, 3.5, 0, 2 * Math.PI);
            ctx.fill();
        }
        if (!pose) return;
        const length = pose.eyeSpan * 0.6;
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
            ['Eye span', info.pose ? `${num(info.pose.eyeSpan)} px` : '-'],
            ['Frame width', info.frameWidth ? `${num(info.frameWidth)} px` : '-']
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
