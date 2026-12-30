// Harness for the viewer's measurement math (extracted from app/index.html).
const fs = require('fs');
const path = require('path');
const src = fs.readFileSync('/home/hatch/workspace/step-viewer/app/index.html', 'utf8');
function grab(a, b) {
  const i = src.indexOf(a);
  const j = src.indexOf(b, i);
  if (i < 0 || j < 0) throw new Error('grab failed: ' + a + ' .. ' + b);
  return src.slice(i, j);
}
// Pure-math + element extraction region: msSub .. (just before msSectionPlaneWorld)
const code = grab('function msSub', 'function msSectionPlaneWorld');
const fmt = (n, d) => n.toFixed(d);
eval(code);

let fails = 0;
function eq(name, got, want, eps) {
  const ok = Math.abs(got - want) <= (eps || 1e-9);
  console.log((ok ? 'PASS' : 'FAIL') + ' ' + name + ' got=' + got + ' want=' + want);
  if (!ok) fails++;
}
function eqPt(name, got, want, eps) {
  const ok = got && want.every((w, i) => Math.abs(got[i] - w) <= (eps || 1e-9));
  console.log((ok ? 'PASS' : 'FAIL') + ' ' + name + ' got=' + JSON.stringify(got) + ' want=' + JSON.stringify(want));
  if (!ok) fails++;
}

// --- segment-segment: skew lines, closest at interiors
let r = msSegSeg([0, 0, 0], [10, 0, 0], [5, -5, 3], [5, 5, 3]);
eq('segseg skew dist', Math.sqrt(r.d2), 3);
eqPt('segseg skew pa', r.pa, [5, 0, 0]);
eqPt('segseg skew pb', r.pb, [5, 0, 3]);
// parallel segments offset
r = msSegSeg([0, 0, 0], [4, 0, 0], [1, 2, 0], [5, 2, 0]);
eq('segseg parallel dist', Math.sqrt(r.d2), 2);
// endpoint-to-endpoint
r = msSegSeg([0, 0, 0], [1, 0, 0], [3, 4, 0], [3, 9, 0]);
eq('segseg endpoint dist', Math.sqrt(r.d2), Math.sqrt(20));

// --- point-triangle
let tri = [[0, 0, 0], [10, 0, 0], [0, 10, 0]];
r = msPtTri([2, 2, 5], tri[0], tri[1], tri[2]);
eq('pttri interior dist', Math.sqrt(r.d2), 5);
eqPt('pttri interior pt', r.pt, [2, 2, 0]);
r = msPtTri([-3, -4, 0], tri[0], tri[1], tri[2]);
eq('pttri vertex region dist', Math.sqrt(r.d2), 5);
eqPt('pttri vertex region pt', r.pt, [0, 0, 0]);
r = msPtTri([5, -2, 0], tri[0], tri[1], tri[2]);
eq('pttri edge region dist', Math.sqrt(r.d2), 2);
eqPt('pttri edge region pt', r.pt, [5, 0, 0]);

// --- triangle-triangle: parallel squares 2.5 apart
const sqA = [[0, 0, 0], [10, 0, 0], [10, 10, 0], [0, 0, 0], [10, 10, 0], [0, 10, 0]];
const sqB = sqA.map((v, i) => [v[0], v[1], v[2] + 2.5]);
function trisOf(flat) { const o = []; for (let i = 0; i < flat.length; i += 3) o.push([flat[i], flat[i + 1], flat[i + 2]]); return o; }
r = msTriTri([[0, 0, 0], [10, 0, 0], [10, 10, 0]], [[0, 0, 2.5], [10, 0, 2.5], [10, 10, 2.5]]);
eq('tritri parallel dist', Math.sqrt(r.d2), 2.5);
// crossing triangles -> 0
r = msTriTri([[0, 0, 0], [10, 0, 0], [0, 10, 0]], [[2, 2, -3], [2, 2, 3], [8, 2, 0]]);
eq('tritri crossing dist', Math.sqrt(r.d2), 0);

// --- BVH face-face vs brute force, synthetic soups
const soupA = new Float32Array(sqA.flat());
const soupB = new Float32Array(sqB.flat());
r = msClosestFaceFace(msBuildBVH(soupA), msBuildBVH(soupB));
eq('bvh squares dist', Math.sqrt(r.d2), 2.5);

// --- real geometry: OCCT faces of the switch plate + bar
const occtimportjs = require('/home/hatch/workspace/step-viewer/app/assets/occt-import-js.js');
function bruteFaceFace(trisA, trisB) {
  let best = { d2: Infinity, pa: null, pb: null };
  const nA = trisA.length / 9, nB = trisB.length / 9;
  for (let i = 0; i < nA; i++) {
    const A = [[trisA[i * 9], trisA[i * 9 + 1], trisA[i * 9 + 2]], [trisA[i * 9 + 3], trisA[i * 9 + 4], trisA[i * 9 + 5]], [trisA[i * 9 + 6], trisA[i * 9 + 7], trisA[i * 9 + 8]]];
    for (let j = 0; j < nB; j++) {
      const B = [[trisB[j * 9], trisB[j * 9 + 1], trisB[j * 9 + 2]], [trisB[j * 9 + 3], trisB[j * 9 + 4], trisB[j * 9 + 5]], [trisB[j * 9 + 6], trisB[j * 9 + 7], trisB[j * 9 + 8]]];
      const rr = msTriTri(A, B);
      if (rr.d2 < best.d2) best = rr;
    }
  }
  return best;
}
function fakeMesh(m) {
  return {
    geometry: {
      getAttribute: () => ({ array: m.attributes.position.array }),
      getIndex: () => (m.index ? { array: m.index.array } : null)
    },
    userData: { brepFaces: m.brep_faces || null }
  };
}
(async () => {
  const occt = await occtimportjs({ locateFile: (f) => path.join('/home/hatch/workspace/step-viewer/app/assets', f) });
  for (const file of ['incoming/neige/Neige_Bar.step', 'incoming/neige/Neige_SwitchPlate.step']) {
    const buf = fs.readFileSync('/home/hatch/workspace/step-viewer/' + file);
    const result = occt.ReadStepFile(new Uint8Array(buf), { linearUnit: 'millimeter' });
    const m = result.meshes[0];
    const total = m.index.array.length / 3;
    const covered = (m.brep_faces || []).reduce((a, f) => a + (f.last - f.first + 1), 0);
    eq(file + ' brep coverage', covered, total, 0);
    const mesh = fakeMesh(m);
    // face 0 vs a far face: BVH result must equal brute force
    const tris0 = msFaceTris(mesh, 0);
    eq(file + ' face0 tris', tris0.length / 9, m.brep_faces[0].last - m.brep_faces[0].first + 1, 0);
    let farIdx = 1, farD = -1;
    const c0 = [tris0[0], tris0[1], tris0[2]];
    (m.brep_faces || []).forEach((f, fi) => {
      const t = msFaceTris(mesh, fi);
      const d = Math.abs(t[0] - c0[0]) + Math.abs(t[1] - c0[1]) + Math.abs(t[2] - c0[2]);
      if (d > farD) { farD = d; farIdx = fi; }
    });
    const trisF = msFaceTris(mesh, farIdx);
    const fast = msClosestFaceFace(msBuildBVH(tris0), msBuildBVH(trisF));
    const slow = bruteFaceFace(tris0, trisF);
    eq(file + ' bvh==brute dist (face0 vs face' + farIdx + ')', Math.sqrt(fast.d2), Math.sqrt(slow.d2), 1e-7);
    console.log('     dist=' + Math.sqrt(fast.d2).toFixed(4) + ' faceTris=' + (tris0.length / 9) + '/' + (trisF.length / 9));
    // segs-to-BVH vs brute seg-tri
    const seg = new Float32Array([c0[0], c0[1], c0[2] + 50, c0[0], c0[1], c0[2] + 80]);
    const fs2 = msClosestSegsToBVH(seg, msBuildBVH(trisF));
    let bd2 = Infinity;
    for (let j = 0; j < trisF.length / 9; j++) {
      const B = [[trisF[j * 9], trisF[j * 9 + 1], trisF[j * 9 + 2]], [trisF[j * 9 + 3], trisF[j * 9 + 4], trisF[j * 9 + 5]], [trisF[j * 9 + 6], trisF[j * 9 + 7], trisF[j * 9 + 8]]];
      const rr = msSegTri([seg[0], seg[1], seg[2]], [seg[3], seg[4], seg[5]], B);
      if (rr.d2 < bd2) bd2 = rr.d2;
    }
    eq(file + ' seg-bvh==brute', Math.sqrt(fs2.d2), Math.sqrt(bd2), 1e-7);
  }

  // --- edge chaining: synthetic parts
  function fakePart(segArr) {
    return {
      edges: [{ geometry: { getAttribute: () => ({ array: new Float32Array(segArr) }) } }],
      _msChains: null
    };
  }
  // square outline, side 10 -> 4 chains of length 10 (90-degree corners split)
  let sq = [];
  const corners = [[0, 0, 0], [10, 0, 0], [10, 10, 0], [0, 10, 0]];
  for (let i = 0; i < 4; i++) sq.push(...corners[i], ...corners[(i + 1) % 4]);
  let chains = msPartChains(fakePart(sq));
  eq('chains square count', chains.length, 4, 0);
  eq('chains square len', chains[0].length, 10, 1e-9);
  // circle: 24 segments, radius 10 -> 1 chain, perimeter of 24-gon
  let circ = [];
  for (let i = 0; i < 24; i++) {
    const a1 = i / 24 * Math.PI * 2, a2 = (i + 1) / 24 * Math.PI * 2;
    circ.push(10 * Math.cos(a1), 10 * Math.sin(a1), 0, 10 * Math.cos(a2), 10 * Math.sin(a2), 0);
  }
  chains = msPartChains(fakePart(circ));
  eq('chains circle count', chains.length, 1, 0);
  eq('chains circle len', chains[0].length, 24 * 2 * 10 * Math.sin(Math.PI / 24), 1e-6);
  // collinear split straight line -> 1 chain
  chains = msPartChains(fakePart([0, 0, 0, 3, 0, 0, 3, 0, 0, 7, 0, 0, 7, 0, 0, 9, 0, 0]));
  eq('chains straight count', chains.length, 1, 0);
  eq('chains straight len', chains[0].length, 9, 1e-9);
  // rounded rectangle: straights + quarter arcs (r=2, 6 segs each) -> straights and arcs split at tangent points? tangent turn ~0 -> whole outline is ONE chain
  let rr2 = [];
  function arc(cx, cy, r, a0, a1, n) {
    for (let i = 0; i < n; i++) {
      const t1 = a0 + (a1 - a0) * i / n, t2 = a0 + (a1 - a0) * (i + 1) / n;
      rr2.push(cx + r * Math.cos(t1), cy + r * Math.sin(t1), 0, cx + r * Math.cos(t2), cy + r * Math.sin(t2), 0);
    }
  }
  // outline of rounded rect from (2,0) CCW: bottom straight to (18,0), arc c(18,2), right straight, arc c(18,18)... simple loop check only for closure
  rr2.push(2, 0, 0, 18, 0, 0);
  arc(18, 2, 2, -Math.PI / 2, 0, 6);
  rr2.push(20, 2, 0, 20, 18, 0);
  arc(18, 18, 2, 0, Math.PI / 2, 6);
  rr2.push(18, 20, 0, 2, 20, 0);
  arc(2, 18, 2, Math.PI / 2, Math.PI, 6);
  rr2.push(0, 18, 0, 0, 2, 0);
  arc(2, 2, 2, Math.PI, Math.PI * 1.5, 6);
  chains = msPartChains(fakePart(rr2));
  eq('chains rounded-rect count', chains.length, 1, 0);
  console.log('     rounded-rect chain len=' + chains[0].length.toFixed(3) + ' (expect ~' + (16 * 2 + 16 * 2 + 2 * Math.PI * 2).toFixed(3) + ' minus arc chord shortening)');

  console.log(fails ? ('\n' + fails + ' FAILURES') : '\nALL PASS');
  process.exit(fails ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(2); });
