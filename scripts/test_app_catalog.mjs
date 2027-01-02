/** Offline Docker Compose resolution for all built-in recipes. No deploy and no image pulls. */
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { quickApps, quickDefaults, prepareInstall } from '../web/quickInstall.ts'
import { appStores } from '../web/stackCatalog.ts'
import { blank } from '../web/model.ts'

const cwd = mkdtempSync(join(tmpdir(), 'zentauri-catalog-'))
try {
  for (const app of quickApps) {
    for (const storage of ['folder', 'volume', 'custom']) {
      const settings = { ...quickDefaults(app, blank), storage, path: '/mnt/app-test' }
      const { request } = prepareInstall(app, settings, blank)
      writeFileSync(join(cwd, 'compose.yaml'), request.yaml, { mode: 0o600 })
      writeFileSync(join(cwd, '.env'), request.env, { mode: 0o600 })
      const normalized = execFileSync(
        'docker',
        ['compose', '-p', request.name, 'config', '--format', 'json'],
        { cwd, encoding: 'utf8', env: { PATH: process.env.PATH, HOME: process.env.HOME } },
      )
      const { services } = JSON.parse(normalized)
      const ports = Object.values(services).flatMap((service) => service.ports || [])
      assert.equal(ports.length, 1)
      assert.equal(ports[0].host_ip, '127.0.0.1')
      assert.equal(ports[0].target, app.target)
      assert.equal(ports[0].published, settings.port)
      const stores = appStores(app)
      const mounts = Object.values(services).flatMap((service) => service.volumes || [])
      assert.equal(mounts.length, stores.length)
      for (const { service, target, readOnly } of stores) {
        const mount = services[service].volumes.find((m) => m.target === target)
        assert.equal(mount.type, storage === 'volume' ? 'volume' : 'bind')
        assert.equal(!!mount.read_only, readOnly)
      }
      if (app.name === 'Immich')
        assert.equal(
          services.database.environment.POSTGRES_PASSWORD,
          services[app.service].environment.DB_PASSWORD,
        )
      if (app.name === 'Nextcloud')
        assert.equal(services.database.environment.MARIADB_PASSWORD, services.app.environment.MYSQL_PASSWORD)
    }
    console.log('PASS', app.name, '· default directory, Docker volumes, custom host directory')
  }
} finally {
  rmSync(cwd, { recursive: true, force: true })
}
