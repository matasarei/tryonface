// Face tracking with MediaPipe Face Landmarker (@mediapipe/tasks-vision).
// Runs in the browser (WebAssembly, GPU when available). Camera frames are
// passed to it in memory and are never sent anywhere; only the library and
// the model file are downloaded.

// Pinned: change these together, and keep index.html's import map in step.
export const TASKS_VISION_VERSION = '1.5.0';
export const WASM_BASE_URL = `https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@${TASKS_VISION_VERSION}/wasm`;
export const MODEL_URL = 'https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task';

// The WebAssembly module prints its log lines through console.error, so even
// "INFO: Created TensorFlow Lite XNNPACK delegate for CPU." shows as an error.
// It takes its own reference to console.error once, while it is created, so
// for that moment only, pass a function that sends info lines to console.info
// and warning lines to console.warn. Everything else still goes to
// console.error, and console.error itself is put back straight after.
const LOG_LEVELS = [
    [/^(INFO: |I\d{4} )/, 'info'],
    [/^(WARNING: |W\d{4} )/, 'warn']
];

async function withLibraryLogLevels(create) {
    const original = console.error;
    console.error = function (...args) {
        const first = args[0];
        if (typeof first === 'string') {
            for (const [pattern, level] of LOG_LEVELS) {
                if (pattern.test(first)) {
                    console[level](...args);
                    return;
                }
            }
        }
        original.apply(console, args);
    };
    try {
        return await create();
    } finally {
        console.error = original;
    }
}

export class FaceTracker {
    static async create({ preferGpu = true } = {}) {
        // Loaded here rather than imported at the top so that a blocked CDN
        // gives a clear status instead of a page that does nothing.
        const { FaceLandmarker, FilesetResolver } = await import('@mediapipe/tasks-vision');
        const fileset = await FilesetResolver.forVisionTasks(WASM_BASE_URL);
        const delegates = preferGpu ? ['GPU', 'CPU'] : ['CPU'];
        let lastError = null;
        for (const delegate of delegates) {
            try {
                const landmarker = await withLibraryLogLevels(() => FaceLandmarker.createFromOptions(fileset, {
                    baseOptions: { modelAssetPath: MODEL_URL, delegate },
                    runningMode: 'VIDEO',
                    numFaces: 1,
                    outputFaceBlendshapes: false,
                    outputFacialTransformationMatrixes: false
                }));
                return new FaceTracker(landmarker, delegate);
            } catch (error) {
                lastError = error;
            }
        }
        throw lastError;
    }

    constructor(landmarker, delegate) {
        this.landmarker = landmarker;
        this.delegate = delegate;
        this.lastTimestamp = -1;
    }

    /**
     * Landmarks of the first face in the current video frame, or null.
     * Also returns how long the model took, in milliseconds.
     */
    detect(video, nowMs) {
        // Timestamps must increase strictly, or the task rejects the frame.
        const timestamp = Math.max(nowMs, this.lastTimestamp + 1);
        this.lastTimestamp = timestamp;
        const started = performance.now();
        const result = this.landmarker.detectForVideo(video, timestamp);
        const ms = performance.now() - started;
        const landmarks = result.faceLandmarks && result.faceLandmarks.length ? result.faceLandmarks[0] : null;
        return { landmarks, ms };
    }

    close() {
        if (this.landmarker) {
            this.landmarker.close();
            this.landmarker = null;
        }
    }
}
