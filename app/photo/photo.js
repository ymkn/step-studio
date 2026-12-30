// 撮影モード — STEPビューア統合版 (Three.js r170 / module)
// 棚の任意 STEP（OCCT で読込）を撮影する。モデルは検査モードと共通（?p=&f=）。
// 内部単位: メートル / Y-up。Blender 変換は (x, -z, y)。
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { EXRLoader } from 'three/addons/loaders/EXRLoader.js';
import { mergeVertices } from 'three/addons/utils/BufferGeometryUtils.js';

const $ = (id) => document.getElementById(id);
const clamp = THREE.MathUtils.clamp;

// ---------- 色・マテリアル ----------
// プリセットの rgb は Blender 本番と揃えた linear 値（sRGB 変換しない）
function stdMat(r, g, b, metal, rough) {
  const m = new THREE.MeshStandardMaterial();
  m.color.setRGB(r, g, b, THREE.LinearSRGBColorSpace);
  m.metalness = metal;
  m.roughness = rough;
  return m;
}
const PRESETS = {
  step: { label: 'STEP色（既定）' },
  aluminum: { label: 'アルミ', rgb: [0.48, 0.49, 0.51], metal: 1.0, rough: 0.38 },
  aluminumRaw: { label: 'アルミ素地（ビーズブラスト）', rgb: [0.58, 0.59, 0.60], metal: 1.0, rough: 0.62, bead: true },
  aluminumWhite: { label: '白アルマイト（ビーズブラスト）', rgb: [0.80, 0.81, 0.82], metal: 0.2, rough: 0.50, bead: true },
  stainless: { label: 'ステンレス', rgb: [0.56, 0.57, 0.58], metal: 1.0, rough: 0.22 },
  brass: { label: '真鍮', rgb: [0.55, 0.38, 0.14], metal: 1.0, rough: 0.32 },
  resinWhite: { label: '樹脂・白', rgb: [0.72, 0.71, 0.70], metal: 0, rough: 0.45 },
  resinBlack: { label: '樹脂・黒', rgb: [0.02, 0.02, 0.022], metal: 0, rough: 0.55 },
  pcb: { label: 'PCB／基板', rgb: [0.04, 0.04, 0.045], metal: 0, rough: 0.6 },
  pcbGreen: { label: '基板（緑レジスト）', rgb: [0.02, 0.16, 0.05], metal: 0, rough: 0.55 },
  pcbWhite: { label: '基板（白レジスト）', rgb: [0.72, 0.73, 0.72], metal: 0, rough: 0.5 },
  pcbBlack: { label: '基板（黒レジスト）', rgb: [0.015, 0.015, 0.016], metal: 0, rough: 0.45 },
  custom: { label: 'カスタム' },
};

// ---------- 状態 ----------
const SCENES = {
  museum: {
    env: 0.32, exp: -0.15, bg: 0xf4f4f4,
    lights: [
      { on: true, az: -32, el: 58, dist: 0.90, intensity: 1.15, angle: 40, penumbra: 0.65, color: '#ffffff' },
      { on: true, az: 120, el: 30, dist: 0.80, intensity: 0.3, angle: 45, penumbra: 0.8, color: '#ffffff' },
      { on: true, az: 10, el: 10, dist: 0.70, intensity: 0.12, angle: 55, penumbra: 1.0, color: '#ffffff' },
    ],
  },
  wall: {
    env: 0.12, exp: -0.2, bg: 0x17181a,
    lights: [
      { on: true, az: -38, el: 52, dist: 0.95, intensity: 2.7, angle: 30, penumbra: 0.6, color: '#ffffff' },
      { on: true, az: 38, el: 52, dist: 0.95, intensity: 2.7, angle: 30, penumbra: 0.6, color: '#ffffff' },
      { on: true, az: 0, el: 12, dist: 0.60, intensity: 0.25, angle: 60, penumbra: 1.0, color: '#ffffff' },
    ],
  },
  studio: {
    env: 0.55, exp: 0.05, bg: 0xffffff,
    lights: [
      { on: true, az: -42, el: 52, dist: 0.85, intensity: 1.1, angle: 48, penumbra: 1.0, color: '#ffffff' },
      { on: true, az: 48, el: 26, dist: 0.80, intensity: 0.38, angle: 55, penumbra: 1.0, color: '#ffffff' },
      { on: true, az: 175, el: 58, dist: 0.80, intensity: 0.65, angle: 45, penumbra: 0.8, color: '#ffffff' },
    ],
  },
  desk: {
    env: 0.22, exp: 0.05, bg: 0x232019,
    lights: [
      { on: true, az: -52, el: 50, dist: 0.62, intensity: 2.6, angle: 42, penumbra: 0.7, color: '#ffd9a8' },
      { on: true, az: 65, el: 32, dist: 0.58, intensity: 0.5, angle: 55, penumbra: 0.9, color: '#dfe8ff' },
      { on: true, az: 168, el: 24, dist: 0.55, intensity: 0.7, angle: 50, penumbra: 0.8, color: '#ffb46b' },
    ],
  },
};
const state = {
  scene: 'museum', fov: 40,
  env: SCENES.museum.env, exp: SCENES.museum.exp,
  lights: structuredClone(SCENES.museum.lights),
  plinthH: 0.025, plinthMargin: 0.45, up: 'z', explode: 0,
};
let parts = [];            // {key, name, objects:[], preset, color, metal, rough, stepColor, material}
let modelInfo = null;      // {type:'step', project, files:[{name,size,sha}]}
let modelSize = new THREE.Vector3(0.139, 0.02, 0.139);
let modelRadius = 0.0981;  // minimap36 の bbox 半径がプリセット調整の基準
const radiusScale = () => clamp(modelRadius / 0.0981, 0.25, 40);

// ---------- ステータス表示 ----------
function setStatus(text, mode) {
  $('status-text').textContent = text;
  $('status-dot').className = 'status-dot' + (mode ? ' ' + mode : '');
}
let toastTimer = null;
function showToast(text, isNote) {
  const t = $('toast');
  t.textContent = text;
  t.classList.toggle('note', !!isNote);
  t.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('show'), 4600);
}
function setBusy(on, msg) {
  $('busy').classList.toggle('show', !!on);
  if (msg) $('busy-msg').textContent = msg;
  if (on) setStatus(msg || '処理中…', 'busy');
}

// ---------- renderer / scene ----------
const canvas = $('gl');
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
renderer.toneMapping = THREE.ACESFilmicToneMapping;

const scene = new THREE.Scene();
scene.background = new THREE.Color(SCENES.museum.bg);
const pmrem = new THREE.PMREMGenerator(renderer);
const envScene = new RoomEnvironment();
const envRT = pmrem.fromScene(envScene, 0.04);
envScene.traverse((o) => {
  if (o.geometry) o.geometry.dispose();
  if (o.material) (Array.isArray(o.material) ? o.material : [o.material]).forEach((m) => m.dispose());
});
scene.environment = envRT.texture;
let envSource = 'room-environment';
const envSettled = new EXRLoader().loadAsync('photo/assets/studio.exr').then((tex) => {
  tex.mapping = THREE.EquirectangularReflectionMapping;
  scene.environment = tex;
  envSource = 'studio.exr';
  envRT.dispose();
}).catch((e) => console.warn('studio.exr not used:', e));

const camera = new THREE.PerspectiveCamera(state.fov, 4 / 3, 0.01, 20);
camera.position.set(0.2, 0.15, 0.3);
let controls;
function makeControls() {
  if (controls) controls.dispose();
  controls = new OrbitControls(camera, canvas);
  controls.enableDamping = true;
  controls.dampingFactor = 0.08;
  controls.minDistance = modelRadius * 0.25;
  controls.maxDistance = modelRadius * 40;
}
makeControls();

// ---------- セット ----------
const floorMat = stdMat(0.99, 0.99, 0.99, 0, 1.0);
const floor = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), floorMat);
floor.rotation.x = -Math.PI / 2;
floor.receiveShadow = true;
scene.add(floor);

const plinth = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), stdMat(0.55, 0.55, 0.55, 0, 0.92));
plinth.castShadow = true; plinth.receiveShadow = true;
scene.add(plinth);

const wall = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), stdMat(0.042, 0.040, 0.037, 0, 0.96));
wall.receiveShadow = true;
wall.visible = false;
scene.add(wall);

// ---------- 手続きテクスチャ（デスク用） ----------
let woodTex = null;
function getWoodTexture() {
  if (woodTex) return woodTex;
  const W = 1024, H = 512;
  const cv = document.createElement('canvas'); cv.width = W; cv.height = H;
  const g = cv.getContext('2d');
  g.fillStyle = '#7a5636'; g.fillRect(0, 0, W, H);
  // 隣り合う繊維は同じ方向にうねらせ、濃淡の帯に細い導管を重ねる。
  for (let i = 0; i < 600; i++) {
    const y0 = Math.random() * (H + 40) - 20;
    const dark = Math.random() < 0.65;
    const alpha = 0.03 + Math.random() * 0.09;
    const ph = Math.random() * Math.PI * 2;
    g.strokeStyle = dark ? `rgba(46,29,15,${alpha})` : `rgba(216,166,112,${alpha})`;
    g.lineWidth = i < 65 ? 4 + Math.random() * 9 : 0.4 + Math.random();
    g.beginPath();
    for (let x = 0; x <= W; x += 8) {
      const y = y0 + 10 * Math.sin(x * 0.006 + y0 * 0.032)
        + 3 * Math.sin(x * 0.014 - y0 * 0.06) + 0.8 * Math.sin(x * 0.04 + ph);
      if (x === 0) g.moveTo(x, y); else g.lineTo(x, y);
    }
    g.stroke();
  }
  // 細かいノイズ
  const img = g.getImageData(0, 0, W, H), d = img.data;
  for (let i = 0; i < d.length; i += 4) {
    const n = (Math.random() - 0.5) * 14;
    d[i] += n; d[i + 1] += n; d[i + 2] += n;
  }
  g.putImageData(img, 0, 0);
  woodTex = new THREE.CanvasTexture(cv);
  woodTex.wrapS = woodTex.wrapT = THREE.RepeatWrapping;
  woodTex.colorSpace = THREE.SRGBColorSpace;
  woodTex.anisotropy = 8;
  return woodTex;
}
let grainTex = null;
function getGrainTexture() {
  if (grainTex) return grainTex;
  const S = 256;
  const cv = document.createElement('canvas'); cv.width = S; cv.height = S;
  const g = cv.getContext('2d');
  // 柔らかいムラ（小さいキャンバスを拡大して作る）＋細粒
  const small = document.createElement('canvas'); small.width = small.height = 32;
  const sg = small.getContext('2d');
  const simg = sg.createImageData(32, 32);
  for (let i = 0; i < simg.data.length; i += 4) {
    const v = 118 + Math.random() * 60;
    simg.data[i] = simg.data[i + 1] = simg.data[i + 2] = v; simg.data[i + 3] = 255;
  }
  sg.putImageData(simg, 0, 0);
  g.imageSmoothingEnabled = true;
  g.drawImage(small, 0, 0, S, S);
  const img = g.getImageData(0, 0, S, S), d = img.data;
  for (let i = 0; i < d.length; i += 4) {
    const n = (Math.random() - 0.5) * 22;
    d[i] += n; d[i + 1] += n; d[i + 2] += n;
  }
  g.putImageData(img, 0, 0);
  grainTex = new THREE.CanvasTexture(cv);
  grainTex.wrapS = grainTex.wrapT = THREE.RepeatWrapping;
  grainTex.repeat.set(6, 6);
  grainTex.colorSpace = THREE.NoColorSpace; // 凹凸データなので色変換しない
  return grainTex;
}
let screenTex = null;
function getScreenTexture() {
  if (screenTex) return screenTex;
  const W = 512, H = 320;
  const cv = document.createElement('canvas'); cv.width = W; cv.height = H;
  const g = cv.getContext('2d');
  const grad = g.createLinearGradient(0, 0, W * 0.3, H);
  grad.addColorStop(0, '#33465e'); grad.addColorStop(0.55, '#1c2733'); grad.addColorStop(1, '#10161d');
  g.fillStyle = grad; g.fillRect(0, 0, W, H);
  const glow = g.createRadialGradient(W * 0.72, H * 0.30, 10, W * 0.72, H * 0.30, W * 0.55);
  glow.addColorStop(0, 'rgba(140,180,220,0.35)'); glow.addColorStop(1, 'rgba(140,180,220,0)');
  g.fillStyle = glow; g.fillRect(0, 0, W, H);
  // ウィンドウの気配だけ（描き込むと嘘くさくなるので、淡い矩形とタイトルバーだけ）
  g.fillStyle = 'rgba(200,220,240,0.10)';
  g.fillRect(W * 0.08, H * 0.12, W * 0.44, H * 0.62);
  g.fillStyle = 'rgba(200,220,240,0.07)';
  g.fillRect(W * 0.56, H * 0.20, W * 0.34, H * 0.46);
  g.fillStyle = 'rgba(220,230,245,0.14)';
  g.fillRect(W * 0.08, H * 0.12, W * 0.44, H * 0.05);
  screenTex = new THREE.CanvasTexture(cv);
  screenTex.colorSpace = THREE.SRGBColorSpace;
  return screenTex;
}

let wallTex = null;
function getWallTexture() {
  if (wallTex) return wallTex;
  const W = 64, H = 256;
  const cv = document.createElement('canvas'); cv.width = W; cv.height = H;
  const g = cv.getContext('2d');
  const grad = g.createLinearGradient(0, 0, 0, H);
  grad.addColorStop(0, '#35312b');
  grad.addColorStop(0.55, '#4e483e');
  grad.addColorStop(0.78, '#423d34');
  grad.addColorStop(1, '#2c2925');
  g.fillStyle = grad; g.fillRect(0, 0, W, H);
  wallTex = new THREE.CanvasTexture(cv);
  wallTex.colorSpace = THREE.SRGBColorSpace;
  return wallTex;
}
function makeContactShadow() {
  const S = 256;
  const cv = document.createElement('canvas'); cv.width = cv.height = S;
  const g = cv.getContext('2d');
  const grad = g.createRadialGradient(S / 2, S / 2, S * 0.08, S / 2, S / 2, S * 0.5);
  grad.addColorStop(0, 'rgba(0,0,0,0.85)');
  grad.addColorStop(0.55, 'rgba(0,0,0,0.42)');
  grad.addColorStop(1, 'rgba(0,0,0,0)');
  g.fillStyle = grad; g.fillRect(0, 0, S, S);
  return cv;
}

// ---------- デスクセット（desk シーン） ----------
// 単位形状を applyScene でモデル寸法に合わせて拡縮する（plinth / wall と同じ流儀）。
function deskMesh(geo, mat, cast = true, recv = true) {
  const m = new THREE.Mesh(geo, mat);
  m.castShadow = cast; m.receiveShadow = recv;
  return m;
}
const deskGroup = new THREE.Group();
deskGroup.visible = false;
scene.add(deskGroup);
const deskParts = {};
{
  const wt = getWoodTexture();
  const wood = new THREE.MeshStandardMaterial({ map: wt, bumpMap: wt, bumpScale: 0.15, roughness: 0.56 });
  const woodDark = new THREE.MeshStandardMaterial({ map: wt, color: 0xb09a86, roughness: 0.7 });
  const verticalGrain = wt.clone();
  verticalGrain.center.set(0.5, 0.5);
  verticalGrain.rotation = Math.PI / 2;
  const legMat = woodDark.clone();
  legMat.map = verticalGrain;
  const black = stdMat(0.012, 0.012, 0.014, 0.4, 0.5);  // モニタ筐体
  const graphite = stdMat(0.085, 0.088, 0.095, 0.72, 0.34);
  const brass = stdMat(0.55, 0.32, 0.12, 0.86, 0.32);
  const wallMat = stdMat(0.115, 0.105, 0.095, 0, 0.97); // 背景壁（暖グレー）
  wallMat.bumpMap = getGrainTexture(); wallMat.bumpScale = 0.3;
  wallMat.map = getWallTexture();
  wallMat.color.setScalar(0.95);
  const lampMat = stdMat(0.02, 0.02, 0.022, 0.6, 0.42); // ランプ（マットブラック）
  const st = getScreenTexture();
  const screenMat = new THREE.MeshStandardMaterial({ map: st, emissive: 0xffffff, emissiveMap: st, emissiveIntensity: 0.5, metalness: 0.1, roughness: 0.35 });
  const lampGlowMat = new THREE.MeshStandardMaterial({ color: 0x111111, emissive: 0xffc98a, emissiveIntensity: 2.2 });
  const box = new THREE.BoxGeometry(1, 1, 1);
  const disc = new THREE.CylinderGeometry(0.5, 0.5, 1, 48);
  // XY 面の角丸単位板。画面の UV も [0,1] に収めてから原点に寄せる。
  function panel(rx, ry) {
    const s = new THREE.Shape();
    s.moveTo(rx, 0);
    s.lineTo(1 - rx, 0); s.quadraticCurveTo(1, 0, 1, ry);
    s.lineTo(1, 1 - ry); s.quadraticCurveTo(1, 1, 1 - rx, 1);
    s.lineTo(rx, 1); s.quadraticCurveTo(0, 1, 0, 1 - ry);
    s.lineTo(0, ry); s.quadraticCurveTo(0, 0, rx, 0);
    return new THREE.ExtrudeGeometry(s, { depth: 1, bevelEnabled: false, curveSegments: 6 })
      .translate(-0.5, -0.5, -0.5);
  }
  // 上面 (+Y) だけに接地影を合成する。天板とモデルの間に影用の板を挟まない。
  const surface = wood.clone();
  const cv = document.createElement('canvas');
  cv.width = wt.image.width; cv.height = wt.image.height;
  surface.map = new THREE.CanvasTexture(cv);
  surface.map.colorSpace = THREE.SRGBColorSpace;
  surface.map.anisotropy = wt.anisotropy;
  deskParts.top = deskMesh(box, [wood, wood, surface, wood, wood, wood]);
  const shadow = makeContactShadow();
  deskParts.top.userData.paintShadows = (spots) => {
    const g = cv.getContext('2d');
    g.globalAlpha = 1;
    g.drawImage(wt.image, 0, 0);
    g.globalAlpha = 0.23;
    for (const [x, z, w, d] of spots) {
      g.drawImage(shadow, (x - w / 2) * cv.width, (z - d / 2) * cv.height, w * cv.width, d * cv.height);
    }
    surface.map.needsUpdate = true;
  };
  deskParts.underTop = deskMesh(box, woodDark);
  deskParts.legL = deskMesh(box, legMat);
  deskParts.legR = deskMesh(box, legMat);
  deskParts.apronFront = deskMesh(box, woodDark);
  deskParts.apronBack = deskMesh(box, woodDark);
  deskParts.wall = deskMesh(box, wallMat, false, true);

  deskParts.monBody = deskMesh(panel(0.018, 0.03), black);
  deskParts.monScreen = deskMesh(panel(0.01, 0.018), screenMat, false, false);
  deskParts.monMount = deskMesh(box, black);
  deskParts.monNeck = deskMesh(panel(0.12, 0.02), graphite);
  const foot = panel(0.10, 0.17).rotateX(-Math.PI / 2);
  deskParts.monPad = deskMesh(foot, black);
  deskParts.monFoot = deskMesh(foot, graphite);

  deskParts.lampPad = deskMesh(disc, black);
  deskParts.lampBase = deskMesh(new THREE.CylinderGeometry(0.44, 0.5, 1, 48), lampMat);
  deskParts.lampCollar = deskMesh(disc, brass);
  deskParts.lampPost = deskMesh(box, lampMat);
  deskParts.lampLower = deskMesh(panel(0.5, 0.042), lampMat);
  deskParts.lampUpper = deskMesh(panel(0.5, 0.05), lampMat);
  for (const joint of ['lampPivot', 'lampElbow', 'lampWrist']) {
    deskParts[joint] = deskMesh(disc, graphite);
    deskParts[joint + 'Cap'] = deskMesh(disc, brass);
  }
  deskParts.lampStem = deskMesh(box, lampMat);
  deskParts.lampHead = deskMesh(new THREE.CylinderGeometry(0.25, 0.5, 1, 48), lampMat);
  deskParts.lampRim = deskMesh(disc, brass);
  deskParts.lampGlow = deskMesh(disc, lampGlowMat, false, false);
  Object.values(deskParts).forEach((m) => deskGroup.add(m));
}

// モデル配置: poseGroup（壁掛け回転のピボット）> inner（中心オフセット）> modelRoot（再センタ済み）
const poseGroup = new THREE.Group();
const inner = new THREE.Group();
const modelRoot = new THREE.Group();
inner.add(modelRoot);
poseGroup.add(inner);
scene.add(poseGroup);

// ---------- ライト ----------
const spotLights = state.lights.map((_, i) => {
  const s = new THREE.SpotLight(0xffffff, 0, 0, 0.6, 0.5, 2); // decay 2: 物理減衰（強さは candela）
  s.castShadow = true;
  s.shadow.mapSize.set(2048, 2048);
  s.shadow.bias = -0.0002;
  s.shadow.camera.near = 0.05;
  s.shadow.camera.far = 4;
  scene.add(s);
  scene.add(s.target);
  s.name = `light${i + 1}`;
  return s;
});
function lightTarget() {
  if (state.scene === 'wall') return new THREE.Vector3(0, modelSize.y / 2, 0.005);
  const lift = state.scene === 'museum' ? state.plinthH : 0;
  return new THREE.Vector3(0, lift + modelSize.y * 0.4, 0);
}
function applyLights() {
  const tgt = lightTarget();
  state.lights.forEach((L, i) => {
    const s = spotLights[i];
    const az = THREE.MathUtils.degToRad(L.az), el = THREE.MathUtils.degToRad(L.el);
    s.position.set(
      tgt.x + L.dist * Math.sin(az) * Math.cos(el),
      tgt.y + L.dist * Math.sin(el),
      tgt.z + L.dist * Math.cos(az) * Math.cos(el));
    s.target.position.copy(tgt);
    s.visible = L.on;
    s.intensity = L.intensity;
    s.angle = THREE.MathUtils.degToRad(L.angle);
    s.penumbra = L.penumbra;
    s.color.set(L.color);
    s.shadow.camera.near = Math.max(0.02, L.dist - 0.3);
    s.shadow.camera.far = L.dist + 1.5;
  });
}
function applyScene() {
  const S = SCENES[state.scene];
  scene.background = new THREE.Color(S.bg);
  const isWall = state.scene === 'wall';
  const isMuseum = state.scene === 'museum';
  const isDesk = state.scene === 'desk';
  wall.visible = isWall;
  plinth.visible = isMuseum;
  deskGroup.visible = isDesk;
  const lift = isMuseum ? state.plinthH : 0;
  poseGroup.rotation.x = isWall ? Math.PI / 2 : 0;
  poseGroup.position.y = modelSize.y / 2 + (isWall ? 0 : lift);
  if (isMuseum) {
    const w = modelSize.x * (1.9 + state.plinthMargin) + 0.01;
    const d = modelSize.z * (1.9 + state.plinthMargin) + 0.01;
    plinth.scale.set(w, Math.max(state.plinthH, 0.001), d);
    plinth.position.y = state.plinthH / 2;
  }
  if (isWall) {
    const md = Math.max(modelSize.x, modelSize.y, modelSize.z, 0.01);
    const gap = clamp(modelSize.y * 0.8, 0.006, 0.03);
    wall.scale.set(md * 7, md * 4.5, 1);
    wall.position.set(0, modelSize.y / 2, -(modelSize.y / 2) - gap);
    floor.position.y = -(modelSize.z / 2) - md * 0.55;
  } else {
    floor.position.y = 0;
  }
  if (isDesk) {
    const W = modelSize.x, D = modelSize.z;
    const deskW = W * 5.8, deskD = Math.max(D * 3.6, W * 2.0);
    const slabT = W * 0.14, deskH = W * 5.2;
    const cz = -D * 0.30; // 天板中心（モデルの奥側に広く取る）
    const P = deskParts;

    // 天板上面は y=0。増し板の下面から床までを脚で支え、幕板は脚の内側に渡す。
    const underT = W * 0.065, underY = -slabT - underT;
    const legT = W * 0.16, legX = deskW / 2 - W * 0.12 - legT / 2, legH = deskH - underT;
    P.top.scale.set(deskW, slabT, deskD); P.top.position.set(0, -slabT / 2, cz);
    P.underTop.scale.set(deskW - W * 0.12, underT, deskD * 0.94);
    P.underTop.position.set(0, -slabT - underT / 2, cz);
    [P.legL, P.legR].forEach((leg, i) => {
      leg.scale.set(legT, legH, deskD * 0.86);
      leg.position.set(i ? legX : -legX, underY - legH / 2, cz);
    });
    [P.apronFront, P.apronBack].forEach((apron, i) => {
      apron.scale.set(2 * legX - legT, W * 0.32, deskD * 0.04);
      apron.position.set(0, underY - apron.scale.y / 2, cz + (i ? -1 : 1) * deskD * 0.38);
    });
    floor.position.y = -slabT - deskH;
    P.wall.scale.set(deskW * 2.4, deskH * 2.6 + slabT, D * 0.14);
    P.wall.position.set(0, floor.position.y + P.wall.scale.y / 2, cz - deskD / 2 - D * 0.85);

    // モニタ背面で支柱とマウントを接続。モニタは天板の奥端寄りに置き、
    // 手前のモデルから十分に離す。最後部（支柱 monZ - 0.18M）も奥端の内側に収まる。
    const monX = W * 0.12, monZ = cz - deskD / 2 + D * 0.75;
    const monW = W * 3.1, monH = W * 1.85, M = Math.min(W, D);
    const footZ = monZ + M * 0.04, padH = W * 0.015, footH = W * 0.05;
    P.monPad.scale.set(W * 1.09, padH, M * 0.56);
    P.monPad.position.set(monX, padH / 2, footZ);
    P.monFoot.scale.set(W * 1.15, footH, M * 0.60);
    P.monFoot.position.set(monX, padH + footH / 2, footZ);
    P.monNeck.scale.set(W * 0.18, W * 1.16, M * 0.10);
    P.monNeck.position.set(monX, padH + footH + P.monNeck.scale.y / 2, monZ - M * 0.18);
    P.monMount.scale.set(W * 0.32, W * 0.28, M * 0.08);
    P.monMount.position.set(monX, W * 1.045, monZ - M * 0.09);
    // 筐体下端は 0.55W。下枠だけ少し太くし、表示面は筐体の +Z 面に載せる。
    const bezel = W * 0.04, monY = W * 0.55 + monH / 2;
    P.monBody.scale.set(monW, monH, M * 0.10);
    P.monBody.position.set(monX, monY, monZ);
    P.monScreen.scale.set(monW - 2 * bezel, monH - 3 * bezel, M * 0.008);
    P.monScreen.position.set(monX, monY + bezel / 2, monZ + (P.monBody.scale.z + P.monScreen.scale.z) / 2);

    // 左奥のランプ。奥行きの浅い天板では張り出しと金具の寸法を一緒に縮める。
    const lampX = -1.89 * W, lampZ = -1.12 * D, L = Math.min(W, 1.5 * D);
    let baseY = 0;
    for (const [mesh, diameter, height] of [
      [P.lampPad, 0.52, 0.015], [P.lampBase, 0.56, 0.075], [P.lampCollar, 0.15, 0.025],
    ]) {
      mesh.scale.set(diameter * L, height * L, diameter * L);
      mesh.position.set(lampX, baseY + mesh.scale.y / 2, lampZ);
      baseY += mesh.scale.y;
    }

    // +u は手前やや右 (x:z = 1:4)。関節円盤の両面にリンクを交互に当てる。
    const yaw = -Math.atan2(4, 1);
    const linkT = 0.07 * L, hubT = 0.03 * L, pitch = linkT + hubT;
    function inPlane(mesh, u, y, offset, angle = 0) {
      mesh.position.set(lampX + u * Math.cos(yaw), y, lampZ - u * Math.sin(yaw));
      mesh.rotation.set(0, yaw, angle, 'YXZ');
      mesh.translateZ(offset);
    }
    function joint(name, u, y) {
      const hub = P[name], cap = P[name + 'Cap'];
      hub.scale.set(0.17 * L, hubT, 0.17 * L);
      cap.scale.set(0.064 * L, 0.016 * L, 0.064 * L);
      inPlane(hub, u, y, pitch / 2);
      hub.rotateX(-Math.PI / 2);
      inPlane(cap, u, y, -(linkT + cap.scale.y) / 2);
      cap.rotateX(-Math.PI / 2);
      return { u, y };
    }
    const pivot = joint('lampPivot', 0, 0.40 * W);
    const elbow = joint('lampElbow', -0.32 * L, 2.08 * W - 0.62 * L);
    const wrist = joint('lampWrist', 0.70 * L, 2.08 * W);
    const end = 0.055 * L; // リンク端から回転軸までの余白
    P.lampPost.scale.set(0.085 * L, pivot.y + end - baseY, linkT);
    inPlane(P.lampPost, 0, baseY + P.lampPost.scale.y / 2, 0);
    function arm(mesh, a, b, offset) {
      const du = b.u - a.u, dy = b.y - a.y;
      mesh.scale.set(0.09 * L, Math.hypot(du, dy) + 2 * end, linkT);
      inPlane(mesh, (a.u + b.u) / 2, (a.y + b.y) / 2, offset, Math.atan2(-du, dy));
    }
    arm(P.lampLower, pivot, elbow, pitch);
    arm(P.lampUpper, elbow, wrist, 0);

    // lampGlow も deskGroup 直下。手首から同じ傾斜軸の -Y 方向に隙間なく積む。
    let drop = -end;
    for (const [mesh, width, height] of [
      [P.lampStem, linkT, 0.18 * L + end],
      [P.lampHead, 0.48 * L, 0.36 * L],
      [P.lampRim, 0.48 * L, 0.024 * L],
      [P.lampGlow, 0.426 * L, 0.012 * L],
    ]) {
      mesh.scale.set(width, height, width);
      inPlane(mesh, wrist.u, wrist.y, pitch, Math.PI / 6);
      mesh.translateY(-drop - height / 2);
      drop += height;
    }

    // 天板の縦横比が変わるときだけ、左奥を原点とする UV に接地影を描き直す。
    if (P.top.userData.aspect !== W / D) {
      const spot = (x, z, w, d) => [0.5 + x / deskW, 0.5 + (z - cz) / deskD, w / deskW, d / deskD];
      P.top.userData.paintShadows([
        spot(0, 0, W * 1.5, D * 1.9),
        spot(monX, footZ, W * 1.7, M * 0.96),
        spot(lampX, lampZ, L * 0.82, L * 0.82),
      ]);
      P.top.userData.aspect = W / D;
    }
  }
  floor.scale.setScalar(Math.max(12, modelRadius * 60));
  floorMat.color.setRGB(...(isWall ? [0.03, 0.03, 0.032] : isDesk ? [0.13, 0.115, 0.10] : [0.99, 0.99, 0.99]), THREE.LinearSRGBColorSpace);
  scene.environmentIntensity = state.env;
  renderer.toneMappingExposure = Math.pow(2, state.exp);
  applyLights();
}

// ---------- ビーズブラスト質感 ----------
// 微細な粒状ノイズを roughnessMap（粗さのばらつき）と bumpMap（微細凹凸）に使う。
// UV が無い形状には法線優位軸のボックス投影で UV を生成する（タイル約1.5mm）。
let beadTex = null;
function getBeadTexture() {
  if (beadTex) return beadTex;
  const S = 256;
  const cv = document.createElement('canvas');
  cv.width = cv.height = S;
  const g = cv.getContext('2d');
  const img = g.createImageData(S, S);
  for (let i = 0; i < img.data.length; i += 4) {
    const v = 195 + Math.random() * 60;
    img.data[i] = img.data[i + 1] = img.data[i + 2] = v;
    img.data[i + 3] = 255;
  }
  g.putImageData(img, 0, 0);
  g.globalAlpha = 0.45;
  g.drawImage(cv, -0.5, 0);
  g.drawImage(cv, 0.5, 0);
  g.drawImage(cv, 0, -0.5);
  g.drawImage(cv, 0, 0.5);
  g.globalAlpha = 1;
  beadTex = new THREE.CanvasTexture(cv);
  beadTex.wrapS = beadTex.wrapT = THREE.RepeatWrapping;
  beadTex.colorSpace = THREE.NoColorSpace; // 粗さ・凹凸データなので色変換しない
  return beadTex;
}
// 面ごとに投影軸を決めて UV を付ける（頂点単位だと三角形の内側で引き伸ばしが出る）。
// 既存 UV があっても実寸が揃わないため、bead 用に必ず付け直す。タイル約3mm。
const _ba = new THREE.Vector3(), _bb = new THREE.Vector3(), _bc = new THREE.Vector3();
const _bab = new THREE.Vector3(), _bac = new THREE.Vector3(), _bn = new THREE.Vector3();
function ensureBeadUV(obj, s) {
  let geo = obj.geometry;
  if (!geo || geo.userData.beadUV === s) return;
  if (geo.index) {
    const ni = geo.toNonIndexed();
    obj.geometry = ni;
    geo.dispose();
    geo = ni;
  }
  const pos = geo.getAttribute('position');
  const uv = new Float32Array(pos.count * 2);
  for (let f = 0; f + 2 < pos.count; f += 3) {
    _ba.fromBufferAttribute(pos, f);
    _bb.fromBufferAttribute(pos, f + 1);
    _bc.fromBufferAttribute(pos, f + 2);
    _bab.subVectors(_bb, _ba);
    _bac.subVectors(_bc, _ba);
    _bn.crossVectors(_bab, _bac);
    const nx = Math.abs(_bn.x), ny = Math.abs(_bn.y), nz = Math.abs(_bn.z);
    const tri = [_ba, _bb, _bc];
    for (let k = 0; k < 3; k++) {
      const p = tri[k];
      let u, v;
      if (nx >= ny && nx >= nz) { u = p.z; v = p.y; }
      else if (ny >= nx && ny >= nz) { u = p.x; v = p.z; }
      else { u = p.x; v = p.y; }
      uv[(f + k) * 2] = u * s;
      uv[(f + k) * 2 + 1] = v * s;
    }
  }
  geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  geo.userData.beadUV = s;
}

// ---------- 部品マテリアル ----------
function partMaterial(part) {
  if (part.preset === 'custom') {
    const m = new THREE.MeshStandardMaterial();
    m.color.set(part.color);
    m.metalness = part.metal;
    m.roughness = part.rough;
    return m;
  }
  if (part.preset === 'step') {
    const m = stdMat(0.55, 0.56, 0.58, 0.1, 0.5);
    if (part.stepColor) m.color.copy(part.stepColor);
    return m;
  }
  const P = PRESETS[part.preset] || PRESETS.aluminum;
  const m = stdMat(P.rgb[0], P.rgb[1], P.rgb[2], P.metal, P.rough);
  if (P.bead) {
    const tex = getBeadTexture();
    m.roughnessMap = tex;
    m.bumpMap = tex;
    m.bumpScale = 0.2;
  }
  return m;
}
const PLACEHOLDER_MAT = new THREE.MeshStandardMaterial(); // 読込直後の一時マテリアル（共有・破棄しない）
function applyPartMaterial(part) {
  const P = PRESETS[part.preset];
  if (P && P.bead) {
    part.objects.forEach((o) => ensureBeadUV(o, part.uvScale ?? 0.33));
  }
  const old = new Set();
  part.objects.forEach((o) => {
    if (o.material) (Array.isArray(o.material) ? o.material : [o.material]).forEach((m) => old.add(m));
  });
  part.material = partMaterial(part);
  part.objects.forEach((o) => {
    o.material = part.material;
    o.castShadow = true;
    o.receiveShadow = true;
  });
  old.forEach((m) => { if (m !== PLACEHOLDER_MAT) m.dispose(); });
}

// ---------- 部品の表示 ----------
function setPartVisible(part, v) {
  part.visible = !!v;
  part.objects.forEach((o) => { o.visible = !!v; });
}
function visibleParts() { return parts.filter((p) => p.visible !== false); }
function visibleBox() {
  const box = new THREE.Box3();
  let any = false;
  modelRoot.updateWorldMatrix(true, true);
  for (const p of visibleParts()) for (const o of p.objects) { box.expandByObject(o); any = true; }
  return any ? box : null;
}

// ---------- レイアウト（モデル寸法連動） ----------
function defaultPlinthH() {
  const md = Math.max(modelSize.x, modelSize.y, modelSize.z, 0.01);
  return clamp(md * 0.18, 0.008, 0.06);
}
// ---------- 分解表示（レイヤー分離） ----------
// 部品を重心の高さ順に層とみなし、最下層を基準に上層ほど持ち上げる。
// オフセットは各オブジェクトの親座標系へ変換して入れる（STEP のラッパは mm・回転付きのため）。
function resetExplodePositions() {
  parts.forEach((p) => p.objects.forEach((o) => {
    if (o.userData.basePos) o.position.copy(o.userData.basePos);
  }));
}
let explodeGapCache = null; // 直近の applyExplode が使った間隔（explodeSpan と共有する）
function applyExplode() {
  if (!parts.length) return;
  resetExplodePositions();
  const t = state.explode / 100;
  if (t <= 0) { explodeGapCache = null; return; }
  modelRoot.updateWorldMatrix(true, true);
  // 積層軸（モデルローカルの +Y）をポーズ込みのワールド方向へ
  const q = new THREE.Quaternion();
  modelRoot.getWorldQuaternion(q);
  const axis = new THREE.Vector3(0, 1, 0).applyQuaternion(q);
  const layers = visibleParts().map((p) => {
    const box = new THREE.Box3();
    p.objects.forEach((o) => box.expandByObject(o));
    return { part: p, h: box.getCenter(new THREE.Vector3()).dot(axis) };
  }).sort((a, b) => a.h - b.h);
  const vb = visibleBox();
  const gap = (vb ? vb.getBoundingSphere(new THREE.Sphere()).radius : modelRadius) * 0.6;
  explodeGapCache = gap;
  layers.forEach(({ part }, rank) => {
    if (rank === 0) return;
    const dy = rank * gap * t;
    part.objects.forEach((o) => {
      if (!o.userData.basePos) o.userData.basePos = o.position.clone();
      const pq = new THREE.Quaternion();
      o.parent.getWorldQuaternion(pq).invert();
      const dirLocal = axis.clone().applyQuaternion(pq);
      const ws = new THREE.Vector3();
      o.parent.getWorldScale(ws);
      const s = (Math.abs(ws.x) + Math.abs(ws.y) + Math.abs(ws.z)) / 3 || 1;
      o.position.copy(o.userData.basePos).addScaledVector(dirLocal, dy / s);
    });
  });
}

function layoutModel() {
  resetExplodePositions();
  poseGroup.rotation.set(0, 0, 0);
  poseGroup.position.set(0, 0, 0);
  inner.position.set(0, 0, 0);
  modelRoot.position.set(0, 0, 0);
  modelRoot.updateWorldMatrix(true, true); // 親の変換をリセットした直後は matrixWorld が古い
  const box = new THREE.Box3().setFromObject(modelRoot);
  if (box.isEmpty()) return;
  const c = box.getCenter(new THREE.Vector3());
  const sz = box.getSize(new THREE.Vector3());
  modelRoot.position.set(-c.x, -box.min.y, -c.z);
  inner.position.y = -sz.y / 2;
  modelSize.copy(sz);
  modelRadius = Math.max(sz.length() / 2, 0.005);
  state.plinthH = defaultPlinthH(); // 寸法が確定してから台座・ライト等の寸法依存値を決める
  syncPlinthUI();
  buildLightPanels();
  camera.near = clamp(modelRadius / 100, 0.0005, 0.05);
  camera.far = Math.max(30, modelRadius * 300);
  camera.updateProjectionMatrix();
  controls.minDistance = modelRadius * 0.25;
  controls.maxDistance = modelRadius * 40;
  applyScene();
  applyExplode();
}

// ---------- モデル破棄 ----------
function disposeGroup(root) {
  const geos = new Set(), mats = new Set();
  root.traverse((o) => {
    if (o.geometry) geos.add(o.geometry);
    if (o.material) (Array.isArray(o.material) ? o.material : [o.material]).forEach((m) => mats.add(m));
    if (o.isInstancedMesh) o.dispose();
  });
  geos.forEach((g) => g.dispose());
  mats.forEach((m) => { if (m !== PLACEHOLDER_MAT) m.dispose(); });
}
function clearModel() {
  disposeGroup(modelRoot);
  while (modelRoot.children.length) modelRoot.remove(modelRoot.children[0]);
  parts = [];
  modelInfo = null;
}
// 構築済みモデルを一括で差し替える（読込の原子性のため、構築は staging で行う）
function commitModel(staging, newParts, info) {
  clearModel();
  while (staging.children.length) modelRoot.add(staging.children[0]);
  parts = newParts;
  modelInfo = info;
  lastSceneId = null;
  parts.forEach((p) => {
    if (p.visible === undefined) p.visible = true;
    if (p.defPreset === undefined) { p.defPreset = p.preset; p.defColor = p.color; p.defMetal = p.metal; p.defRough = p.rough; }
  });
  parts.forEach(applyPartMaterial);
  state.explode = 0;
  $('explode').value = 0;
  $('explodeVal').textContent = '0';
  layoutModel();
  buildPartPanel();
  updateModelInfo();
  syncViewerLink();
}
let loadGen = 0;   // 読込の世代。古い世代の結果は破棄する
let loadBusy = false;

// ---------- OCCT（棚の STEP） ----------
let occtPromise = null;
function getOcct() {
  if (!occtPromise) {
    occtPromise = window.occtimportjs({
      locateFile: (f) => new URL('assets/' + f, document.baseURI).href,
    });
  }
  return occtPromise;
}
async function sha16(buf) {
  const h = await crypto.subtle.digest('SHA-256', buf);
  return [...new Uint8Array(h)].slice(0, 8).map((b) => b.toString(16).padStart(2, '0')).join('');
}
// STEP バイト列のブラウザキャッシュ（Cache API）。検査モードとキーを揃え、
// モード切替時の再ダウンロードをなくす。版は manifest の sha256 で区別する。
async function fetchStepBuffer(url, sha) {
  try {
    if (sha && window.caches) {
      const cache = await caches.open('step-files-v1');
      const key = url + '#sha=' + String(sha).slice(0, 16);
      const hit = await cache.match(key);
      if (hit) return new Uint8Array(await hit.arrayBuffer());
      const res = await fetch(url, { cache: 'no-store' });
      if (!res.ok) throw new Error('fetch ' + res.status);
      const buf = new Uint8Array(await res.arrayBuffer());
      const absKey = new URL(key, location.href).href;
      cache.put(key, new Response(buf.slice())).catch(() => {});
      cache.keys().then((reqs) => {
        reqs.forEach((r) => {
          if (r.url.split('#')[0] === new URL(url, location.href).href && r.url !== absKey) cache.delete(r);
        });
      }).catch(() => {});
      return buf;
    }
  } catch (e) { /* キャッシュが使えない環境では通常取得に落とす */ }
  const res = await fetch(url, { cache: 'no-store' });
  if (!res.ok) throw new Error('fetch ' + res.status);
  return new Uint8Array(await res.arrayBuffer());
}
function meshColorOf(m) {
  let c = m.color;
  if (!c && Array.isArray(m.brep_faces) && m.brep_faces.length) {
    const counts = new Map();
    for (const f of m.brep_faces) {
      if (f.color) {
        const k = f.color.join(',');
        counts.set(k, (counts.get(k) || 0) + 1);
      }
    }
    let best = null, bn = -1;
    for (const [k, n] of counts) if (n > bn) { bn = n; best = k; }
    if (best) c = best.split(',').map(Number);
  }
  if (!c) return null;
  const a = Array.isArray(c) ? c : [c.r, c.g, c.b];
  if (a.length < 3 || a.some((v) => typeof v !== 'number')) return null;
  // OCCT は色を linear で返す（実測: COLOUR_RGB 0.5 -> 約0.214）。変換せず受け取る
  return new THREE.Color().setRGB(a[0], a[1], a[2], THREE.LinearSRGBColorSpace);
}

function stepGeometry(m) {
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(m.attributes.position.array, 3));
  if (m.attributes.normal && m.attributes.normal.array) {
    geo.setAttribute('normal', new THREE.Float32BufferAttribute(m.attributes.normal.array, 3));
  }
  if (m.index && m.index.array) geo.setIndex(m.index.array);
  if (!geo.getAttribute('normal')) geo.computeVertexNormals();
  return geo;
}
// 同名・同色のメッシュ群を1つのジオメトリに結合する（部品点数の削減）。結合できなければ null。
function mergedStepGeometry(meshes) {
  let vTotal = 0, iTotal = 0;
  for (const m of meshes) {
    if (!m.attributes || !m.attributes.position || !m.attributes.normal || !m.index || !m.index.array) return null;
    vTotal += m.attributes.position.array.length / 3;
    iTotal += m.index.array.length;
  }
  const pos = new Float32Array(vTotal * 3), nor = new Float32Array(vTotal * 3);
  const idxArr = new Uint32Array(iTotal);
  let vo = 0, io = 0;
  for (const m of meshes) {
    pos.set(m.attributes.position.array, vo * 3);
    nor.set(m.attributes.normal.array, vo * 3);
    const ia = m.index.array;
    for (let i = 0; i < ia.length; i++) idxArr[io + i] = ia[i] + vo;
    vo += m.attributes.position.array.length / 3;
    io += ia.length;
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
  geo.setIndex(new THREE.BufferAttribute(idxArr, 1));
  return geo;
}

async function loadStepModel(project, files, opts = {}) {
  if (loadBusy) { showToast('読み込み中です。'); return false; }
  const gen = ++loadGen;
  loadBusy = true;
  const abort = (msg) => {
    loadBusy = false;
    setBusy(false);
    if (msg) showToast(msg);
    return false;
  };
  setBusy(true, 'CADエンジンを初期化しています…');
  let occt;
  try { occt = await getOcct(); }
  catch (e) { return abort('CADエンジンの読み込みに失敗しました。'); }
  // 現在のモデルには触れず staging に構築し、全て揃ってから差し替える
  const staging = new THREE.Group();
  const wrapper = new THREE.Group();
  wrapper.rotation.x = state.up === 'z' ? -Math.PI / 2 : 0; // STEP Z-up -> three Y-up
  wrapper.scale.setScalar(0.001); // mm -> m
  staging.add(wrapper);
  const newParts = [];
  const fileInfos = [];
  let failures = 0;
  for (const name of files) {
    setBusy(true, '取得・解析しています… ' + name);
    let buf;
    try {
      const fe = manifest && manifest.projects && manifest.projects[project]
        ? (manifest.projects[project].files || []).find((f) => f.name === name) : null;
      buf = await fetchStepBuffer('/' + encodeURIComponent(project) + '/' + encodeURIComponent(name), fe && fe.sha256);
    } catch (e) { showToast('取得に失敗しました: ' + name); failures++; continue; }
    let result;
    try { result = occt.ReadStepFile(buf, { linearUnit: 'millimeter' }); }
    catch (e) {
      try { result = occt.ReadStepFile(buf, null); }
      catch (e2) { showToast('解析に失敗しました: ' + name); failures++; continue; }
    }
    if (!result || !result.success || !result.meshes || !result.meshes.length) {
      showToast('形状を取り出せませんでした: ' + name);
      failures++;
      continue;
    }
    fileInfos.push({ name, size: buf.byteLength, sha: await sha16(buf) });
    // 同名・同色のソリッドは1部品にまとめる（例: スイッチ36個→1部品）
    const groups = new Map();
    result.meshes.forEach((m, idx) => {
      const pos = m.attributes && m.attributes.position ? m.attributes.position.array : null;
      if (!pos) return;
      const col = meshColorOf(m);
      const key = m.name ? m.name + '|' + (col ? col.getHexString() : '') : '#' + idx;
      if (!groups.has(key)) groups.set(key, { name: m.name || `${name} #${idx + 1}`, color: col, meshes: [] });
      groups.get(key).meshes.push(m);
    });
    let gidx = 0;
    for (const g of groups.values()) {
      const geo = g.meshes.length === 1 ? stepGeometry(g.meshes[0]) : mergedStepGeometry(g.meshes);
      if (!geo) { // 結合できない場合は個別部品に戻す
        for (const m of g.meshes) {
          const mesh = new THREE.Mesh(stepGeometry(m), PLACEHOLDER_MAT);
          wrapper.add(mesh);
          newParts.push({
            key: `${project}/${name}#${gidx++}`, name: g.name,
            objects: [mesh], preset: 'step', stepColor: g.color,
            color: '#c9ccd1', metal: 0.1, rough: 0.5, material: null, uvScale: 0.33, // 形状は mm 単位
          });
        }
        continue;
      }
      const mesh = new THREE.Mesh(geo, PLACEHOLDER_MAT);
      wrapper.add(mesh);
      newParts.push({
        key: `${project}/${name}#${gidx++}`,
        name: g.name,
        objects: [mesh], preset: 'step', stepColor: g.color,
        color: '#c9ccd1', metal: 0.1, rough: 0.5, material: null, uvScale: 0.33, // 形状は mm 単位
      });
    }
  }
  if (gen !== loadGen) { disposeGroup(staging); return abort(null); }
  if (!newParts.length || (opts.strict && failures > 0)) {
    disposeGroup(staging);
    return abort(opts.strict && failures > 0
      ? '一部のファイルを読めなかったため、モデルは切り替えませんでした。'
      : '部品を読み込めませんでした。');
  }
  loadBusy = false;
  setBusy(false);
  commitModel(staging, newParts, { type: 'step', project, files: fileInfos });
  setStatus(`${project} / ${fileInfos.length} ファイル・${newParts.length} 部品を表示しています。`, 'ok');
  loadProjectScenes(project);
  return true;
}

// ---------- 部品パネル ----------
function buildPartPanel() {
  const host = $('part-list');
  host.innerHTML = '';
  $('sec-parts').hidden = parts.length === 0;
  parts.forEach((part) => {
    const box = document.createElement('div');
    box.className = 'partbox';
    const head = document.createElement('div');
    head.className = 'phead';
    const nm = document.createElement('div');
    nm.className = 'pname';
    nm.textContent = part.name;
    nm.title = part.key;
    const vis = document.createElement('button');
    vis.type = 'button';
    vis.className = 'btn visbtn';
    vis.title = '表示／非表示';
    vis.setAttribute('aria-label', part.name + ' の表示切替');
    vis.setAttribute('aria-pressed', part.visible !== false ? 'true' : 'false');
    vis.textContent = part.visible !== false ? '表示中' : '非表示';
    vis.addEventListener('click', () => {
      setPartVisible(part, part.visible === false);
      vis.setAttribute('aria-pressed', part.visible !== false ? 'true' : 'false');
      vis.textContent = part.visible !== false ? '表示中' : '非表示';
      box.classList.toggle('off', part.visible === false);
      applyExplode();
    });
    head.append(nm, vis);
    box.appendChild(head);
    box.classList.toggle('off', part.visible === false);
    const sel = document.createElement('select');
    sel.className = 'btn';
    for (const [k, P] of Object.entries(PRESETS)) {
      const o = document.createElement('option');
      o.value = k; o.textContent = P.label;
      sel.appendChild(o);
    }
    sel.value = part.preset;
    box.appendChild(sel);
    const customBox = document.createElement('div');
    const mkRange = (label, min, max, step, get, set) => {
      const lab = document.createElement('label');
      lab.className = 'ctl';
      const val = document.createElement('span');
      val.className = 'val';
      val.textContent = String(get());
      lab.append(label, val);
      const inp = document.createElement('input');
      inp.type = 'range'; inp.min = min; inp.max = max; inp.step = step; inp.value = get();
      inp.addEventListener('input', () => { set(Number(inp.value)); val.textContent = inp.value; applyPartMaterial(part); });
      lab.appendChild(inp);
      return lab;
    };
    const colorLab = document.createElement('label');
    colorLab.className = 'ctl';
    colorLab.textContent = '色';
    const ci = document.createElement('input');
    ci.type = 'color'; ci.value = part.color;
    ci.addEventListener('input', () => { part.color = ci.value; applyPartMaterial(part); });
    colorLab.appendChild(ci);
    customBox.append(
      colorLab,
      mkRange('金属度', 0, 1, 0.05, () => part.metal, (v) => { part.metal = v; }),
      mkRange('粗さ', 0, 1, 0.05, () => part.rough, (v) => { part.rough = v; }));
    customBox.style.display = part.preset === 'custom' ? '' : 'none';
    box.appendChild(customBox);
    sel.addEventListener('change', () => {
      part.preset = sel.value;
      customBox.style.display = part.preset === 'custom' ? '' : 'none';
      applyPartMaterial(part);
    });
    host.appendChild(box);
  });
}
function updateModelInfo() {
  const el = $('model-info');
  if (!modelInfo) { el.textContent = '—'; return; }
  const mm = (v) => (v * 1000).toFixed(1);
  const dims = `寸法 ${mm(modelSize.x)} × ${mm(modelSize.z)} × ${mm(modelSize.y)} mm`;
  el.textContent = `${modelInfo.project} / ${modelInfo.files.map((f) => f.name).join(', ')} ／ ${dims}`;
}
function syncViewerLink() {
  const mr = $('mode-rotate');
  const me = $('mode-edit');
  let href = 'index.html';
  if (modelInfo && modelInfo.type === 'step') {
    const q = new URLSearchParams();
    q.set('p', modelInfo.project);
    modelInfo.files.forEach((f) => q.append('f', f.name));
    href = 'index.html?' + q.toString();
    if (me) {
      const q2 = new URLSearchParams(q);
      q2.set('review', '1');
      me.href = 'index.html?' + q2.toString();
    }
  } else if (me) {
    me.href = 'index.html';
  }
  if (mr) mr.href = href;
}

// ---------- 棚（manifest） ----------
let manifest = null;
function renderFileList(keepFiles) {
  const slug = $('sel-project').value;
  const host = $('file-list');
  host.innerHTML = '';
  const proj = manifest && manifest.projects ? manifest.projects[slug] : null;
  if (!proj || !proj.files || !proj.files.length) {
    host.innerHTML = '<div class="empty-note">ファイルがありません。</div>';
    return;
  }
  proj.files.forEach((f) => {
    const row = document.createElement('label');
    row.className = 'file-row';
    const cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.value = f.name;
    cb.checked = !!((modelInfo && modelInfo.type === 'step' && modelInfo.project === slug
      && modelInfo.files.some((x) => x.name === f.name))
      || (keepFiles && keepFiles.includes(f.name)));
    const nm = document.createElement('span');
    nm.className = 'fname mono'; nm.textContent = f.name; nm.title = f.name;
    const meta = document.createElement('span');
    meta.className = 'fmeta mono';
    meta.textContent = f.size >= 1048576 ? (f.size / 1048576).toFixed(2) + ' MB' : Math.round(f.size / 1024) + ' KB';
    row.append(cb, nm, meta);
    host.appendChild(row);
  });
}
function renderProjectSelect(keep, keepFiles) {
  const sel = $('sel-project');
  const names = manifest && manifest.projects ? Object.keys(manifest.projects).sort() : [];
  const cur = keep || sel.value;
  sel.innerHTML = '';
  names.forEach((n) => {
    const o = document.createElement('option');
    o.value = n; o.textContent = n;
    sel.appendChild(o);
  });
  if (names.includes(cur)) sel.value = cur;
  renderFileList(keepFiles);
}
// 棚の最新状態を取り直してファイル一覧だけを更新する（読み込み済みの
// モデルやカメラには触らない）。チェック状態は維持する。
async function refreshShelf() {
  const curProject = $('sel-project').value;
  const curChecked = [...$('file-list').querySelectorAll('input[type="checkbox"]:checked')].map((cb) => cb.value);
  const oldNames = manifest && manifest.projects && manifest.projects[curProject] && manifest.projects[curProject].files
    ? manifest.projects[curProject].files.map((f) => f.name) : [];
  const oldUpdated = manifest && manifest.updatedAt;
  try {
    const res = await fetch('/manifest.json', { cache: 'no-store' });
    if (!res.ok) throw new Error('manifest fetch failed');
    manifest = await res.json();
    renderProjectSelect(curProject, curChecked);
    const newNames = manifest.projects && manifest.projects[curProject] && manifest.projects[curProject].files
      ? manifest.projects[curProject].files.map((f) => f.name).filter((n) => !oldNames.includes(n)) : [];
    if (newNames.length) showToast(`新しいファイルが ${newNames.length} 件あります: ${newNames.join(', ')}`, true);
    else if (oldUpdated && manifest.updatedAt !== oldUpdated) showToast('棚が更新されています（このプロジェクトに新しいファイルはありません）。', true);
    else showToast('棚は最新のままです。', true);
  } catch (e) { showToast('棚の情報を取得できませんでした。'); }
}
$('btn-refresh-shelf').addEventListener('click', refreshShelf);
$('sel-project').addEventListener('change', () => renderFileList());
$('btn-load').addEventListener('click', async () => {
  const files = [...$('file-list').querySelectorAll('input[type="checkbox"]:checked')].map((cb) => cb.value);
  if (!files.length) { showToast('ファイルが選択されていません。'); return; }
  if (await loadStepModel($('sel-project').value, files)) { CAMS.hero(); setPaneTab('parts'); }
});
$('sel-up').addEventListener('change', async (e) => {
  state.up = e.target.value;
  if (modelInfo && modelInfo.type === 'step') {
    const { project, files } = modelInfo;
    if (await loadStepModel(project, files.map((f) => f.name))) CAMS.hero();
  }
});

// ---------- カメラ ----------
function explodeSpan() {
  const n = visibleParts().length;
  return state.explode > 0 && n > 1
    ? (n - 1) * (explodeGapCache ?? modelRadius * 0.6) * (state.explode / 100) : 0;
}
function fitForRadius(radius, aspect) {
  const v = THREE.MathUtils.degToRad(camera.fov) / 2;
  const h = Math.atan(Math.tan(v) * (aspect ?? camera.aspect));
  return radius / Math.sin(Math.min(v, h)) * 1.06;
}
function fitDist() {
  if (parts.length && visibleParts().length !== parts.length) {
    const b = visibleBox();
    if (b) return fitForRadius(b.getBoundingSphere(new THREE.Sphere()).radius);
  }
  return fitForRadius(modelRadius + explodeSpan() / 2);
}
function setCam(dir, distScale = 1, up = new THREE.Vector3(0, 1, 0)) {
  controls.minDistance = modelRadius * 0.25; // 場面適用で緩めた最小距離を既定へ戻す
  let tgt = lightTarget();
  if (parts.length && visibleParts().length !== parts.length) {
    const b = visibleBox();
    if (b) tgt = b.getCenter(new THREE.Vector3());
  } else {
    const span = explodeSpan();
    if (span > 0) {
      // 分解後の重心は積層軸方向へ span/2 ずれるので、注視点も追随させる
      const q = new THREE.Quaternion();
      modelRoot.getWorldQuaternion(q);
      tgt.addScaledVector(new THREE.Vector3(0, 1, 0).applyQuaternion(q), span / 2);
    }
  }
  const d = dir.clone().normalize().multiplyScalar(fitDist() * distScale);
  if (!camera.up.equals(up)) { camera.up.copy(up); makeControls(); }
  camera.position.copy(tgt).add(d);
  controls.target.copy(tgt);
  controls.update();
}
const CAMS = {
  hero: () => setCam(new THREE.Vector3(0.82, 0.45, 1.0)),
  angle: () => setCam(new THREE.Vector3(0.55, 0.9, 0.8)),
  top: () => {
    if (state.scene === 'wall') return CAMS.front();
    setCam(new THREE.Vector3(0, 1, 0.0001), 0.95, new THREE.Vector3(0, 0, -1));
  },
  front: () => setCam(new THREE.Vector3(0, 0, 1), state.scene === 'wall' ? 1.35 : 1.05),
};
document.querySelectorAll('#camBtns button').forEach((b) => {
  b.addEventListener('click', () => CAMS[b.dataset.cam]());
});

// ---------- 視点（検査モードの視点ツールと同等） ----------
// 注視点と距離はそのままに、向きだけを軸へ合わせる。全体表示だけは
// 注視点をモデル中心へ戻して全体が入る距離にする。
const VIEW_DIR = {
  iso: new THREE.Vector3(1, 0.75, 1).normalize(),
  top: new THREE.Vector3(0, 1, 0.0001).normalize(),
  bottom: new THREE.Vector3(0, -1, 0.0001).normalize(),
  front: new THREE.Vector3(0, 0, 1),
  back: new THREE.Vector3(0, 0, -1),
  left: new THREE.Vector3(-1, 0, 0),
  right: new THREE.Vector3(1, 0, 0),
};
function setView(dir) {
  if (!parts.length) return;
  const tgt = controls.target.clone();
  const len = camera.position.distanceTo(tgt);
  if (!isFinite(len) || len <= 0) { setCam(VIEW_DIR.iso); return; }
  const up = dir === 'top' ? new THREE.Vector3(0, 0, -1)
    : dir === 'bottom' ? new THREE.Vector3(0, 0, 1)
    : new THREE.Vector3(0, 1, 0);
  camera.up.copy(up);
  makeControls(); // 慣性を残さないため作り直す（検査モードの resetControls 相当）
  controls.target.copy(tgt);
  camera.position.copy(tgt).add(VIEW_DIR[dir].clone().multiplyScalar(len));
  controls.update();
}
document.querySelectorAll('[data-view]').forEach((b) => {
  b.addEventListener('click', () => {
    if (b.dataset.view === 'fit') { if (parts.length) setCam(VIEW_DIR.iso); }
    else setView(b.dataset.view);
  });
});

// ---------- 全体 UI ----------
function fmtVal(v, step) { return step < 1 ? Number(v).toFixed(2) : String(Math.round(v)); }
function bindGlobal(id, valId, get, set, after) {
  const el = $(id);
  el.value = get();
  $(valId).textContent = fmtVal(get(), Number(el.step));
  el.addEventListener('input', () => {
    set(Number(el.value));
    $(valId).textContent = fmtVal(el.value, Number(el.step));
    if (after) after(); else applyScene();
  });
}
bindGlobal('fov', 'fovVal', () => state.fov, (v) => { state.fov = v; camera.fov = v; camera.updateProjectionMatrix(); }, () => {});
bindGlobal('env', 'envVal', () => state.env, (v) => { state.env = v; });
bindGlobal('exp', 'expVal', () => state.exp, (v) => { state.exp = v; });
bindGlobal('plinthH', 'plinthHVal', () => Math.round(state.plinthH * 1000), (v) => { state.plinthH = v / 1000; });
bindGlobal('plinthM', 'plinthMVal', () => Math.round(state.plinthMargin * 100), (v) => { state.plinthMargin = v / 100; });
bindGlobal('explode', 'explodeVal', () => state.explode, (v) => { state.explode = v; }, applyExplode);
function syncPlinthUI() {
  $('plinthH').value = Math.round(state.plinthH * 1000);
  $('plinthHVal').textContent = String(Math.round(state.plinthH * 1000));
  $('plinthM').value = Math.round(state.plinthMargin * 100);
  $('plinthMVal').textContent = String(Math.round(state.plinthMargin * 100));
}

const LIGHT_DEFS = [
  { key: 'az', label: '方位角°', min: -180, max: 180, step: 1 },
  { key: 'el', label: '仰角°', min: 2, max: 90, step: 1 },
  { key: 'dist', label: '距離 m', min: 0.05, max: 2, step: 0.01 },
  { key: 'intensity', label: '強さ (cd)', min: 0, max: 10, step: 0.05 },
  { key: 'angle', label: 'コーン角°', min: 8, max: 80, step: 1 },
  { key: 'penumbra', label: 'ペナンブラ', min: 0, max: 1, step: 0.05 },
];
function buildLightPanels() {
  const host = $('lights');
  host.innerHTML = '<h2>ライト</h2>';
  const distMax = Math.max(2, modelRadius * 12);
  state.lights.forEach((L, i) => {
    const box = document.createElement('div');
    box.className = 'lightbox';
    const h = document.createElement('h3');
    h.innerHTML = `ライト${i + 1} <label><input type="checkbox" ${L.on ? 'checked' : ''}> 有効</label>`;
    h.querySelector('input').addEventListener('change', (e) => { L.on = e.target.checked; applyLights(); });
    box.appendChild(h);
    for (const def of LIGHT_DEFS) {
      const lab = document.createElement('label');
      lab.className = 'ctl';
      lab.innerHTML = `${def.label} <span class="val">${fmtVal(L[def.key], def.step)}</span>`;
      const inp = document.createElement('input');
      inp.type = 'range'; inp.min = def.min; inp.max = def.key === 'dist' ? distMax : def.max;
      inp.step = def.step; inp.value = L[def.key];
      inp.addEventListener('input', () => {
        L[def.key] = Number(inp.value);
        lab.querySelector('.val').textContent = fmtVal(inp.value, def.step);
        applyLights();
      });
      lab.appendChild(inp);
      box.appendChild(lab);
    }
    const cl = document.createElement('label');
    cl.className = 'ctl'; cl.textContent = '色';
    const ci = document.createElement('input');
    ci.type = 'color'; ci.value = L.color;
    ci.addEventListener('input', () => { L.color = ci.value; applyLights(); });
    cl.appendChild(ci);
    box.appendChild(cl);
    host.appendChild(box);
  });
}
function setScene(name, moveCam = true) {
  lastSceneId = null; // スタジオを手で切り替えたら場面の適用は終わったものとする
  state.scene = name;
  const S = SCENES[name];
  state.env = S.env; state.exp = S.exp;
  const k = radiusScale();
  // decay=2 では照度が距離の二乗で変わるため、プリセットの目標照度を保つよう強さも k² で拡縮する
  state.lights = structuredClone(S.lights).map((L) => ({ ...L, dist: L.dist * k, intensity: L.intensity * k * k }));
  $('env').value = state.env; $('envVal').textContent = fmtVal(state.env, Number($('env').step));
  $('exp').value = state.exp; $('expVal').textContent = fmtVal(state.exp, Number($('exp').step));
  document.querySelectorAll('#sceneBtns button').forEach((b) => b.classList.toggle('on', b.dataset.scene === name));
  buildLightPanels();
  applyScene();
  if (moveCam) (name === 'wall' ? CAMS.front : CAMS.hero)();
}
document.querySelectorAll('#sceneBtns button').forEach((b) => {
  b.addEventListener('click', () => setScene(b.dataset.scene));
});

// ---------- キャプチャ ----------
function stamp() {
  const d = new Date(), p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}
function download(url, name) {
  const a = document.createElement('a');
  a.href = url; a.download = name; a.click();
}
function modelLabel() {
  if (!modelInfo) return 'photo';
  return modelInfo.project;
}
let capturing = false;
$('capture').addEventListener('click', () => {
  if (capturing) return;
  capturing = true;
  const [w, h] = $('capRes').value.split('x').map(Number);
  const pr = renderer.getPixelRatio();
  try {
    renderer.setPixelRatio(1);
    renderer.setSize(w, h, false);
    camera.aspect = w / h; camera.updateProjectionMatrix();
    renderer.render(scene, camera);
    canvas.toBlob((blob) => {
      capturing = false;
      if (blob) download(URL.createObjectURL(blob), lastSceneId ? `${modelLabel()}-${lastSceneId}-${stamp()}.png` : `${modelLabel()}-photo-${stamp()}.png`);
    });
  } finally {
    renderer.setPixelRatio(pr);
    onResize();
  }
});

// ---------- JSON 書き出し / 読み込み ----------
const b3 = (v) => [v.x, -v.z, v.y].map((n) => Math.round(n * 10000) / 10000);
function exportState() {
  const tgt = lightTarget();
  return {
    app: 'step-viewer-photo', version: 3,
    meta: {
      canonical: 'three 側の値が正本。blender* は (x,-z,y) で導出した参考値',
      units: 'meters',
      coordinates: 'three: Y-up / blender: Z-up, blender = (x, -z, y)',
      toneMapping: 'three ACESFilmic vs Blender AgX — 方式差により完全一致はしない',
      exposureRule: 'multiplier = 2 ** exposureEV',
      environment: 'three の環境強度。Blender World 強度と同値ではない',
      environmentSource: envSource,
      modelSizeMeters: modelSize.toArray(),
      pose: state.scene === 'wall' ? 'wall-hung: model rotated +90deg about its center (top faces camera)'
        : state.scene === 'museum' ? `on plinth (height ${state.plinthH} m)`
        : state.scene === 'desk' ? 'on a wooden desk with monitor and lamp props' : 'on floor',
    },
    model: modelInfo,
    upAxis: state.up,
    partMaterials: parts.map((p) => ({ key: p.key, name: p.name, preset: p.preset, color: p.color, metal: p.metal, rough: p.rough, visible: p.visible !== false })),
    scene: state.scene, fovDegVertical: state.fov, explode: state.explode,
    environmentIntensity: state.env, exposureEV: state.exp,
    plinth: { height: state.plinthH, margin: state.plinthMargin },
    camera: {
      position: camera.position.toArray(), target: controls.target.toArray(),
      up: camera.up.toArray(), aspect: camera.aspect,
      blender: { position: b3(camera.position), target: b3(controls.target), up: b3(camera.up.clone().normalize()) },
    },
    lights: state.lights.map((L, i) => {
      const p = spotLights[i].position;
      return { name: `light${i + 1}`, enabled: L.on, azimuthDeg: L.az, elevationDeg: L.el,
        distance: L.dist, intensity: L.intensity,
        intensityNote: 'three は decay=2 の物理減衰、強さは candela。Blender のスポットエネルギー（W）へは目視校正が必要',
        angleHalfDeg: L.angle, blenderSpotSizeDeg: L.angle * 2, penumbra: L.penumbra,
        color: L.color, position: p.toArray(), blenderPosition: b3(p), blenderTarget: b3(tgt) };
    }),
    capture: { size: $('capRes').value },
  };
}
$('exportJson').addEventListener('click', () => {
  const blob = new Blob([JSON.stringify(exportState(), null, 2)], { type: 'application/json' });
  download(URL.createObjectURL(blob), `${modelLabel()}-photo-${stamp()}.json`);
});
function validateState(j) {
  const num = (v, name, min, max) => {
    if (typeof v !== 'number' || !Number.isFinite(v) || v < min || v > max) throw new Error(`${name} が範囲外`);
    return v;
  };
  const vec3 = (a, name) => {
    if (!Array.isArray(a) || a.length !== 3 || !a.every((x) => typeof x === 'number' && Number.isFinite(x))) throw new Error(`${name} が不正`);
    return a;
  };
  const upVec = (a) => {
    if (a == null) return null;
    const v = vec3(a, 'up');
    if (v[0] === 0 && v[1] === 0 && v[2] === 0) throw new Error('up が不正');
    return v;
  };
  const lights = (arr, maxI) => {
    if (!Array.isArray(arr) || arr.length !== 3) throw new Error('ライトは3灯必須');
    return arr.map((L) => ({
      on: !!L.enabled,
      az: num(L.azimuthDeg, '方位角', -180, 180),
      el: num(L.elevationDeg, '仰角', 0, 90),
      dist: num(L.distance, '距離', 0.05, 50),
      intensity: num(L.intensity, '強さ', 0, maxI),
      angle: num(L.angleHalfDeg ?? L.angleDeg, 'コーン角', 1, 90),
      penumbra: num(L.penumbra, 'ペナンブラ', 0, 1),
      color: /^#[0-9a-fA-F]{6}$/.test(L.color ?? '') ? L.color : '#ffffff',
    }));
  };
  const rescaleLegacyLights = (arr) => lights(arr, 5000).map((L) => ({
    ...L,
    // 旧方式（decay=0）の過大な強さを、新方式（decay=2、candela）へ概算換算する
    intensity: clamp((L.intensity / 100) * L.dist * L.dist, 0, 10),
  }));
  if (j && j.app === 'photo-studio') {
    // 旧スタジオ v1: モデル指定は持たない（現在のモデルに設定だけを適用する）
    if (!Object.hasOwn(SCENES, j.scene)) throw new Error('シーンが不正');
    return { legacy: true, model: null, upAxis: null, partMaterials: [],
      scene: j.scene, lights: rescaleLegacyLights(j.lights),
      env: j.environmentIntensity != null ? num(j.environmentIntensity, '環境光', 0, 2) : null,
      exp: j.exposureEV != null ? num(j.exposureEV, '露出', -2, 2) : null,
      fov: (j.fovDegVertical ?? j.fovDeg) != null ? num(j.fovDegVertical ?? j.fovDeg, 'FOV', 10, 90) : null,
      plinth: null,
      camera: j.camera ? { position: vec3(j.camera.position, 'カメラ位置'), target: vec3(j.camera.target, '注視点'), up: upVec(j.camera.up) } : null,
      capSize: typeof j.capture?.size === 'string' ? j.capture.size : null };
  }
  if (!j || j.app !== 'step-viewer-photo') throw new Error('step-viewer-photo の JSON ではない');
  if (j.version !== 2 && j.version !== 3) throw new Error('未対応の version です');
  if (!Object.hasOwn(SCENES, j.scene)) throw new Error('シーンが不正');
  let model = null;
  if (j.model != null) {
    const m = j.model;
    const okStep = m.type === 'step' && typeof m.project === 'string' && Array.isArray(m.files)
      && m.files.length > 0 && m.files.every((f) => f && typeof f.name === 'string');
    if (m.type === 'builtin') throw new Error('製品構成（minimap36）は廃止されました。この設定のモデル指定は使えません');
    if (okStep) model = m;
    else throw new Error('モデル参照が不正');
  }
  return {
    legacy: false, model,
    upAxis: j.upAxis === 'y' || j.upAxis === 'z' ? j.upAxis : null,
    partMaterials: Array.isArray(j.partMaterials) ? j.partMaterials.filter((p) => p && typeof p.key === 'string'
      && Object.hasOwn(PRESETS, p.preset)) : [],
    // v2 は decay=0 時代の強さなので v1 と同じ換算を通す。v3 が現行方式
    scene: j.scene, lights: j.version === 2 ? rescaleLegacyLights(j.lights) : lights(j.lights, 10),
    env: j.environmentIntensity != null ? num(j.environmentIntensity, '環境光', 0, 2) : null,
    exp: j.exposureEV != null ? num(j.exposureEV, '露出', -2, 2) : null,
    fov: j.fovDegVertical != null ? num(j.fovDegVertical, 'FOV', 15, 70) : null,
    explode: j.explode != null ? num(j.explode, '分解', 0, 100) : null,
    plinth: j.plinth ? { height: num(j.plinth.height, '台座の高さ', 0, 0.1), margin: num(j.plinth.margin, '台座の余白', 0, 1) } : null,
    camera: j.camera ? { position: vec3(j.camera.position, 'カメラ位置'), target: vec3(j.camera.target, '注視点'), up: upVec(j.camera.up) } : null,
    capSize: typeof j.capture?.size === 'string' ? j.capture.size : null,
  };
}
$('importJson').addEventListener('click', () => $('importFile').click());
// 検証済みの設定状態を適用する（設定 JSON 読込とマイ場面で共用）
async function applyImportedState(v, okMessage) {
    // モデルの切替が必要なら先に読み込む
    if (v.model && v.model.type === 'step') {
      const same = modelInfo && modelInfo.type === 'step' && modelInfo.project === v.model.project
        && modelInfo.files.length === v.model.files.length
        && modelInfo.files.every((x, i) => x.name === v.model.files[i].name);
      if (!same || (v.upAxis && v.upAxis !== state.up)) {
        if (v.upAxis) { state.up = v.upAxis; $('sel-up').value = v.upAxis; }
        if (!(await loadStepModel(v.model.project, v.model.files.map((x) => x.name), { strict: true }))) throw new Error('モデルの読み込みに失敗');
      }
      const shaDiff = modelInfo.files.some((x, i) => v.model.files[i].sha && x.sha !== v.model.files[i].sha);
      if (shaDiff) showToast('モデルの版が JSON 作成時と異なります。部品の対応付けを確認してください。', true);
    }
    // 部品マテリアルをキーで対応付け（列挙されていない部品は全表示に戻す: 旧形式の再現性）
    parts.forEach((p) => setPartVisible(p, true));
    let unmatched = 0;
    for (const pm of v.partMaterials) {
      const part = parts.find((p) => p.key === pm.key);
      if (!part) { unmatched++; continue; }
      part.preset = pm.preset;
      if (typeof pm.color === 'string' && /^#[0-9a-fA-F]{6}$/.test(pm.color)) part.color = pm.color;
      if (Number.isFinite(pm.metal)) part.metal = clamp(Number(pm.metal), 0, 1);
      if (Number.isFinite(pm.rough)) part.rough = clamp(Number(pm.rough), 0, 1);
      applyPartMaterial(part);
      setPartVisible(part, pm.visible !== false);
    }
    if (unmatched) showToast(`${unmatched} 件の部品マテリアルを対応付けできませんでした。`, true);
    buildPartPanel();
    if (v.plinth) {
      state.plinthH = v.plinth.height;
      state.plinthMargin = v.plinth.margin;
      syncPlinthUI();
    }
    setScene(v.scene, false);
    if (v.env != null) state.env = v.env;
    if (v.exp != null) state.exp = v.exp;
    state.lights = v.lights;
    if (v.fov) { state.fov = v.fov; camera.fov = v.fov; camera.updateProjectionMatrix(); $('fov').value = v.fov; $('fovVal').textContent = v.fov; }
    { const ex = v.explode ?? 0; state.explode = ex; $('explode').value = ex; $('explodeVal').textContent = String(ex); }
    $('env').value = state.env; $('envVal').textContent = fmtVal(state.env, Number($('env').step));
    $('exp').value = state.exp; $('expVal').textContent = fmtVal(state.exp, Number($('exp').step));
    if (v.capSize && [...$('capRes').options].some((o) => o.value === v.capSize)) $('capRes').value = v.capSize;
    buildLightPanels();
    applyScene();
    applyExplode();
    if (v.camera) {
      if (v.camera.up) {
        const up = new THREE.Vector3().fromArray(v.camera.up).normalize();
        if (!camera.up.equals(up)) { camera.up.copy(up); makeControls(); }
      }
      camera.position.fromArray(v.camera.position);
      controls.target.fromArray(v.camera.target);
      controls.update();
    }
    setStatus(okMessage, 'ok');
}
$('importFile').addEventListener('change', async (e) => {
  const f = e.target.files[0];
  if (!f) return;
  try {
    const v = validateState(JSON.parse(await f.text())); // 検証を通るまで現在の状態は壊さない
    await applyImportedState(v, '設定 JSON を読み込みました。');
  } catch (err) {
    alert(`読み込みに失敗: ${err.message}`);
  }
  e.target.value = '';
});

// ---------- マイ場面（現在の設定を名前付きで保存・再適用） ----------
const USER_SCENES_KEY = 'stepViewerPhotoUserScenes';
function loadUserScenes() {
  try { const a = JSON.parse(localStorage.getItem(USER_SCENES_KEY) || '[]'); return Array.isArray(a) ? a : []; }
  catch (e) { return []; }
}
function saveUserScenes(list) {
  try { localStorage.setItem(USER_SCENES_KEY, JSON.stringify(list)); return true; }
  catch (e) { showToast('保存できませんでした（ブラウザの容量上限の可能性があります）。', true); return false; }
}
function renderUserScenes() { renderSceneSelect(); }
$('btn-save-scene').addEventListener('click', () => {
  if (!parts.length) { showToast('モデルを読み込んでから保存してください。'); return; }
  const nameInput = $('user-scene-name');
  const name = nameInput.value.trim()
    || `場面 ${new Date().toLocaleString('ja-JP', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })}`;
  const list = loadUserScenes().filter((x) => x.name !== name); // 同名は上書き
  const entry = { id: 'us-' + Date.now().toString(36), name, savedAt: new Date().toISOString(), modelLabel: modelInfo ? modelInfo.project : '', state: exportState() };
  list.unshift(entry);
  if (!saveUserScenes(list)) return;
  nameInput.value = '';
  renderSceneSelect('u:' + entry.id);
  showToast(`マイ場面「${name}」を保存しました。`);
});

// ---------- 場面（プリセット） ----------
// 場面 = スタジオ＋相対カメラ＋表示集合＋材質の束。「既定状態へリセット → 場面を適用」
// の順で適用するので、同じ場面は同じ絵になる。設計: ~/workspace/step-viewer/PHOTO-SCENES.md
let lastSceneId = null;
let sceneBook = null; // validateSceneBook の戻り {project, model, order, scenes}

const BUILTIN_SCENES = [
  { id: 'promo-hero', label: '販促・ヒーロー', purpose: 'promo', studio: 'museum', camera: { dir: [0.82, 0.45, 1.0], dist: 1, fov: 35, up: null, focus: null, focusPoint: null }, env: null, exp: null, explode: 0, plinth: null, lights: null, show: 'all', materials: {}, capture: '2400x1800' },
  { id: 'promo-wall', label: '販促・壁掛けダーク', purpose: 'promo', studio: 'wall', camera: { dir: [0, 0, 1], dist: 1.35, fov: 40, up: null, focus: null, focusPoint: null }, env: null, exp: null, explode: 0, plinth: null, lights: null, show: 'all', materials: {}, capture: '2400x1800' },
  { id: 'promo-top', label: '販促・白背景 真上', purpose: 'promo', studio: 'studio', camera: { dir: [0, 1, 0.0001], dist: 0.95, fov: 30, up: [0, 0, -1], focus: null, focusPoint: null }, env: null, exp: null, explode: 0, plinth: null, lights: null, show: 'all', materials: {}, capture: '2400x1800' },
  { id: 'promo-angle', label: '販促・白背景 斜め', purpose: 'promo', studio: 'studio', camera: { dir: [0.55, 0.9, 0.8], dist: 1, fov: 35, up: null, focus: null, focusPoint: null }, env: null, exp: null, explode: 0, plinth: null, lights: null, show: 'all', materials: {}, capture: '2400x1800' },
  { id: 'promo-explode', label: '販促・分解図', purpose: 'promo', studio: 'museum', camera: { dir: [0.55, 0.9, 0.8], dist: 1, fov: 35, up: null, focus: null, focusPoint: null }, env: null, exp: null, explode: 70, plinth: null, lights: null, show: 'all', materials: {}, capture: '2400x1800' },
  { id: 'promo-desk', label: '販促・デスク', purpose: 'promo', studio: 'desk', camera: { dir: [0.78, 0.38, 1.0], dist: 1.05, fov: 35, up: null, focus: null, focusPoint: null }, env: null, exp: null, explode: 0, plinth: null, lights: null, show: 'all', materials: {}, capture: '2400x1800' },
];

function captureAspect() {
  const [w, h] = $('capRes').value.split('x').map(Number);
  return w / h;
}
// 場面からの部品参照はソリッド名が正本。内部キーと #番号も受理する
function resolvePart(ref) {
  if (typeof ref !== 'string') return null;
  let p = parts.find((x) => x.name === ref) || parts.find((x) => x.key === ref);
  if (!p && /^#\d+$/.test(ref)) p = parts[Number(ref.slice(1))] || null;
  return p;
}
function resetShotState() {
  // 部品の素材と表示は場面では初期化しない（本人の調整を保持する）。
  // 場面側で明示された materials / show だけが後段で適用される。
  state.explode = 0;
  $('explode').value = 0; $('explodeVal').textContent = '0';
  state.plinthMargin = 0.45;
  state.plinthH = defaultPlinthH();
  syncPlinthUI();
  state.fov = 40; camera.fov = 40; camera.updateProjectionMatrix();
  $('fov').value = 40; $('fovVal').textContent = '40';
}
// 戻り値: { set:Set|null, missing:number } / false = 適用中止（理由は toast 済み）
function sceneShowSet(def, book) {
  const show = def.show;
  if (show == null || show === 'all') return { set: null, missing: 0 };
  if (Array.isArray(show)) {
    const set = new Set();
    let missing = 0;
    show.forEach((ref) => { const p = resolvePart(ref); if (p) set.add(p); else missing++; });
    return { set, missing };
  }
  if (typeof show === 'object' && typeof show.upto === 'string') {
    const orderNames = book && Array.isArray(book.order) && book.order.length ? book.order : null;
    if (!orderNames) { showToast('工程順（order）が定義されていないため、累積表示は使えません。場面は適用しませんでした。', true); return false; }
    const target = resolvePart(show.upto);
    if (!target) { showToast('累積表示の終端の部品が見つかりません: ' + show.upto + '。場面は適用しませんでした。'); return false; }
    const set = new Set();
    let reached = false;
    for (const nm of orderNames) {
      const p = resolvePart(nm);
      if (p) set.add(p);
      if (p === target) { reached = true; break; }
    }
    if (!reached) { showToast('工程順に終端の部品が含まれていません。場面は適用しませんでした。', true); return false; }
    return { set, missing: 0 };
  }
  return { set: null, missing: 0 };
}
// 場面の部品参照が一意に解決できるか（同名部品の曖昧さ・未解決を検出）
function refProblem(ref) {
  if (parts.some((p) => p.key === ref)) return null;
  const byName = parts.filter((p) => p.name === ref);
  if (byName.length > 1) return `部品名が重複しています: ${ref}`;
  if (!byName.length && !resolvePart(ref)) return `部品が見つかりません: ${ref}`;
  return null;
}
function applySceneCamera(def) {
  const cam = def.camera || {};
  if (cam.fov != null) {
    state.fov = cam.fov; camera.fov = cam.fov; camera.updateProjectionMatrix();
    $('fov').value = cam.fov; $('fovVal').textContent = String(cam.fov);
  }
  const up = cam.up ? new THREE.Vector3().fromArray(cam.up).normalize() : new THREE.Vector3(0, 1, 0);
  camera.up.copy(up);
  makeControls(); // up の有無に関係なく操作の慣性をリセットする（target は直後に設定し直す）
  modelRoot.updateWorldMatrix(true, true);
  let tgt = null, radius = null;
  if (cam.focus) {
    const part = resolvePart(cam.focus);
    if (part) {
      const box = new THREE.Box3();
      part.objects.forEach((o) => box.expandByObject(o));
      if (!box.isEmpty()) {
        radius = box.getBoundingSphere(new THREE.Sphere()).radius;
        tgt = Array.isArray(cam.focusPoint)
          ? part.objects[0].localToWorld(new THREE.Vector3().fromArray(cam.focusPoint))
          : box.getCenter(new THREE.Vector3());
      }
    }
  }
  if (!tgt) {
    const vb = visibleBox();
    if (vb) { tgt = vb.getCenter(new THREE.Vector3()); radius = vb.getBoundingSphere(new THREE.Sphere()).radius; }
    else { tgt = lightTarget(); radius = modelRadius; }
  }
  const dir = new THREE.Vector3().fromArray(cam.dir || [1, 0.75, 1]).normalize();
  const dist = fitForRadius(radius, captureAspect()) * (cam.dist ?? 1);
  // クローズアップではモデル全体基準の最小距離に押し戻されないようにする
  controls.minDistance = Math.min(modelRadius * 0.25, dist * 0.6);
  camera.position.copy(tgt).addScaledVector(dir, dist);
  controls.target.copy(tgt);
  controls.update();
}
function applyPhotoScene(def, book) {
  if (!parts.length) { showToast('モデルが読み込まれていません。'); return; }
  // 適用前の照合: 部品参照を含む場面は、対象モデル・上軸が合わない場合は適用しない
  const refs = [...Object.keys(def.materials || {})];
  if (Array.isArray(def.show)) refs.push(...def.show);
  if (def.show && typeof def.show === 'object' && def.show.upto) refs.push(def.show.upto);
  if (def.camera && def.camera.focus) refs.push(def.camera.focus);
  let warnNote = '';
  if (book && book.model && modelInfo && modelInfo.type === 'step') {
    const want = book.model.files.map((f) => (typeof f === 'string' ? f : f.name));
    const have = modelInfo.files.map((f) => f.name);
    if (want.join() !== have.join()) {
      if (refs.length) { showToast('場面のモデル指定と読み込み中のモデルが異なるため、適用しませんでした。', true); return; }
      warnNote = '場面のモデル指定と読み込み中のモデルが異なります。';
    }
    if (typeof book.model.up === 'string' && book.model.up !== state.up) {
      showToast('場面の上軸指定と現在の読み込みが異なるため、適用しませんでした。STEP の上方向を合わせて読み直してください。', true);
      return;
    }
    const shaDiff = book.model.files.some((f, i) => f && typeof f === 'object' && f.sha && modelInfo.files[i] && modelInfo.files[i].sha !== f.sha);
    if (shaDiff) warnNote = 'モデルの版が場面作成時と異なります。部品の対応付けを確認してください。';
  }
  for (const ref of refs) {
    const prob = refProblem(ref);
    if (prob) { showToast(prob + '。場面は適用しませんでした。', true); return; }
  }
  const shown = sceneShowSet(def, book);
  if (shown === false) return; // 理由は toast 済み。状態には触らない
  resetShotState();
  setScene(def.studio, false);
  lastSceneId = def.id;
  if (def.env != null) { state.env = def.env; $('env').value = def.env; $('envVal').textContent = fmtVal(def.env, Number($('env').step)); }
  if (def.exp != null) { state.exp = def.exp; $('exp').value = def.exp; $('expVal').textContent = fmtVal(def.exp, Number($('exp').step)); }
  if (def.lights) { state.lights = structuredClone(def.lights); buildLightPanels(); }
  if (def.plinth) { state.plinthH = def.plinth.height; state.plinthMargin = def.plinth.margin; syncPlinthUI(); }
  let unmatched = 0;
  for (const [ref, m] of Object.entries(def.materials || {})) {
    const part = resolvePart(ref);
    if (!part) { unmatched++; continue; }
    if (typeof m === 'string') part.preset = m;
    else if (m && typeof m === 'object') {
      part.preset = m.preset || 'custom';
      if (typeof m.color === 'string') part.color = m.color;
      if (Number.isFinite(m.metal)) part.metal = clamp(Number(m.metal), 0, 1);
      if (Number.isFinite(m.rough)) part.rough = clamp(Number(m.rough), 0, 1);
    }
    applyPartMaterial(part);
  }
  if (shown.set) parts.forEach((p) => setPartVisible(p, shown.set.has(p)));
  if (def.explode) { state.explode = def.explode; $('explode').value = def.explode; $('explodeVal').textContent = String(def.explode); }
  if (def.capture && [...$('capRes').options].some((o) => o.value === def.capture)) $('capRes').value = def.capture;
  buildPartPanel();
  applyScene();
  applyExplode();
  applySceneCamera(def);
  if (unmatched) showToast(`${unmatched} 件の部品指定を対応付けできませんでした。`, true);
  if (shown.missing) showToast(`表示指定の ${shown.missing} 件の部品が見つかりませんでした。`, true);
  if (def.camera && def.camera.focus && !resolvePart(def.camera.focus)) showToast('注視点の部品が見つからず、全体表示になりました。', true);
  if (warnNote) showToast(warnNote, true);
  setStatus(`場面「${def.label || def.id}」を適用しました。`, 'ok');
}
function validateSceneBook(j) {
  const num = (v, name, min, max) => {
    if (typeof v !== 'number' || !Number.isFinite(v) || v < min || v > max) throw new Error(`${name} が範囲外`);
    return v;
  };
  const vec3 = (a, name) => {
    if (!Array.isArray(a) || a.length !== 3 || !a.every((x) => typeof x === 'number' && Number.isFinite(x))) throw new Error(`${name} が不正`);
    return a;
  };
  const vec3nz = (a, name) => {
    const v = vec3(a, name);
    if (v[0] === 0 && v[1] === 0 && v[2] === 0) throw new Error(`${name} がゼロベクトル`);
    return v;
  };
  if (!j || j.app !== 'step-viewer-photo-scenes') throw new Error('step-viewer-photo-scenes ではない');
  if (j.version !== 1) throw new Error('未対応の version です');
  if (!Array.isArray(j.scenes)) throw new Error('scenes が不正');
  const capOpts = [...$('capRes').options].map((o) => o.value);
  const scenes = j.scenes.map((s) => {
    if (!s || typeof s.id !== 'string' || !s.id) throw new Error('場面の id が不正');
    if (!Object.hasOwn(SCENES, s.studio)) throw new Error(`場面 ${s.id} の studio が不正`);
    const cam = s.camera || {};
    const out = {
      id: s.id, label: typeof s.label === 'string' ? s.label : s.id,
      purpose: s.purpose === 'guide' ? 'guide' : 'promo',
      studio: s.studio,
      camera: {
        dir: cam.dir != null ? vec3nz(cam.dir, 'dir') : [1, 0.75, 1],
        dist: cam.dist != null ? num(cam.dist, 'dist', 0.2, 3) : null,
        fov: cam.fov != null ? num(cam.fov, 'fov', 15, 70) : null,
        up: cam.up != null ? vec3nz(cam.up, 'up') : null,
        focus: typeof cam.focus === 'string' ? cam.focus : null,
        focusPoint: cam.focusPoint != null ? vec3(cam.focusPoint, 'focusPoint') : null,
      },
      env: s.env != null ? num(s.env, 'env', 0, 2) : null,
      exp: s.exp != null ? num(s.exp, 'exp', -2, 2) : null,
      explode: s.explode != null ? num(s.explode, 'explode', 0, 100) : 0,
      plinth: s.plinth ? { height: num(s.plinth.height, 'plinth.height', 0, 0.1), margin: num(s.plinth.margin, 'plinth.margin', 0, 1) } : null,
      lights: null, show: 'all', materials: {}, capture: null,
    };
    if (out.camera.up) {
      const d = out.camera.dir, u = out.camera.up;
      const dot = Math.abs((d[0] * u[0] + d[1] * u[1] + d[2] * u[2]) / (Math.hypot(...d) * Math.hypot(...u)));
      if (dot > 0.999) throw new Error(`場面 ${s.id} の dir と up が平行`);
    }
    if (out.camera.dist == null) {
      // 省略時の倍率はカメラプリセットの流儀に合わせる（top 0.95 / front 1.05 / wall の front 1.35）
      const d = out.camera.dir;
      const isFront = Math.abs(d[0]) < 0.01 && Math.abs(d[1]) < 0.01 && Math.abs(d[2]) > 0.99;
      out.camera.dist = s.studio === 'wall' && isFront ? 1.35 : (Math.abs(d[1]) > 0.99 ? 0.95 : (isFront ? 1.05 : 1));
    }
    if (s.lights != null) {
      if (!Array.isArray(s.lights) || s.lights.length !== 3) throw new Error(`場面 ${s.id} の lights は3灯必須`);
      // 内部形式（on/az/el/dist/angle）と設定 JSON v3 形式（enabled/azimuthDeg/…）の両方を受ける
      out.lights = s.lights.map((L) => ({
        on: !!(L.on ?? L.enabled), az: num(L.az ?? L.azimuthDeg, 'az', -180, 180), el: num(L.el ?? L.elevationDeg, 'el', 0, 90),
        dist: num(L.dist ?? L.distance, 'dist', 0.05, 50), intensity: num(L.intensity, 'intensity', 0, 10),
        angle: num(L.angle ?? L.angleHalfDeg, 'angle', 1, 90), penumbra: num(L.penumbra, 'penumbra', 0, 1),
        color: /^#[0-9a-fA-F]{6}$/.test(L.color ?? '') ? L.color : '#ffffff',
      }));
    }
    if (s.show != null && s.show !== 'all') {
      if (Array.isArray(s.show) && s.show.every((x) => typeof x === 'string')) out.show = s.show.slice();
      else if (typeof s.show === 'object' && typeof s.show.upto === 'string') out.show = { upto: s.show.upto };
      else throw new Error(`場面 ${s.id} の show が不正`);
    }
    if (s.materials != null) {
      if (typeof s.materials !== 'object' || Array.isArray(s.materials)) throw new Error(`場面 ${s.id} の materials が不正`);
      for (const [k, v] of Object.entries(s.materials)) {
        if (typeof v === 'string' && Object.hasOwn(PRESETS, v)) out.materials[k] = v;
        else if (v && typeof v === 'object' && Object.hasOwn(PRESETS, v.preset || 'custom')) out.materials[k] = v;
        else throw new Error(`場面 ${s.id} の materials.${k} が不正`);
      }
    }
    if (s.capture != null) {
      if (!capOpts.includes(s.capture)) throw new Error(`場面 ${s.id} の capture が不正`);
      out.capture = s.capture;
    }
    return out;
  });
  return {
    project: typeof j.project === 'string' ? j.project : null,
    model: j.model && Array.isArray(j.model.files) ? j.model : null,
    order: Array.isArray(j.order) ? j.order.filter((x) => typeof x === 'string') : [],
    scenes,
  };
}
// 場面はドロップダウンに集約（2026-12-30）。組み込み／プロジェクト／マイ場面を
// optgroup で並べ、選ぶと即適用する。削除はマイ場面が選ばれている時だけ有効。
function renderSceneSelect(keepValue) {
  const sel = $('sel-scene');
  if (!sel) return;
  const cur = keepValue !== undefined ? keepValue : sel.value;
  sel.innerHTML = '';
  const ph = document.createElement('option');
  ph.value = ''; ph.textContent = '（選ぶと適用されます）';
  sel.appendChild(ph);
  const addGroup = (label, items) => {
    if (!items.length) return;
    const g = document.createElement('optgroup');
    g.label = label;
    items.forEach(([value, text]) => {
      const o = document.createElement('option');
      o.value = value; o.textContent = text;
      g.appendChild(o);
    });
    sel.appendChild(g);
  };
  addGroup('組み込み場面', BUILTIN_SCENES.map((d) => ['b:' + d.id, d.label]));
  addGroup('プロジェクト場面', sceneBook ? sceneBook.scenes.map((d) => ['p:' + d.id, d.label]) : []);
  addGroup('マイ場面', loadUserScenes().map((it) => ['u:' + it.id, it.name]));
  sel.value = [...sel.options].some((o) => o.value === cur) ? cur : '';
  $('btn-del-scene').disabled = !sel.value.startsWith('u:');
  const note = $('scene-note');
  const warns = [];
  if (sceneBook && sceneBook.scenes.length && sceneBook.model && modelInfo && modelInfo.type === 'step') {
    const want = sceneBook.model.files.map((f) => (typeof f === 'string' ? f : f.name));
    const have = modelInfo.files.map((f) => f.name);
    if (want.join() !== have.join()) warns.push('場面のモデル指定と読み込み中のモデルが異なります');
    if (typeof sceneBook.model.up === 'string' && sceneBook.model.up !== state.up) warns.push('上軸の指定が現在の読み込みと異なります');
    if (sceneBook.model.files.some((f, i) => f && typeof f === 'object' && f.sha && modelInfo.files[i] && modelInfo.files[i].sha !== f.sha)) warns.push('モデルの版が場面作成時と異なります');
  }
  note.hidden = !warns.length;
  note.textContent = warns.length ? `プロジェクト場面（${sceneBook.project || ''}）: ※` + warns.join(' / ※') : '';
}
function renderSceneButtons() { renderSceneSelect(); }
function renderProjectScenes() { renderSceneSelect(); }
$('sel-scene').addEventListener('change', async () => {
  const v = $('sel-scene').value;
  $('btn-del-scene').disabled = !v.startsWith('u:');
  if (!v) return;
  const kind = v.slice(0, 1), id = v.slice(2);
  if (kind === 'b' || kind === 'p') {
    const def = kind === 'b' ? BUILTIN_SCENES.find((d) => d.id === id)
      : (sceneBook ? sceneBook.scenes.find((d) => d.id === id) : null);
    if (!def) { renderSceneSelect(''); return; }
    applyPhotoScene(def, kind === 'p' ? sceneBook : null);
    if (lastSceneId !== def.id) renderSceneSelect(''); // 適用されなかったら選択を戻す
  } else if (kind === 'u') {
    const it = loadUserScenes().find((x) => x.id === id);
    if (!it) { renderSceneSelect(''); return; }
    try {
      const st = validateState(JSON.parse(JSON.stringify(it.state)));
      await applyImportedState(st, `マイ場面「${it.name}」を適用しました。`);
    } catch (err) { alert(`適用に失敗: ${err.message}`); renderSceneSelect(''); }
  }
});
$('btn-del-scene').addEventListener('click', () => {
  const v = $('sel-scene').value;
  if (!v.startsWith('u:')) return;
  const it = loadUserScenes().find((x) => x.id === v.slice(2));
  if (!it) { renderSceneSelect(''); return; }
  if (!confirm(`マイ場面「${it.name}」を削除しますか？`)) return;
  saveUserScenes(loadUserScenes().filter((x) => x.id !== it.id));
  renderSceneSelect('');
  showToast(`マイ場面「${it.name}」を削除しました。`);
});
async function loadProjectScenes(project) {
  const gen = loadGen;
  sceneBook = null;
  renderProjectScenes();
  if (!project) return;
  try {
    const res = await fetch('/' + encodeURIComponent(project) + '/scenes.json', { cache: 'no-store' });
    if (!res.ok) return;
    const book = validateSceneBook(await res.json());
    // 取得中にモデルが切り替わっていたら古い結果は捨てる
    if (gen !== loadGen || !modelInfo || modelInfo.type !== 'step' || modelInfo.project !== project) return;
    sceneBook = book;
    renderProjectScenes();
  } catch (e) { /* scenes.json が無い・不正なプロジェクトでは場面なしとして扱う */ }
}
renderSceneButtons();

// ---------- resize / boot ----------
function onResize() {
  const vp = $('stage');
  const w = vp.clientWidth, h = vp.clientHeight;
  if (!w || !h) return;
  renderer.setSize(w, h, false);
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
}
new ResizeObserver(onResize).observe($('stage'));

// ---------- 右ペインの幅（ドラッグで可変・保存する） ----------
const PANE_KEY = 'photoPaneW';
const paneSide = $('panel');
const paneResizer = $('pane-resizer');
const paneMq = window.matchMedia('(max-width: 760px)');
const paneMobile = () => paneMq.matches;
const paneMaxW = () => Math.max(230, Math.floor(document.documentElement.clientWidth * 0.7));
function syncPaneAria() {
  paneResizer.setAttribute('aria-valuemin', '230');
  paneResizer.setAttribute('aria-valuemax', String(paneMaxW()));
  paneResizer.setAttribute('aria-valuenow', String(Math.round(paneSide.getBoundingClientRect().width)));
}
function setPaneW(w) {
  if (paneMobile()) return;
  paneSide.style.width = clamp(Math.round(w), 230, paneMaxW()) + 'px';
  syncPaneAria();
}
function savePaneW() {
  try { localStorage.setItem(PANE_KEY, String(Math.round(paneSide.getBoundingClientRect().width))); } catch (e) {}
}
try { const saved = Number(localStorage.getItem(PANE_KEY)); if (saved) setPaneW(saved); } catch (e) {}
syncPaneAria();
let panePointerId = null;
paneResizer.addEventListener('pointerdown', (e) => {
  if (panePointerId !== null) return;
  panePointerId = e.pointerId;
  paneResizer.classList.add('dragging');
  paneResizer.setPointerCapture(e.pointerId);
  e.preventDefault();
});
paneResizer.addEventListener('pointermove', (e) => {
  if (panePointerId !== e.pointerId) return;
  setPaneW(document.documentElement.clientWidth - e.clientX - 4);
});
const paneDragEnd = (e) => {
  if (panePointerId === null || (e && e.pointerId !== undefined && e.pointerId !== panePointerId)) return;
  panePointerId = null;
  paneResizer.classList.remove('dragging');
  savePaneW();
};
paneResizer.addEventListener('pointerup', paneDragEnd);
paneResizer.addEventListener('pointercancel', paneDragEnd);
paneResizer.addEventListener('lostpointercapture', () => paneDragEnd(null));
paneResizer.addEventListener('dblclick', () => {
  paneSide.style.width = '';
  try { localStorage.removeItem(PANE_KEY); } catch (e) {}
  syncPaneAria();
  onResize();
});
paneResizer.addEventListener('keydown', (e) => {
  const cur = paneSide.getBoundingClientRect().width;
  if (e.key === 'ArrowLeft') setPaneW(cur + 16);
  else if (e.key === 'ArrowRight') setPaneW(cur - 16);
  else return;
  e.preventDefault();
  savePaneW();
});
window.addEventListener('resize', () => {
  // ウィンドウを縮めた時にペインがキャンバスを押し潰さないよう再クランプする
  if (!paneMobile() && paneSide.style.width) setPaneW(paneSide.getBoundingClientRect().width);
  syncPaneAria();
});
paneMq.addEventListener('change', () => {
  if (paneMobile()) { paneSide.style.width = ''; onResize(); }
  else {
    try { const s = Number(localStorage.getItem(PANE_KEY)); if (s) setPaneW(s); } catch (e) {}
    onResize();
  }
  syncPaneAria();
});

// ---------- 右ペインのタブ（検査モードと同じ構成） ----------
function setPaneTab(name) {
  ['model', 'parts', 'shoot'].forEach((n) => {
    const panel = $('panel-' + n);
    if (panel) panel.hidden = n !== name;
    const tab = $('ptab-' + n);
    if (tab) tab.setAttribute('aria-pressed', n === name ? 'true' : 'false');
  });
}
['model', 'parts', 'shoot'].forEach((n) => {
  const tab = $('ptab-' + n);
  if (tab) tab.addEventListener('click', () => setPaneTab(n));
});

(async () => {
  renderer.setAnimationLoop(() => {
    if (controls) controls.update();
    renderer.render(scene, camera);
  });
  onResize();
  // 棚の取得
  try {
    const res = await fetch('/manifest.json', { cache: 'no-store' });
    if (!res.ok) throw new Error('manifest ' + res.status);
    manifest = await res.json();
    renderProjectSelect();
  } catch (e) {
    setStatus('棚の情報を取得できませんでした。', '');
  }
  // 初期モデル: 検査モードから渡された ?p=&f= の STEP のみ（内蔵モデルは廃止）
  const q = new URLSearchParams(location.search);
  const p = q.get('p');
  const files = q.getAll('f');
  let loaded = false;
  if (p && files.length && manifest && manifest.projects && manifest.projects[p]) {
    const valid = files.filter((f) => (manifest.projects[p].files || []).some((x) => x.name === f));
    if (valid.length) {
      $('sel-project').value = p;
      renderFileList();
      loaded = await loadStepModel(p, valid);
    }
  }
  if (!loaded) setStatus('モデルが読み込まれていません。検査モードでモデルを開いてから撮影モードに切り替えるか、棚から読み込んでください。', '');
  await envSettled;
  pmrem.dispose();
  if (loaded) {
    setScene(state.scene, false);
    CAMS.hero();
    setPaneTab('parts');
  }
  document.querySelector('#panel').removeAttribute('inert');
})();
