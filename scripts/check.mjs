import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const root = new URL('../', import.meta.url);
for (const directory of ['backend', 'frontend', 'tests', 'scripts']) {
  const files = await readdir(new URL(directory + '/', root));
  for (const file of files.filter(file => file.endsWith('.mjs'))) {
    const checked = spawnSync(process.execPath, ['--check', fileURLToPath(new URL(directory + '/' + file, root))], { stdio: 'inherit' });
    assert.equal(checked.status, 0, file);
  }
}
const projectFiles = await readdir(root);
assert.equal(projectFiles.filter(file => /^0[1-9]_.+\.bat$/u.test(file)).length, 9);
assert.ok(projectFiles.includes('00_ЗАПУСТИТЬ_ВСЁ.bat'));
const compose = JSON.parse(await readFile(new URL('docker-compose.yml', root), 'utf8'));
for (const service of Object.values(compose.services)) {
  assert.ok(service.build || service.image);
  assert.ok((service.ports ?? []).every(port => port.startsWith('127.0.0.1:')));
  for (const volume of service.volumes ?? []) assert.ok(Object.hasOwn(compose.volumes, volume.split(':')[0]));
}
assert.deepEqual(compose.services.confluence.profiles, ['confluence']);
assert.deepEqual(compose.services['confluence-db'].profiles, ['confluence']);
const html = await readFile(new URL('frontend/index.html', root), 'utf8');
assert.ok(html.includes('app.mjs') && html.includes('style.css') && html.includes('lang="ru"'));
console.log('JavaScript syntax, frontend entry point, ten BAT files and static Compose checks: OK.');
