// CameraSession with a fake camera and a fake video element that behaves
// like Chrome's: play() is rejected with AbortError when the video is paused
// or given another source before playback starts.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CameraSession, cameraErrorStatus } from '../js/camera.js';

const tick = (ms = 0) => new Promise((resolve) => setTimeout(resolve, ms));

function abortError() {
    const e = new Error('The play() request was interrupted.');
    e.name = 'AbortError';
    return e;
}

class FakeVideo {
    constructor() {
        this._src = null;
        this.loads = 0;     // bumps on every pause() or new source
        this.paused = true;
    }
    get srcObject() { return this._src; }
    set srcObject(value) { this._src = value; this.loads++; this.paused = true; }
    pause() { this.loads++; this.paused = true; }
    play() {
        const load = this.loads;
        const src = this._src;
        return tick(5).then(() => {
            if (this.loads !== load || !src) throw abortError();
            this.paused = false;
        });
    }
}

class FakeStream {
    constructor(name) {
        this.name = name;
        this.tracks = [{ readyState: 'live', stop() { this.readyState = 'ended'; } }];
    }
    getTracks() { return this.tracks; }
    getVideoTracks() { return this.tracks; }
    get live() { return this.tracks.some((t) => t.readyState === 'live'); }
}

/** getUserMedia whose answers are released by hand, in any order. */
function fakeCamera() {
    const requests = [];
    let count = 0;
    return {
        requests,
        getUserMedia() {
            const stream = new FakeStream(`stream${++count}`);
            let resolve, reject;
            const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
            requests.push({ stream, grant: () => resolve(stream), refuse: (e) => reject(e) });
            return promise;
        }
    };
}

test('open plays the camera in the video', async () => {
    const video = new FakeVideo();
    const cam = fakeCamera();
    const session = new CameraSession(video, cam);
    const opening = session.open();
    cam.requests[0].grant();
    const stream = await opening;
    assert.equal(stream, cam.requests[0].stream);
    assert.equal(video.srcObject, stream);
    assert.equal(video.paused, false);
    session.close();
    assert.equal(video.srcObject, null);
    assert.equal(stream.live, false);
});

for (const order of ['first answer first', 'second answer first']) {
    test(`Start, Stop, Start with no gap (${order}) ends on the second stream`, async () => {
        const video = new FakeVideo();
        const cam = fakeCamera();
        const session = new CameraSession(video, cam);
        const first = session.open();
        session.close();
        const second = session.open();
        const [a, b] = cam.requests;
        if (order === 'first answer first') { a.grant(); await tick(); b.grant(); } else { b.grant(); await tick(); a.grant(); }
        const [r1, r2] = await Promise.all([first, second]);
        assert.equal(r1, null, 'the cancelled start gives up quietly');
        assert.equal(r2, b.stream);
        assert.equal(video.srcObject, b.stream, 'the video keeps the newer stream');
        assert.equal(video.paused, false);
        assert.equal(a.stream.live, false, 'the cancelled stream is stopped');
        assert.equal(b.stream.live, true);
    });
}

test('Start, Stop, Start while the first start is already playing', async () => {
    const video = new FakeVideo();
    const cam = fakeCamera();
    const session = new CameraSession(video, cam);
    const first = session.open();
    cam.requests[0].grant();
    await tick(); // first stream is attached, play() pending
    session.close();
    const second = session.open();
    cam.requests[1].grant();
    const [r1, r2] = await Promise.all([first, second]);
    assert.equal(r1, null);
    assert.equal(r2, cam.requests[1].stream);
    assert.equal(video.srcObject, r2);
    assert.equal(video.paused, false);
    assert.equal(cam.requests[0].stream.live, false);
});

test('many Start/Stop presses with no gaps end on the last stream only', async () => {
    const video = new FakeVideo();
    const cam = fakeCamera();
    const session = new CameraSession(video, cam);
    const opens = [];
    for (let i = 0; i < 5; i++) {
        opens.push(session.open());
        if (i < 4) session.close();
    }
    // Answers arrive in a mixed order.
    for (const i of [2, 0, 4, 1, 3]) { cam.requests[i].grant(); await tick(1); }
    const results = await Promise.all(opens);
    assert.deepEqual(results.map((r) => r && r.name), [null, null, null, null, 'stream5']);
    assert.equal(video.srcObject, cam.requests[4].stream);
    assert.equal(video.paused, false);
    assert.deepEqual(cam.requests.map((r) => r.stream.live), [false, false, false, false, true]);
});

test('Stop while the browser is still asking leaves nothing running', async () => {
    const video = new FakeVideo();
    const cam = fakeCamera();
    const session = new CameraSession(video, cam);
    const opening = session.open();
    session.close();
    cam.requests[0].grant();
    assert.equal(await opening, null);
    assert.equal(video.srcObject, null);
    assert.equal(cam.requests[0].stream.live, false);
});

test('a refusal is reported only for the latest start', async () => {
    const video = new FakeVideo();
    const cam = fakeCamera();
    const session = new CameraSession(video, cam);
    const denied = Object.assign(new Error('Permission denied'), { name: 'NotAllowedError' });

    const stale = session.open();
    session.close();
    cam.requests[0].refuse(denied);
    assert.equal(await stale, null);

    const current = session.open();
    cam.requests[1].refuse(denied);
    await assert.rejects(current, { name: 'NotAllowedError' });
    assert.equal(cameraErrorStatus(denied), 'camera-denied');
});

test('a failed play() for the latest start cleans up and is reported', async () => {
    const video = new FakeVideo();
    video.play = () => Promise.reject(Object.assign(new Error('no'), { name: 'NotReadableError' }));
    const cam = fakeCamera();
    const session = new CameraSession(video, cam);
    const opening = session.open();
    cam.requests[0].grant();
    await assert.rejects(opening, { name: 'NotReadableError' });
    assert.equal(video.srcObject, null);
    assert.equal(cam.requests[0].stream.live, false);
});
