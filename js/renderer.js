// Draws the glasses over the video with three.js.
//
// The camera is orthographic and one unit is one video pixel, so the matrix
// from placeGlasses() puts the glasses exactly on the tracked face. The model
// is one unit wide: a front plane and two temples going back from its ends.
// An invisible head shape (a box) writes only depth, so the temple on the far side
// of the head is hidden when the head turns.
//
// The temples end where their image starts to bend down: that hook sits
// behind the ear, where the camera cannot see it. Drawn, it hung over the
// ear on a turned head, and on a face looking ahead it was squeezed into a
// broken red line under the hinge. The textures are mipmapped and filtered
// anisotropically, because the temples are mostly seen at a steep angle, and
// a temple seen almost edge-on fades out instead of flickering.

import * as THREE from 'three';

export const MODEL_DEFAULTS = Object.freeze({
    // Temple length as a multiple of the frame width, for the whole image.
    templeLength: 0.95,
    // Share of the temple image, from the hinge, that is drawn: up to where
    // the temple bends down behind the ear (about 0.74 frame widths).
    templeEnd: 0.78,
    // A temple fades out below this angle (degrees) between its plane and
    // the line of sight; it is gone at the first value, fully there at the second.
    templeFade: Object.freeze([2, 6]),
    // Head shape that hides the far temple when the head turns: a box in frame
    // widths, in the model's frame (x right, y up, z towards the viewer,
    // origin at the frame centre). A face is flat in front and wide right
    // behind it, which a box matches better than an ellipsoid. It stays inside
    // the temples (|x| < 0.5), so it never hides the near temple, and behind
    // the front of the frame (z < 0); it is longer than the temples.
    occluder: Object.freeze({ centre: [0, -0.12, -0.71], size: [0.96, 1.15, 1.18] })
});

function loadTexture(loader, url, anisotropy) {
    return new Promise((resolve, reject) => {
        loader.load(url, (texture) => {
            texture.colorSpace = THREE.SRGBColorSpace;
            texture.minFilter = THREE.LinearMipmapLinearFilter;
            texture.generateMipmaps = true;
            texture.anisotropy = anisotropy;
            resolve(texture);
        }, undefined, () => reject(new Error(`Cannot load ${url}`)));
    });
}

function aspect(texture) {
    return texture.image.height / texture.image.width;
}

/**
 * Opacity of the temples for a placement matrix (column-major). The temples
 * lie in the model's y-z plane, so the sine of the angle between that plane
 * and the line of sight (the view z axis) is the z part of the model's x axis.
 */
export function templeOpacity(matrix, [goneDeg, fullDeg]) {
    const x = [matrix[0], matrix[1], matrix[2]];
    const facing = Math.abs(x[2]) / Math.hypot(x[0], x[1], x[2]);
    const gone = Math.sin(goneDeg * Math.PI / 180);
    const full = Math.sin(fullDeg * Math.PI / 180);
    const t = Math.min(1, Math.max(0, (facing - gone) / (full - gone)));
    return t * t * (3 - 2 * t);
}

export class GlassesRenderer {
    constructor(canvas, model = {}) {
        this.model = { ...MODEL_DEFAULTS, ...model };
        this.renderer = new THREE.WebGLRenderer({ canvas, alpha: true, antialias: true });
        this.renderer.setClearColor(0x000000, 0);
        this.renderer.setPixelRatio(window.devicePixelRatio || 1);
        this.scene = new THREE.Scene();
        this.camera = new THREE.OrthographicCamera(0, 1, 0, -1, 1, 10000);
        this.camera.position.set(0, 0, 5000);
        this.glasses = new THREE.Group();
        this.glasses.matrixAutoUpdate = false;
        this.glasses.visible = false;
        this.scene.add(this.glasses);
        this.showOccluder = false;
    }

    /** Load the front, left and right images (left/right: the wearer's sides, seen from outside). */
    async load(images) {
        const loader = new THREE.TextureLoader();
        const anisotropy = this.renderer.capabilities.getMaxAnisotropy();
        const [front, left, right] = await Promise.all([
            loadTexture(loader, images.front, anisotropy),
            loadTexture(loader, images.left, anisotropy),
            loadTexture(loader, images.right, anisotropy)
        ]);
        const material = (map) => new THREE.MeshBasicMaterial({
            map, transparent: true, alphaTest: 0.05, side: THREE.DoubleSide
        });

        const frontHeight = aspect(front);
        const frontMesh = new THREE.Mesh(new THREE.PlaneGeometry(1, frontHeight), material(front));
        this.glasses.add(frontMesh);

        // The temple images have the hinge at the top; line it up with the top of the frame.
        const length = this.model.templeLength;
        const end = this.model.templeEnd;
        const templeY = (tex) => frontHeight / 2 - (aspect(tex) * length) / 2;
        // A plane for the part of the temple image from the hinge to `end`;
        // hingeAtLeft says on which side of the image the hinge is.
        const templeGeometry = (tex, hingeAtLeft) => {
            const geometry = new THREE.PlaneGeometry(length * end, aspect(tex) * length);
            const uv = geometry.attributes.uv;
            for (let i = 0; i < uv.count; i++) {
                const u = uv.getX(i);
                uv.setX(i, hingeAtLeft ? u * end : 1 - end + u * end);
            }
            return geometry;
        };

        // The wearer's left temple is at image right (+x). Its image has the
        // hinge on the left, so the texture runs from front to back.
        const leftMesh = new THREE.Mesh(templeGeometry(left, true), material(left));
        leftMesh.rotation.y = Math.PI / 2;
        leftMesh.position.set(0.5, templeY(left), -length * end / 2);
        this.glasses.add(leftMesh);

        // The wearer's right temple: hinge on the right of its image.
        const rightMesh = new THREE.Mesh(templeGeometry(right, false), material(right));
        rightMesh.rotation.y = -Math.PI / 2;
        rightMesh.position.set(-0.5, templeY(right), -length * end / 2);
        this.glasses.add(rightMesh);
        this.temples = [leftMesh, rightMesh];

        this.occluderMaterial = new THREE.MeshBasicMaterial({ colorWrite: false });
        const { centre, size } = this.model.occluder;
        const box = new THREE.BoxGeometry(...size);
        const occluder = new THREE.Mesh(box, this.occluderMaterial);
        occluder.position.set(...centre);
        occluder.renderOrder = -1; // write depth before the glasses are drawn
        this.glasses.add(occluder);
        // Debug outline of the same box; the box itself stays invisible.
        this.occluderOutline = new THREE.Mesh(box, new THREE.MeshBasicMaterial({ color: 0x00ffff, wireframe: true }));
        this.occluderOutline.position.set(...centre);
        this.occluderOutline.visible = false;
        this.glasses.add(this.occluderOutline);
    }

    /** Match the video's size in pixels. */
    setSize(width, height) {
        this.renderer.setSize(width, height, false);
        this.camera.left = 0;
        this.camera.right = width;
        this.camera.top = 0;
        this.camera.bottom = -height;
        this.camera.updateProjectionMatrix();
    }

    /** Debug aid: draw the head shape as a wireframe. */
    setOccluderVisible(visible) {
        if (this.occluderOutline) this.occluderOutline.visible = visible;
    }

    /** Draw the glasses with the matrix from placeGlasses(), or hide them with null. */
    render(matrix) {
        if (matrix) {
            this.glasses.matrix.fromArray(matrix);
            this.glasses.matrixWorldNeedsUpdate = true;
            this.glasses.visible = true;
            const opacity = templeOpacity(matrix, this.model.templeFade);
            for (const temple of this.temples || []) {
                temple.material.opacity = opacity;
                temple.visible = opacity > 0;
            }
        } else {
            this.glasses.visible = false;
        }
        this.renderer.render(this.scene, this.camera);
    }

    dispose() {
        this.renderer.dispose();
    }
}
