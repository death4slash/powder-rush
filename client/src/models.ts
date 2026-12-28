// Low-poly models built from simple shapes in code: original, tiny, nothing to download.
import * as THREE from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import { SKINS } from "../../shared/protocol.ts";

/** Paint a geometry one colour (vertex colours), flat-shaded, ready to merge. */
export function paint(geo: THREE.BufferGeometry, color: number, m?: THREE.Matrix4): THREE.BufferGeometry {
  let g = geo.index ? geo.toNonIndexed() : geo;
  if (m) g.applyMatrix4(m);
  g.deleteAttribute("uv");
  g.computeVertexNormals();
  const c = new THREE.Color(color);
  const n = g.getAttribute("position").count;
  const arr = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  g.setAttribute("color", new THREE.BufferAttribute(arr, 3));
  return g;
}
const at = (x: number, y: number, z: number, rx = 0, ry = 0, rz = 0, sx = 1, sy = 1, sz = 1) =>
  new THREE.Matrix4().compose(new THREE.Vector3(x, y, z), new THREE.Quaternion().setFromEuler(new THREE.Euler(rx, ry, rz)), new THREE.Vector3(sx, sy, sz));
const merge = (parts: THREE.BufferGeometry[]) => mergeGeometries(parts, false)!;

export const vertexMat = new THREE.MeshLambertMaterial({ vertexColors: true });

// ---------- scenery ----------
export function treeGeometry(): THREE.BufferGeometry {
  const green = 0x2f6b4f, dark = 0x245a40, snow = 0xf2f6fb;
  return merge([
    paint(new THREE.CylinderGeometry(0.22, 0.32, 1.4, 5), 0x6b4a2f, at(0, 0.7, 0)),
    paint(new THREE.ConeGeometry(2.1, 2.6, 7), dark, at(0, 2.2, 0)),
    paint(new THREE.ConeGeometry(1.75, 0.5, 7), snow, at(0, 2.9, 0)),
    paint(new THREE.ConeGeometry(1.6, 2.2, 7), green, at(0, 3.5, 0, 0, 0.4)),
    paint(new THREE.ConeGeometry(1.3, 0.45, 7), snow, at(0, 4.1, 0, 0, 0.4)),
    paint(new THREE.ConeGeometry(1.05, 1.9, 7), dark, at(0, 4.7, 0, 0, 0.8)),
    paint(new THREE.ConeGeometry(0.55, 0.8, 7), snow, at(0, 5.5, 0, 0, 0.8)),
  ]);
}
export function rockGeometry(): THREE.BufferGeometry {
  return merge([
    paint(new THREE.IcosahedronGeometry(1, 0), 0x7d8794, at(0, 0.35, 0, 0.3, 0.2, 0, 1, 0.8, 1.1)),
    paint(new THREE.IcosahedronGeometry(0.85, 0), 0xf4f8ff, at(0.05, 0.62, 0.05, 0.2, 0.6, 0, 0.9, 0.45, 0.95)),
  ]);
}
export function snowmanGeometry(): THREE.BufferGeometry {
  const white = 0xf8fbff;
  return merge([
    paint(new THREE.IcosahedronGeometry(0.85, 1), white, at(0, 0.7, 0)),
    paint(new THREE.IcosahedronGeometry(0.6, 1), white, at(0, 1.55, 0)),
    paint(new THREE.IcosahedronGeometry(0.42, 1), white, at(0, 2.15, 0)),
    paint(new THREE.ConeGeometry(0.08, 0.45, 5), 0xff7b1c, at(0, 2.15, 0.55, Math.PI / 2)),
    paint(new THREE.BoxGeometry(0.08, 0.08, 0.05), 0x222222, at(-0.14, 2.28, 0.38)),
    paint(new THREE.BoxGeometry(0.08, 0.08, 0.05), 0x222222, at(0.14, 2.28, 0.38)),
    paint(new THREE.CylinderGeometry(0.46, 0.46, 0.14, 10), 0x2b9348, at(0, 1.86, 0)),
    paint(new THREE.CylinderGeometry(0.03, 0.03, 0.9, 4), 0x6b4a2f, at(-0.75, 1.65, 0, 0, 0, 1.0)),
    paint(new THREE.CylinderGeometry(0.03, 0.03, 0.9, 4), 0x6b4a2f, at(0.75, 1.65, 0, 0, 0, -1.0)),
  ]);
}
/** One metre long along x; instances stretch it to the log's span. */
export function logGeometry(): THREE.BufferGeometry {
  return merge([
    paint(new THREE.CylinderGeometry(0.45, 0.45, 1, 7), 0x7a5230, at(0, 0.42, 0, 0, 0, Math.PI / 2)),
    paint(new THREE.BoxGeometry(1, 0.12, 0.5), 0xf4f8ff, at(0, 0.86, 0)),
  ]);
}
export function poleGeometry(): THREE.BufferGeometry {
  return merge([
    paint(new THREE.CylinderGeometry(0.06, 0.06, 1.6, 5), 0xff6b35, at(0, 0.8, 0)),
    paint(new THREE.CylinderGeometry(0.07, 0.07, 0.3, 5), 0x1d3557, at(0, 1.45, 0)),
  ]);
}
export function coinGeometry(): THREE.BufferGeometry {
  return merge([
    paint(new THREE.CylinderGeometry(0.45, 0.45, 0.1, 14), 0xffc93c, at(0, 0, 0, Math.PI / 2)),
    paint(new THREE.CylinderGeometry(0.28, 0.28, 0.12, 14), 0xffe28a, at(0, 0, 0, Math.PI / 2)),
  ]);
}
export const coinMat = new THREE.MeshLambertMaterial({ vertexColors: true, emissive: 0x6b4a00 });

// ---------- a rider on a sled ----------
export interface RiderModel {
  /** yaw, slope pitch and lean go here */
  root: THREE.Group;
  /** flips and crash tumbles go here (pivots around the rider's middle) */
  spin: THREE.Group;
  dispose(): void;
}

/** Facing -z. The board sits on the snow at y = 0. */
export function makeRider(skinIndex: number): RiderModel {
  const s = SKINS[skinIndex] ?? SKINS[0];
  const skinTone = 0xf2c9a0;
  const geo = merge([
    // sled: board, curled nose, runners, side rails
    paint(new THREE.BoxGeometry(0.95, 0.1, 1.7), s.sled, at(0, 0.22, 0.05)),
    paint(new THREE.BoxGeometry(0.95, 0.1, 0.5), s.sled, at(0, 0.38, -0.95, 0.9)),
    paint(new THREE.BoxGeometry(0.95, 0.1, 0.25), s.sled, at(0, 0.6, -1.08, 1.8)),
    paint(new THREE.BoxGeometry(0.07, 0.08, 1.8), s.trim, at(-0.4, 0.08, 0)),
    paint(new THREE.BoxGeometry(0.07, 0.08, 1.8), s.trim, at(0.4, 0.08, 0)),
    paint(new THREE.BoxGeometry(0.06, 0.18, 0.08), s.trim, at(-0.4, 0.13, -0.5)),
    paint(new THREE.BoxGeometry(0.06, 0.18, 0.08), s.trim, at(0.4, 0.13, -0.5)),
    paint(new THREE.BoxGeometry(0.06, 0.18, 0.08), s.trim, at(-0.4, 0.13, 0.55)),
    paint(new THREE.BoxGeometry(0.06, 0.18, 0.08), s.trim, at(0.4, 0.13, 0.55)),
    // rider sitting, legs forward
    paint(new THREE.BoxGeometry(0.22, 0.2, 0.75), 0x2b2d42, at(-0.15, 0.4, -0.3)),
    paint(new THREE.BoxGeometry(0.22, 0.2, 0.75), 0x2b2d42, at(0.15, 0.4, -0.3)),
    paint(new THREE.BoxGeometry(0.24, 0.2, 0.28), 0x3a2618, at(-0.15, 0.42, -0.72)),
    paint(new THREE.BoxGeometry(0.24, 0.2, 0.28), 0x3a2618, at(0.15, 0.42, -0.72)),
    paint(new THREE.CylinderGeometry(0.3, 0.36, 0.75, 8), s.jacket, at(0, 0.78, 0.2, -0.25)),
    paint(new THREE.TorusGeometry(0.2, 0.08, 5, 10), s.trim, at(0, 1.13, 0.12, Math.PI / 2 - 0.25)),
    paint(new THREE.BoxGeometry(0.16, 0.05, 0.42), s.trim, at(0.12, 1.08, 0.42, -0.6, 0.2)),
    // arms reaching for the sides
    paint(new THREE.BoxGeometry(0.14, 0.14, 0.6), s.jacket, at(-0.38, 0.75, -0.05, 0.5, 0.25)),
    paint(new THREE.BoxGeometry(0.14, 0.14, 0.6), s.jacket, at(0.38, 0.75, -0.05, 0.5, -0.25)),
    paint(new THREE.BoxGeometry(0.15, 0.13, 0.15), 0x2b2d42, at(-0.43, 0.55, -0.32)),
    paint(new THREE.BoxGeometry(0.15, 0.13, 0.15), 0x2b2d42, at(0.43, 0.55, -0.32)),
    // head, goggles, hat with pompom
    paint(new THREE.IcosahedronGeometry(0.26, 1), skinTone, at(0, 1.38, 0.08)),
    paint(new THREE.BoxGeometry(0.44, 0.1, 0.12), 0x222222, at(0, 1.42, -0.12)),
    paint(new THREE.BoxGeometry(0.34, 0.07, 0.04), 0x7fdbff, at(0, 1.42, -0.19)),
    paint(new THREE.SphereGeometry(0.28, 9, 5, 0, Math.PI * 2, 0, Math.PI / 2), s.hat, at(0, 1.47, 0.08)),
    paint(new THREE.CylinderGeometry(0.29, 0.29, 0.08, 9), s.trim, at(0, 1.48, 0.08)),
    paint(new THREE.IcosahedronGeometry(0.1, 0), s.trim === s.hat ? 0xffffff : s.trim, at(0, 1.78, 0.12)),
  ]);
  geo.translate(0, -0.6, 0); // pivot around the middle for flips
  const mat = skinIndex === 6 ? new THREE.MeshLambertMaterial({ vertexColors: true, emissive: 0x2a1d00 }) : vertexMat;
  const mesh = new THREE.Mesh(geo, mat);
  const spin = new THREE.Group();
  spin.position.y = 0.6;
  spin.add(mesh);
  const root = new THREE.Group();
  root.rotation.order = "YXZ";
  root.add(spin);
  return { root, spin, dispose: () => { geo.dispose(); if (mat !== vertexMat) mat.dispose(); } };
}

/** A soft round shadow under each sled, so you can tell how high you are. */
export const shadowGeo = new THREE.CircleGeometry(0.9, 16).rotateX(-Math.PI / 2);
export const shadowMat = new THREE.MeshBasicMaterial({ color: 0x1b2a4a, transparent: true, opacity: 0.28, depthWrite: false });

/** A banner with big text, for the start and finish arches. */
export function bannerTexture(text: string, checker: boolean): THREE.CanvasTexture {
  const c = document.createElement("canvas");
  c.width = 512; c.height = 96;
  const g = c.getContext("2d")!;
  if (checker) {
    for (let x = 0; x < 32; x++) for (let y = 0; y < 6; y++) { g.fillStyle = (x + y) % 2 ? "#111" : "#fff"; g.fillRect(x * 16, y * 16, 16, 16); }
    g.fillStyle = "rgba(255,255,255,0.85)"; g.fillRect(150, 14, 212, 68);
    g.fillStyle = "#111";
  } else {
    g.fillStyle = "#1d3557"; g.fillRect(0, 0, 512, 96);
    g.fillStyle = "#ffc93c";
  }
  g.font = "bold 56px system-ui, sans-serif";
  g.textAlign = "center"; g.textBaseline = "middle";
  g.fillText(text, 256, 50);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}
