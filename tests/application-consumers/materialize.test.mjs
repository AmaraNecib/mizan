import assert from 'node:assert/strict';
import { test } from 'node:test';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { manifestForArchives } from './materialize.mjs';

const template = { name: 'consumer', private: true, dependencies: { react: '19.1.10', '@mizan/core': '__MIZAN_CORE_TARBALL__', '@mizan/compose': '__MIZAN_COMPOSE_TARBALL__' } };
test('materializes exact Mizan archive references without changing vetted host versions', () => {
  const archives = { core: join(tmpdir(), 'core.tgz'), compose: join(tmpdir(), 'compose.tgz') };
  const manifest = manifestForArchives(template, archives);
  assert.equal(manifest.dependencies.react, '19.1.10');
  assert.equal(manifest.dependencies['@mizan/core'], `file:${archives.core.replaceAll('\\', '/')}`);
  assert.equal(manifest.dependencies['@mizan/compose'], `file:${archives.compose.replaceAll('\\', '/')}`);
  assert.equal(template.dependencies['@mizan/core'], '__MIZAN_CORE_TARBALL__');
});
test('requires absolute archives and expected package placeholders', () => {
  assert.throws(() => manifestForArchives(template, { core: 'relative.tgz', compose: join(tmpdir(), 'compose.tgz') }), /absolute/);
  assert.throws(() => manifestForArchives({ ...template, dependencies: { ...template.dependencies, '@mizan/core': 'workspace:*' } }, { core: join(tmpdir(), 'core.tgz'), compose: join(tmpdir(), 'compose.tgz') }), /placeholder/);
});
