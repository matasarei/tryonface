// Camera helpers. The stream is shown in a <video> element and read by the
// face tracker in this page only; it is never uploaded or stored.

export async function openCamera(video, { width = 640, height = 480 } = {}) {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
        const error = new Error('This browser cannot use a camera here. Open the page over https or from localhost.');
        error.name = 'NotSupportedError';
        throw error;
    }
    const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: 'user', width: { ideal: width }, height: { ideal: height } },
        audio: false
    });
    video.srcObject = stream;
    try {
        await video.play();
    } catch (error) {
        closeCamera(stream, video);
        throw error;
    }
    return stream;
}

export function closeCamera(stream, video) {
    if (stream) {
        stream.getTracks().forEach((track) => track.stop());
    }
    if (video) {
        video.pause();
        video.srcObject = null;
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
