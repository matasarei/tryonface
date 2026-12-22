// Camera for one <video> element. The stream is shown in the video and read
// by the face tracker in this page only; it is never uploaded or stored.
//
// Start and Stop can be pressed faster than the browser hands out a camera,
// so every open() is numbered. An open() that a later open() or close() has
// overtaken cleans up only its own stream, never the video element, which by
// then may show the newer stream.

function cameraConstraints({ width = 640, height = 480 } = {}) {
    return {
        video: { facingMode: 'user', width: { ideal: width }, height: { ideal: height } },
        audio: false
    };
}

function browserGetUserMedia(constraints) {
    if (typeof navigator === 'undefined' || !navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
        const error = new Error('This browser cannot use a camera here. Open the page over https or from localhost.');
        error.name = 'NotSupportedError';
        return Promise.reject(error);
    }
    return navigator.mediaDevices.getUserMedia(constraints);
}

function stopTracks(stream) {
    stream.getTracks().forEach((track) => track.stop());
}

export class CameraSession {
    /**
     * @param {HTMLVideoElement} video
     * @param {object} [options]
     * @param {(constraints: MediaStreamConstraints) => Promise<MediaStream>} [options.getUserMedia]  for tests
     */
    constructor(video, { getUserMedia = browserGetUserMedia } = {}) {
        this.video = video;
        this.getUserMedia = getUserMedia;
        this.stream = null;
        this.openId = 0;
    }

    /**
     * Ask for the camera and play it in the video. Resolves to the stream, or
     * to null when close() or a newer open() came first. Throws only when
     * this is still the latest open().
     */
    async open(size) {
        const id = ++this.openId;
        this.release();
        let stream;
        try {
            stream = await this.getUserMedia(cameraConstraints(size));
        } catch (error) {
            if (id !== this.openId) return null;
            throw error;
        }
        if (id !== this.openId) {
            stopTracks(stream); // overtaken while the browser was asking; the video is not ours
            return null;
        }
        this.stream = stream;
        this.video.srcObject = stream;
        try {
            await this.video.play();
        } catch (error) {
            // When overtaken, whoever overtook has already released this stream.
            if (id !== this.openId) return null;
            this.release();
            throw error;
        }
        return id === this.openId ? stream : null;
    }

    /** Stop the camera, and make any open() still in progress give up. */
    close() {
        this.openId++;
        this.release();
    }

    release() {
        const stream = this.stream;
        this.stream = null;
        if (!stream) return;
        stopTracks(stream);
        if (this.video.srcObject === stream) {
            this.video.pause();
            this.video.srcObject = null;
        }
    }
}

/** A status name for a getUserMedia or play() error. */
export function cameraErrorStatus(error) {
    switch (error && error.name) {
        case 'NotAllowedError':
        case 'SecurityError':
            return 'camera-denied';
        case 'NotFoundError':
        case 'OverconstrainedError':
            return 'camera-missing';
        case 'NotReadableError':
        case 'AbortError':
            return 'camera-busy';
        default:
            return 'camera-error';
    }
}
