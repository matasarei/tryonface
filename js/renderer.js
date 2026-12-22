// Draws the glasses over the video with three.js.
//
// The camera is orthographic and one unit is one video pixel, so the matrix
// from placeGlasses() puts the glasses exactly on the tracked face. The model
// is one unit wide: a front plane and two temples going back from its ends.
// An invisible head shape (a box) writes only depth, so the temple on the far side
// of the head is hidden when the head turns.
//
// The front is as wide as the chosen frame, but the temples and the head
// shape belong to the head: their sizes are in mm of the fitted head and do
// not grow with a wider frame. setFrameWidth() converts them to frame widths.
//
// The temples end where their image starts to bend down: that hook sits
// behind the ear, where the camera cannot see it. Drawn, it hung over the
// ear on a turned head, and on a face looking ahead it was squeezed into a
// broken red line under the hinge. The textures are mipmapped and filtered
// anisotropically, because the temples are mostly seen at a steep angle, and
// a temple seen almost edge-on fades out instead of flickering.

import * as THREE from 'three';
import { GLASSES_DEFAULTS } from './pose.js';

export const MODEL_DEFAULTS = Object.freeze({
    // Length of the whole temple image in mm, hinge to tip.
    templeLengthMm: 128,
    // Share of the temple image, from the hinge, that is drawn: up to where
    // the temple bends down behind the ear, 100 mm behind the front. That is
    // where it ended in the live test at 0945815 (frame 136 mm), next to the ear.
    templeEnd: 0.78,
    // A temple fades out below this angle (degrees) between its plane and
    // the line of sight; it is gone at the first value, fully there at the second.
    templeFade: Object.freeze([2, 6]),
    // Head shape that hides the far temple when the head turns: a box in mm,
    // in the model's frame (x right, y up, z towards the viewer, origin at the
    // frame centre). A face is flat in front and wide right behind it, which a
    // box matches better than an ellipsoid. It is behind the front of the
    // frame (z < 0) and longer than the temples. It is as wide as the head
    // at the ears (153 mm on the reference face), but kept `occluderGapMm`
    // inside the temples, so it never hides the near temple; the temples
    // rest against the head, so with most frames the gap decides.
    occluder: Object.freeze({ centre: [0, -16, -92], size: [153, 149, 153] }),
    occluderGapMm: 3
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
        this.frameWidthMm = GLASSES_DEFAULTS.frameWidthMm;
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

        this.frontHeight = frontHeight;
        const end = this.model.templeEnd;
        // A plane for the part of the temple image from the hinge to `end`,
        // for a temple 1 unit long (scaled in setFrameWidth); hingeAtLeft says
        // on which side of the image the hinge is.
        const templeGeometry = (tex, hingeAtLeft) => {
            const geometry = new THREE.PlaneGeometry(end, aspect(tex));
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
        leftMesh.userData = { side: 1, aspect: aspect(left) };
        this.glasses.add(leftMesh);

        // The wearer's right temple: hinge on the right of its image.
        const rightMesh = new THREE.Mesh(templeGeometry(right, false), material(right));
        rightMesh.rotation.y = -Math.PI / 2;
        rightMesh.userData = { side: -1, aspect: aspect(right) };
        this.glasses.add(rightMesh);
        this.temples = [leftMesh, rightMesh];

        // A unit box, scaled in setFrameWidth.
        const box = new THREE.BoxGeometry(1, 1, 1);
        this.occluder = new THREE.Mesh(box, new THREE.MeshBasicMaterial({ colorWrite: false }));
        this.occluder.renderOrder = -1; // write depth before the glasses are drawn
        this.glasses.add(this.occluder);
        // Debug outline of the same box; the box itself stays invisible.
        this.occluderOutline = new THREE.Mesh(box, new THREE.MeshBasicMaterial({ color: 0x00ffff, wireframe: true }));
        this.occluderOutline.visible = false;
        this.glasses.add(this.occluderOutline);
        this.setFrameWidth(this.frameWidthMm);
    }

    /**
     * Total frame width in mm. The front is the frame, one unit wide; the
     * temples and the head shape are in mm of the head, so in frame widths
     * they get shorter when the frame gets wider.
     */
    setFrameWidth(mm) {
        this.frameWidthMm = mm;
        if (!this.temples) return;
        const perMm = 1 / mm;
        const length = this.model.templeLengthMm * perMm;
        const end = this.model.templeEnd;
        for (const temple of this.temples) {
            const { side, aspect: templeAspect } = temple.userData;
            temple.scale.setScalar(length);
            // Hinge at the frame's end, temple top level with the frame top.
            temple.position.set(side * 0.5, this.frontHeight / 2 - (templeAspect * length) / 2, -length * end / 2);
        }
        const { centre, size } = this.model.occluder;
        const width = Math.min(size[0], mm - 2 * this.model.occluderGapMm);
        for (const box of [this.occluder, this.occluderOutline]) {
            box.scale.set(width * perMm, size[1] * perMm, size[2] * perMm);
            box.position.set(centre[0] * perMm, centre[1] * perMm, centre[2] * perMm);
        }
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
