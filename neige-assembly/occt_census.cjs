const fs = require('fs');
const path = require('path');
const occtimportjs = require('/home/hatch/workspace/step-viewer/app/assets/occt-import-js.js');
(async () => {
  const occt = await occtimportjs({
    locateFile: (f) => path.join('/home/hatch/workspace/step-viewer/app/assets', f),
  });
  const buf = fs.readFileSync(process.argv[2]);
  const result = occt.ReadStepFile(new Uint8Array(buf), { linearUnit: 'millimeter' });
  console.log('success:', result.success, 'meshes:', result.meshes.length);
  const names = new Map();
  for (const m of result.meshes) {
    const key = (m.name || '(empty)') + ' | col=' + (m.color ? m.color.map(v => v.toFixed(3)).join(',') : 'none');
    names.set(key, (names.get(key) || 0) + 1);
  }
  for (const [k, v] of [...names.entries()].sort((a, b) => b[1] - a[1])) console.log(v, 'x', k);
})();
