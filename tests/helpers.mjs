import { mkdtemp, rm, rmdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { serve } from '../backend/server.mjs';

export async function setup(options = {}) {
  const directory = await mkdtemp(resolve(process.env.GUARDIAN_TEST_DIR || tmpdir(), 'rg-test-'));
  let service = await serve({ ...options, port: 0, data: directory });
  let csrf = (await (await fetch(service.url + '/api/health')).json()).csrf;
  return {
    get service() { return service; },
    async restart() {
      await service.close();
      service = await serve({ ...options, port: 0, data: directory });
      csrf = (await (await fetch(service.url + '/api/health')).json()).csrf;
    },
    async end() {
      await service.close();
      for (const file of ['guardian.sqlite', 'guardian.sqlite-shm', 'guardian.sqlite-wal', 'secrets.key']) {
        await rm(resolve(directory, file), { force: true });
      }
      await rmdir(directory);
    },
    async api(path, body, expected = 200) {
      const request = body === undefined ? {} : { method: 'POST',
        headers: { 'x-guardian-token': csrf, 'content-type': 'application/json' }, body: JSON.stringify(body) };
      const response = await fetch(service.url + '/api/' + path, request);
      const result = await response.json();
      if (response.status !== expected) throw new Error(`${path}: ${response.status} · ${JSON.stringify(result)}`);
      return result;
    },
    async audit(body = {}) {
      await this.api('audit', body, 202);
      await service.guardian.running;
      return this.api('job');
    }
  };
}
