// Source of ../flow3d.js. Build: npm i three@0.180 esbuild, then
//   npx esbuild hub/src/flow3d.js --bundle --format=esm --minify --legal-comments=inline --outfile=hub/flow3d.js
// Flow picture in 3D (mount(root, data) -> {dispose}), built as ONE mesh with ONE material so a settled frame is a single draw call.
// main is a rail on a slab, PRs are tubes that leave it and come back, issues are beads floating
// above, turning points are glass walls. Hover, dimming and the timeline sweep are done in the
// shader from per-vertex ids, so they add no draw calls. Labels are HTML.
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';

export function mount(root, D, opts = {}) {
const $ = (s) => root.querySelector(s);
const stage = $('.f3-stage'), tip = $('.f3-tip'), labels = $('.f3-labels'), stat = $('.f3-stat');
const DAY = 86400000, now = Date.parse(D.now);
const COL = { todo: 0x5a7cf5, wait: 0xf0a52a, check: 0xa27ae8, done: 0x1fb86a, main: 0xf2f5ff, bad: 0xff6b6b, slab: 0x151c30, grid: 0x33406a, dash: 0x7c88a8, stem: 0x9aa6c8 };
const SN = { todo: '할 일', wait: '머지 대기', check: '완료 확인', done: '해결' };
const fmt = (t) => { const d = new Date(t); return `${d.getMonth() + 1}/${d.getDate()}`; };

// ---------- layout: x is time, y is up, z is depth ----------
const prs = D.prs.map((p) => ({ ...p, a: Date.parse(p.t0), b: p.t1 ? Date.parse(p.t1) : now }));
const first = Math.min(...prs.map((p) => p.a), ...D.issues.map((i) => Date.parse(i.t)));
const start = Math.max(now - 30 * DAY, Math.min(now - 7 * DAY, first - DAY / 2));
const WX = 19, X0 = -WX / 2;
const X = (t) => X0 + (Math.max(start, Math.min(now, t)) - start) / (now - start) * WX;
const ends = [];
for (const p of prs.filter((p) => p.k === 'merged')) {
  const a = X(p.a), b = Math.max(X(p.b), a + 0.3);
  let i = ends.findIndex((e) => e + 0.18 <= a); if (i < 0) { ends.push(0); i = ends.length - 1; }
  ends[i] = b; p.lane = i; p.xa = a; p.xb = b;
}
const NL = Math.max(1, ends.length);
const DZ = Math.min(0.3, 6.4 / NL), DY = Math.min(0.11, 2.4 / NL);
for (const p of prs) if (p.k === 'merged') { p.y = 0.42 + p.lane * DY; p.z = -(0.55 + p.lane * DZ); }
const opens = prs.filter((p) => p.k === 'open');
opens.forEach((p, j) => { if (p.lane == null) p.lane = j; });
const NO = Math.max(1, ...opens.map((p) => p.lane + 1)), OZ = Math.min(0.7, 5.6 / NO), OY = Math.min(0.45, 3.2 / NO);
opens.forEach((p) => { p.xa = X(p.a); p.xb = X(now); p.y = 0.8 + p.lane * OY; p.z = 1.2 + p.lane * OZ; });
const ZBACK = -(0.55 + NL * DZ + 0.7), ZFRONT = 1.2 + NO * OZ + 0.5;
const YI = 0.42 + NL * DY + 1.0;
const prBy = new Map(prs.map((p) => [p.n, p]));
const linked = new Map();
const occ = {};
const issues = D.issues.map((r) => {
  const t = Date.parse(r.t); const col = Math.round((X(t) - X0) / 0.26);
  const k = occ[col] = (occ[col] || 0) + 1;
  const pr = r.prs.map((n) => prBy.get(n)).find(Boolean);
  if (pr) { if (!linked.has(pr.n)) linked.set(pr.n, []); linked.get(pr.n).push(r.n); }
  return { ...r, x: X0 + col * 0.26, y: YI + Math.floor((k - 1) / 8) * 0.26, z: 0.4 - ((k - 1) % 8) * 0.26, pr };
});
const TOP = Math.max(...issues.map((r) => r.y), YI) + 0.9;
const DEPTH = ZFRONT - ZBACK, ZC = (ZBACK + ZFRONT) / 2;

// Path of one PR as a polyline: sampled densely in the two bends, a single span on the straight run.
function prPath(p) {
  const pts = [], r = Math.min(0.55, (p.xb - p.xa) / 2), N = 6;
  for (let i = 0; i <= N; i++) { const u = i / N, e = Math.sin(u * Math.PI / 2); pts.push(new THREE.Vector3(p.xa + r * (1 - Math.cos(u * Math.PI / 2)), p.y * e + 0.09 * (1 - e), p.z * e)); }
  if (p.k === 'open') { pts.push(new THREE.Vector3(p.xb, p.y, p.z)); return pts; }
  for (let i = p.xb - p.xa - 2 * r > 0.05 ? 0 : 1; i <= N; i++) { const u = i / N, e = Math.cos(u * Math.PI / 2); pts.push(new THREE.Vector3(p.xb - r * (1 - Math.sin(u * Math.PI / 2)), p.y * e + 0.09 * (1 - e), p.z * e)); }
  return pts;
}

// ---------- one geometry ----------
// Every part is written straight into shared arrays and tagged per vertex:
// color (rgba, 8-bit) and aMeta = (issue id, pr id, glow x100, kind) as 16-bit integers; normals are 8-bit.
// kind 0 fixed · 1 appears with the timeline · 2 thread shown only while highlighted · 3 fixed, casts no shadow · 4 thread
const tBuild = performance.now();
const B = { pos: [], nor: [], col: [], meta: [], idx: [] };
const cTmp = new THREE.Color();
function add(g, hex, { alpha = 1, issue = -1, pr = -1, glow = 0, kind = 0 } = {}) {
  if (!g.attributes.normal) g.computeVertexNormals();
  const P = g.attributes.position.array, Nn = g.attributes.normal.array, n = P.length / 3, base = B.pos.length / 3; cTmp.setHex(hex);
  const c = [Math.round(cTmp.r * 255), Math.round(cTmp.g * 255), Math.round(cTmp.b * 255), Math.round(alpha * 255)], m = [issue, pr, Math.round(glow * 100), kind];
  for (let i = 0; i < n; i++) { B.pos.push(P[i * 3], P[i * 3 + 1], P[i * 3 + 2]); B.nor.push(Math.round(Nn[i * 3] * 127), Math.round(Nn[i * 3 + 1] * 127), Math.round(Nn[i * 3 + 2] * 127)); B.col.push(...c); B.meta.push(...m); }
  if (g.index) { const I = g.index.array; for (let i = 0; i < I.length; i++) B.idx.push(base + I[i]); } else for (let i = 0; i < n; i++) B.idx.push(base + i);
  g.dispose();
}
const V = (x, y, z) => new THREE.Vector3(x, y, z);
const bar = (a, b, r) => { const d = new THREE.Vector3().subVectors(b, a), g = new THREE.CylinderGeometry(r, r, d.length(), 3, 1, true); g.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(V(0, 1, 0), d.clone().normalize())); return g.translate((a.x + b.x) / 2, (a.y + b.y) / 2, (a.z + b.z) / 2); };
// A tube along a polyline: one ring per point, RAD sides, no caps. Rings only where the path bends.
const RAD = 6, UP = V(0, 1, 0), tA = new THREE.Vector3(), tB = new THREE.Vector3(), tN = new THREE.Vector3(), tS = new THREE.Vector3();
function tube(pts, r) {
  const n = pts.length, pos = new Float32Array(n * RAD * 3), nor = new Float32Array(n * RAD * 3), idx = [];
  for (let i = 0; i < n; i++) {
    tA.subVectors(pts[Math.min(n - 1, i + 1)], pts[Math.max(0, i - 1)]).normalize();
    tS.crossVectors(tA, UP); if (tS.lengthSq() < 1e-6) tS.set(0, 0, 1); tS.normalize(); tB.crossVectors(tS, tA).normalize();
    for (let j = 0; j < RAD; j++) { const a = j / RAD * Math.PI * 2; tN.copy(tS).multiplyScalar(Math.cos(a)).addScaledVector(tB, Math.sin(a)); const o = (i * RAD + j) * 3;
      pos[o] = pts[i].x + tN.x * r; pos[o + 1] = pts[i].y + tN.y * r; pos[o + 2] = pts[i].z + tN.z * r; nor[o] = tN.x; nor[o + 1] = tN.y; nor[o + 2] = tN.z; }
    if (i) for (let j = 0; j < RAD; j++) { const a = (i - 1) * RAD + j, b = (i - 1) * RAD + (j + 1) % RAD, c = i * RAD + j, d = i * RAD + (j + 1) % RAD; idx.push(a, c, b, b, c, d); }
  }
  const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.BufferAttribute(pos, 3)); g.setAttribute('normal', new THREE.BufferAttribute(nor, 3)); g.setIndex(idx); return g;
}

// slab, day lines, "now" line
add(new THREE.BoxGeometry(WX + 2.4, 0.3, DEPTH + 0.6).translate(0, -0.15, ZC), COL.slab);
const dayLabels = [];
{ const d0 = new Date(start); d0.setHours(24, 0, 0, 0); const n = Math.round((now - d0) / DAY) + 1, every = Math.max(1, Math.ceil(n / 12));
  for (let i = 0, t = d0.getTime(); t <= now; i++, t += DAY) { add(new THREE.PlaneGeometry(0.014, DEPTH).rotateX(-Math.PI / 2).translate(X(t), 0.004, ZC), COL.grid, { kind: 3, glow: 0.5 }); if (i % every === 0) dayLabels.push({ pos: V(X(t), 0, ZFRONT + 0.55), text: fmt(t), cls: 'day' }); }
  add(new THREE.PlaneGeometry(0.03, DEPTH).rotateX(-Math.PI / 2).translate(X(now), 0.005, ZC), 0xaab4d0, { kind: 3, glow: 0.8 }); }
// main rail and the dotted stretch where nothing has landed yet
const xl = X(Date.parse(D.mainLast));
add(new THREE.CapsuleGeometry(0.085, xl - X0, 3, 10).rotateZ(Math.PI / 2).translate((X0 + xl) / 2, 0.09, 0), COL.main, { glow: 0.16 });
for (let x = xl + 0.16; x < X(now); x += 0.16) add(new THREE.SphereGeometry(0.035, 6, 4).translate(x, 0.09, 0), COL.dash);
// PR tubes
const samples = []; // for picking: the same polyline the tube is built on
for (const p of prs) {
  const pts = prPath(p), open = p.k === 'open';
  add(tube(pts, open ? 0.065 : 0.045), open ? COL.wait : COL.done, { pr: p.n, glow: open ? 0.75 : 0.2, kind: 1 });
  if (open) add(new THREE.SphereGeometry(0.13, 10, 8).translate(p.xb, p.y, p.z), COL.wait, { pr: p.n, glow: 0.75, kind: 1 });
  samples.push({ p, pts });
}
// issue beads and the thread from each to the PR that worked on it.
// A PR that swept up many issues at once only shows its threads while highlighted.
const stemEnd = (r) => V(Math.max(r.pr.xa + 0.3, Math.min(r.pr.xb - 0.3, r.x)), r.pr.y, r.pr.z);
for (const r of issues) {
  add(new THREE.SphereGeometry(0.1, 8, 6).translate(r.x, r.y, r.z), COL[r.s], { issue: r.n, pr: r.pr ? r.pr.n : -1, glow: 0.18, kind: 1 });
  if (r.pr) add(bar(V(r.x, r.y - 0.1, r.z), stemEnd(r), 0.011), COL.stem, { issue: r.n, pr: r.pr.n, glow: 0.55, kind: linked.get(r.pr.n).length <= 12 ? 4 : 2 });
}
// turning points: pole, flag, frame, and last of all the glass. The glass is the only see-through part;
// it sits at the end of the buffer so it blends over everything already drawn in the same call.
const marks = D.marks.map((m) => ({ ...m, x: X(Date.parse(m.at)) }));
for (const m of marks) {
  add(new THREE.CylinderGeometry(0.028, 0.028, TOP + 0.6, 8).translate(m.x, (TOP + 0.6) / 2, ZFRONT), COL.bad, { glow: 0.7 });
  const y = TOP + 0.6; add(new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute([m.x, y, ZFRONT, m.x + 0.5, y - 0.17, ZFRONT, m.x, y - 0.34, ZFRONT], 3)), COL.bad, { kind: 3, glow: 1 });
  const c = [V(m.x, 0, ZBACK), V(m.x, TOP, ZBACK), V(m.x, TOP, ZFRONT)];
  add(bar(c[0], c[1], 0.02), COL.bad, { kind: 3, glow: 0.6 }); add(bar(c[1], c[2], 0.02), COL.bad, { kind: 3, glow: 0.6 });
  m.label = { pos: V(m.x, TOP + 0.82, ZFRONT), text: m.title, cls: 'mark', tip: `변곡점 · ${fmt(Date.parse(m.at))}${m.note ? ' · ' + m.note : ''}` };
}
for (const m of marks) add(new THREE.PlaneGeometry(DEPTH, TOP).rotateY(Math.PI / 2).translate(m.x, TOP / 2, ZC), COL.bad, { alpha: 0.1, kind: 3, glow: 0.9 });
const geometry = new THREE.BufferGeometry();
geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array(B.pos), 3));
geometry.setAttribute('normal', new THREE.BufferAttribute(new Int8Array(B.nor), 3, true));
geometry.setAttribute('color', new THREE.BufferAttribute(new Uint8Array(B.col), 4, true));
geometry.setAttribute('aMeta', new THREE.BufferAttribute(new Int16Array(B.meta), 4));
geometry.setIndex(new THREE.BufferAttribute(B.pos.length / 3 < 65536 ? new Uint16Array(B.idx) : new Uint32Array(B.idx), 1));
B.pos = B.nor = B.col = B.meta = B.idx = null;
window.__buildMs = +(performance.now() - tBuild).toFixed(1);

// ---------- one material ----------
const U = { uSweep: { value: 1e6 }, uHotIssue: { value: -1 }, uHotPr: { value: -1 } };
const HEAD_V = `attribute vec4 aMeta; uniform float uHotIssue; uniform float uHotPr; varying vec4 vMeta; varying float vHot; varying float vWX;\n`;
const HEAD_F = `uniform float uSweep; uniform float uHotIssue; uniform float uHotPr; varying vec4 vMeta; varying float vHot; varying float vWX;\n`;
// hot: an issue is under the pointer -> that bead, its thread and its tube; a PR is under the pointer -> that tube and all its beads and threads
const BODY_V = `vMeta = vec4(aMeta.xy, aMeta.z * 0.01, aMeta.w); vWX = position.x; vHot = 0.0;
  if (uHotIssue >= 0.0) { if (abs(aMeta.x - uHotIssue) < 0.5 || (aMeta.x < 0.0 && uHotPr >= 0.0 && abs(aMeta.y - uHotPr) < 0.5)) vHot = 1.0; }
  else if (uHotPr >= 0.0 && abs(aMeta.y - uHotPr) < 0.5) vHot = 1.0;
`;
const TIMED = `(vMeta.w > 0.5 && vMeta.w < 2.5 || vMeta.w > 3.5)`;
const CUT_F = `if (${TIMED} && vWX > uSweep) discard; if (vMeta.w > 1.5 && vMeta.w < 2.5 && vHot < 0.5) discard;\n`;
const material = new THREE.MeshLambertMaterial({ vertexColors: true, transparent: true, side: THREE.DoubleSide, forceSinglePass: true }); // single pass: a see-through double-sided material would otherwise be drawn twice
material.onBeforeCompile = (sh) => {
  Object.assign(sh.uniforms, U);
  sh.vertexShader = HEAD_V + sh.vertexShader.replace('#include <begin_vertex>', `#include <begin_vertex>\n${BODY_V}  if (vHot > 0.5) transformed += normal * 0.018;`);
  sh.fragmentShader = HEAD_F + sh.fragmentShader
    .replace('#include <clipping_planes_fragment>', `#include <clipping_planes_fragment>\n${CUT_F}`)
    .replace('#include <color_fragment>', `#include <color_fragment>\n bool anyHot = uHotIssue >= 0.0 || uHotPr >= 0.0; if (anyHot && ${TIMED} && vHot < 0.5) diffuseColor.rgb *= 0.22; if (vHot > 0.5 && (vMeta.w > 3.5 || vMeta.w > 1.5 && vMeta.w < 2.5)) diffuseColor.rgb = vec3(1.0);`)
    .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>\n totalEmissiveRadiance = diffuseColor.rgb * vMeta.z * (vHot > 0.5 ? 2.6 : 1.0);`);
};
// the shadow pass needs the same cuts, and must skip the glass, the lines and the threads
const depthMat = new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking, side: THREE.DoubleSide });
depthMat.onBeforeCompile = (sh) => {
  Object.assign(sh.uniforms, U);
  sh.vertexShader = HEAD_V + sh.vertexShader.replace('#include <begin_vertex>', `#include <begin_vertex>\n${BODY_V}`);
  sh.fragmentShader = HEAD_F + sh.fragmentShader.replace('#include <clipping_planes_fragment>', `#include <clipping_planes_fragment>\n if (vMeta.w > 1.5) discard; if (vMeta.w > 0.5 && vWX > uSweep) discard;`);
};
const world = new THREE.Mesh(geometry, material); world.customDepthMaterial = depthMat; world.castShadow = true; world.receiveShadow = true; world.frustumCulled = false;

// ---------- renderer and scene ----------
const renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
renderer.setPixelRatio(Math.min(1.5, window.devicePixelRatio || 1));
renderer.shadowMap.enabled = true; renderer.shadowMap.type = THREE.PCFShadowMap;
renderer.toneMapping = THREE.ACESFilmicToneMapping; renderer.toneMappingExposure = 1.0;
renderer.info.autoReset = false;
stage.prepend(renderer.domElement);
const scene = new THREE.Scene();
scene.background = new THREE.Color(0x0d1326);
scene.fog = new THREE.Fog(0x0d1326, 40, 90);
scene.add(world);
const camera = new THREE.PerspectiveCamera(32, 1, 0.1, 200);
const CENTER = V(0, TOP * 0.36, ZC);
// dark studio: one key with the only shadow, a hemisphere fill, a rim from behind for edge separation
const key = new THREE.DirectionalLight(0xffffff, 2.6); key.position.set(-7, 13, 9); key.castShadow = true;
key.shadow.mapSize.set(1024, 1024); key.shadow.bias = -0.0002; key.shadow.normalBias = 0.03;
Object.assign(key.shadow.camera, { left: -15, right: 15, top: 10, bottom: -10, near: 1, far: 40 }); key.shadow.camera.updateProjectionMatrix();
key.target.position.copy(CENTER); scene.add(key, key.target);
key.shadow.autoUpdate = false; key.shadow.needsUpdate = true; // redrawn only when the timeline moves
scene.add(new THREE.HemisphereLight(0xd6e0ff, 0x1a2140, 1.15)); // sky and bounce in one light; no environment map
const rim = new THREE.DirectionalLight(0xffffff, 0.9); rim.position.set(4, 6, -12); scene.add(rim);

// ---------- HTML labels pinned to 3D points ----------
const LBL = [
  ...dayLabels,
  { pos: V(X0 - 0.9, 0.1, 0), text: 'main', cls: 'layer' },
  { pos: V(X0 - 0.9, 0.42 + NL * DY / 2, -(0.55 + NL * DZ / 2)), text: 'PR', cls: 'layer' },
  { pos: V(X0 - 0.9, YI, 0), text: '이슈', cls: 'layer' },
  { pos: V(X(now), TOP + 0.1, ZFRONT), text: '지금', cls: 'now' },
  ...[...new Map(opens.map((p) => [p.lane, p])).values()].map((p) => { const n = opens.filter((q) => q.lane === p.lane).length; return { pos: V(p.xb + 0.35, p.y, p.z), text: n > 1 ? `PR ${n}개 쌓임` : '#' + p.n, cls: 'open' }; }),
  ...marks.map((m) => m.label)
];
for (const l of LBL) { const el = document.createElement('span'); el.className = 'lbl ' + l.cls; el.textContent = l.text; if (l.tip) el.title = l.tip; labels.append(el); l.el = el; }
const v3 = new THREE.Vector3();
function placeLabels() {
  const w = stage.clientWidth, h = stage.clientHeight;
  for (const l of LBL) { v3.copy(l.pos).project(camera); const ok = v3.z < 1 && Math.abs(v3.x) < 1.05 && Math.abs(v3.y) < 1.05; l.el.style.display = ok ? '' : 'none'; if (ok) l.el.style.transform = `translate(-50%,-50%) translate(${((v3.x + 1) / 2 * w).toFixed(1)}px,${((1 - v3.y) / 2 * h).toFixed(1)}px)`; }
}

// ---------- camera ----------
const controls = new OrbitControls(camera, renderer.domElement);
controls.enableDamping = true; controls.dampingFactor = 0.08; controls.target.copy(CENTER);
controls.minDistance = 5; controls.maxDistance = 90; controls.maxPolarAngle = Math.PI / 2 - 0.02; controls.autoRotateSpeed = 0.7;
const VIEWS = { iso: [0.42, 1.02], front: [0, 1.5], top: [0, 0.12], along: [1.2, 1.18] }; // azimuth, polar
const sph = new THREE.Spherical();
const CORNERS = []; for (const x of [X0 - 1.5, X0 + WX + 1.0]) for (const y of [-0.3, TOP + 0.95]) for (const z of [ZBACK - 0.3, ZFRONT + 0.9]) CORNERS.push(V(x, y, z));
// nearest distance at which the whole scene box is inside the frame for this direction
function viewPos(v, out = new THREE.Vector3()) {
  const [az, pol] = VIEWS[v]; let lo = 6, hi = 120; const save = camera.position.clone();
  for (let i = 0; i < 18; i++) { const d = (lo + hi) / 2; camera.position.setFromSpherical(sph.set(d, pol, az)).add(CENTER); camera.lookAt(CENTER); camera.updateMatrixWorld();
    const fits = CORNERS.every((c) => { v3.copy(c).project(camera); return Math.abs(v3.x) < 0.99 && Math.abs(v3.y) < 0.98; }); if (fits) hi = d; else lo = d; }
  out.setFromSpherical(sph.set(hi, pol, az)).add(CENTER); camera.position.copy(save); return out;
}
const still = matchMedia('(prefers-reduced-motion: reduce)').matches;
let tween = null;
function setView(v, instant) {
  for (const b of root.querySelectorAll('[data-view]')) b.setAttribute('aria-pressed', String(b.dataset.view === v));
  const to = viewPos(v);
  if (instant || still) { camera.position.copy(to); controls.update(); invalidate(); return; }
  const a = new THREE.Spherical().setFromVector3(camera.position.clone().sub(CENTER)), b = new THREE.Spherical().setFromVector3(to.clone().sub(CENTER));
  let dth = b.theta - a.theta; dth = Math.atan2(Math.sin(dth), Math.cos(dth));
  tween = { a, dth, b, t0: performance.now(), dur: 900 }; invalidate();
}

// ---------- timeline sweep (the one orchestrated motion): a single uniform ----------
let sweep = null;
let sweepN = 0;
function applySweep(sx) { U.uSweep.value = sx; if (sx > 1e5 || (sweepN++ & 3) === 0) key.shadow.needsUpdate = true; // shadow follows the sweep every 4th frame, and once at the end
 for (const m of marks) m.label.el.style.opacity = sx >= m.x ? 1 : 0.25; }
function play() { if (still) { applySweep(1e6); invalidate(); return; } sweep = { t0: performance.now(), dur: 4200 }; clearPick(); invalidate(); }

// ---------- picking by math, not by raycasting the big mesh ----------
const ray = new THREE.Raycaster(), ptr = new THREE.Vector2(), tmp = new THREE.Vector3(), hitPt = new THREE.Vector3();
let picked = null, pinned = null;
function unpin() { tip.classList.remove('pin'); }
function setHot(issue, pr) { U.uHotIssue.value = issue == null ? -1 : issue; U.uHotPr.value = pr == null ? -1 : pr; }
function clearPick() { unpin(); picked = pinned = null; setHot(null, null); tip.classList.add('hidden'); invalidate(); }
function pickAt(e) {
  const r = renderer.domElement.getBoundingClientRect(); ptr.set((e.clientX - r.left) / r.width * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
  ray.setFromCamera(ptr, camera); const R = ray.ray, sx = U.uSweep.value; let best = null, bt = Infinity;
  for (const i of issues) { if (i.x > sx) continue; tmp.set(i.x, i.y, i.z); if (R.distanceSqToPoint(tmp) < 0.13 * 0.13) { const t = tmp.sub(R.origin).dot(R.direction); if (t < bt) { bt = t; best = { issue: i }; } } }
  for (const s of samples) for (let k = 1; k < s.pts.length; k++) { if (R.distanceSqToSegment(s.pts[k - 1], s.pts[k], tmp, hitPt) < 0.1 * 0.1 && hitPt.x <= sx) { const t = tmp.sub(R.origin).dot(R.direction); if (t < bt - 0.05) { bt = t; best = { pr: s.p }; } } }
  if (!best) return null; const at = { sx: e.clientX - r.left, sy: e.clientY - r.top };
  if (best.issue) { const i = best.issue; return { ...at, url: i.url, key: 'i' + i.n, title: i.title, sub: `이슈 #${i.n} · ${fmt(Date.parse(i.t))} 생성 · ${SN[i.s]}`, issue: i.n, pr: i.pr ? i.pr.n : null }; }
  const p = best.pr, n = (linked.get(p.n) || []).length;
  return { ...at, url: p.url, key: 'p' + p.n, title: p.title, sub: `PR #${p.n} · ${fmt(p.a)} 올라옴 · ${p.k === 'open' ? '머지 대기' : fmt(p.b) + ' 머지'}${n ? ` · 이슈 ${n}개` : ''}`, issue: null, pr: p.n };
}
function show(h) {
  unpin();
  if (!h) { if (!pinned) { setHot(null, null); tip.classList.add('hidden'); } invalidate(); return; }
  setHot(h.issue, h.pr);
  tip.replaceChildren(Object.assign(document.createElement('b'), { textContent: h.title }), Object.assign(document.createElement('span'), { textContent: h.sub }));
  tip.classList.remove('hidden'); const w = stage.clientWidth, hh = stage.clientHeight;
  tip.style.left = Math.max(8, Math.min(w - tip.offsetWidth - 8, h.sx - tip.offsetWidth / 2)) + 'px';
  tip.style.top = (h.sy + 18 + tip.offsetHeight > hh ? h.sy - tip.offsetHeight - 14 : h.sy + 18) + 'px';
  invalidate();
}
let downAt = null, lastMove = 0;
renderer.domElement.addEventListener('pointerdown', (e) => { downAt = [e.clientX, e.clientY]; });
renderer.domElement.addEventListener('pointermove', (e) => {
  if (e.buttons || sweep) return; const t = performance.now(); if (t - lastMove < 40) return; lastMove = t;
  const h = pickAt(e); if ((h && h.key) === (picked && picked.key)) return;
  picked = h; renderer.domElement.style.cursor = h ? 'pointer' : ''; if (!pinned) show(h);
});
renderer.domElement.addEventListener('pointerup', (e) => {
  if (!downAt || Math.hypot(e.clientX - downAt[0], e.clientY - downAt[1]) > 5 || sweep) return;
  const h = pickAt(e); pinned = null; if (!h) { clearPick(); return; } show(h); pinned = h;
  if (h.url && /^https:\/\//.test(h.url)) { const a = Object.assign(document.createElement('a'), { href: h.url, target: '_blank', rel: 'noopener', textContent: 'GitHub에서 열기' }); tip.append(a); tip.classList.add('pin'); }
});
renderer.domElement.addEventListener('pointerleave', () => { picked = null; if (!pinned) show(null); });

// ---------- loop: render only while something changes ----------
let dirty = true, raf = 0, settle = false, dead = false;
function invalidate() { dirty = true; if (!raf) raf = requestAnimationFrame(frame); }
function frame(t) {
  raf = 0; if (dead) return; let more = false;
  if (tween) { const u = Math.min(1, (t - tween.t0) / tween.dur), e = u < 0.5 ? 4 * u * u * u : 1 - Math.pow(-2 * u + 2, 3) / 2;
    sph.set(THREE.MathUtils.lerp(tween.a.radius, tween.b.radius, e), THREE.MathUtils.lerp(tween.a.phi, tween.b.phi, e), tween.a.theta + tween.dth * e);
    camera.position.setFromSpherical(sph).add(CENTER); if (u >= 1) tween = null; else more = true; }
  if (sweep) { const u = Math.min(1, (t - sweep.t0) / sweep.dur); applySweep(u >= 1 ? 1e6 : X0 - 0.2 + (WX + 1.2) * u); dirty = true; if (u >= 1) { sweep = null; settle = true; } else more = true; }
  if (controls.update() || controls.autoRotate) more = true;
  if (dirty || more) {
    renderer.info.reset(); renderer.render(scene, camera); placeLabels(); dirty = false;
    const c = renderer.info.render.calls, tr = renderer.info.render.triangles; window.__calls = c; window.__tris = tr;
    stat.textContent = `드로우콜 ${c} · 삼각형 ${Math.round(tr / 1000)}천`;
  }
  if (settle && !more) { settle = false; dirty = true; more = true; } // one more frame after the sweep so the shadow refresh is not left in the count
  if (more) raf = requestAnimationFrame(frame);
}
controls.addEventListener('change', invalidate);
controls.addEventListener('start', () => { tween = null; for (const b of root.querySelectorAll('[data-view]')) b.setAttribute('aria-pressed', 'false'); if (!pinned) tip.classList.add('hidden'); });
function resize() {
  const w = stage.clientWidth, h = stage.clientHeight; if (!w || !h) return;
  renderer.setSize(w, h, false); camera.aspect = w / h; camera.updateProjectionMatrix(); invalidate();
}
const ro = new ResizeObserver(resize); ro.observe(stage);

for (const b of root.querySelectorAll('[data-view]')) b.addEventListener('click', () => { setSpin(false); setView(b.dataset.view); });
function setSpin(on) { controls.autoRotate = on; $('.f3-spin').setAttribute('aria-pressed', String(on)); invalidate(); }
$('.f3-spin').addEventListener('click', () => setSpin(!controls.autoRotate));
$('.f3-play').addEventListener('click', play);

resize(); setView(opts.view || 'top', true); // opens looking straight down; the other views are one tap away applySweep(1e6);
const api = { setView, play, issues, prs, camera, invalidate, ready: true,
  // rough cost of one frame: render, then wait for the GPU to finish
  bench(n = 24) { const gl = renderer.getContext(), px = new Uint8Array(4); const ts = []; for (let i = 0; i < n; i++) { camera.position.x += 0.01; camera.lookAt(CENTER); const t0 = performance.now(); renderer.render(scene, camera); gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px); ts.push(performance.now() - t0); } ts.sort((a, b) => a - b); return +ts[n >> 1].toFixed(1); },
  mem() { let b = 0; const g = world.geometry; for (const k in g.attributes) b += g.attributes[k].array.byteLength; if (g.index) b += g.index.array.byteLength; return { verts: g.attributes.position.count, bytes: b, textures: renderer.info.memory.textures, programs: renderer.info.programs.length }; } };
const timer = !still && opts.autoplay !== false ? setTimeout(play, 350) : 0;
// free everything, including the WebGL context, so switching back to 2D or to another project leaves nothing behind
api.dispose = () => { if (dead) return; dead = true; clearTimeout(timer); cancelAnimationFrame(raf); ro.disconnect(); controls.dispose(); geometry.dispose(); material.dispose(); depthMat.dispose(); key.shadow.dispose(); renderer.dispose(); renderer.forceContextLoss(); renderer.domElement.remove(); labels.replaceChildren(); tip.classList.add('hidden'); };
return api;

}
