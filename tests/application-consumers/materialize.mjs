import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { cpSync, copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export function manifestForArchives(template, archives) {
  const result = structuredClone(template);
  for (const name of ['core', 'compose']) {
    assert(isAbsolute(archives[name]), `${name} archive must be absolute`);
    assert.equal(result.dependencies[`@mizan/${name}`], `__MIZAN_${name.toUpperCase()}_TARBALL__`, `unexpected ${name} placeholder`);
    result.dependencies[`@mizan/${name}`] = `file:${archives[name].replaceAll('\\', '/')}`;
  }
  return result;
}

const inside = (parent, child) => { const path = relative(parent, child); return !path.startsWith('..') && !isAbsolute(path); };
const hash = (path) => createHash('sha256').update(readFileSync(path)).digest('hex');
const files = (path) => readdirSync(path, { withFileTypes: true }).flatMap((entry) => entry.isDirectory() ? files(join(path, entry.name)) : [join(path, entry.name)]);

export function materializeApplication(root, { install = false, toolchainDirectory } = {}) {
  assert(!process.versions.bun && process.release.name === 'node', 'Use genuine Node to create the application consumer');
  root = realpathSync(root);
  const source = join(root, 'acceptance/tanstack-start');
  const consumer = realpathSync(mkdtempSync(join(tmpdir(), 'mizan-start-')));
  assert(!inside(root, consumer), 'consumer must be outside repository');
  const evidence = join(root, '.scratch/evidence/101');
  mkdirSync(evidence, { recursive: true });
  const environment = { ...process.env, NODE_PATH: '', NODE_OPTIONS: '', BUN_OPTIONS: '', npm_config_offline: 'true' };
  const run = (binary, args, cwd = root) => {
    const result = spawnSync(binary, args, { cwd, env: environment, encoding: 'utf8', timeout: 300000, maxBuffer: 10 * 1024 * 1024 });
    process.stdout.write(result.stdout ?? '');
    process.stderr.write(result.stderr ?? '');
    assert.equal(result.status, 0, `${binary} ${args.join(' ')} failed: ${result.error ?? result.stderr}`);
    return result.stdout.trim();
  };
  const report = { status: 'preparing', head: '', candidateTree: '', dirty: '', consumer, runtime: { version: process.version, execPath: process.execPath, release: process.release.name, bun: process.versions.bun ?? null }, archives: {}, installed: false, limitations: ['Materialization is not application build, HTTP acceptance or deployment proof.'] };
  const reportPath = join(evidence, 'materialized.json');
  try {
    report.head = run('git', ['rev-parse', 'HEAD']);
    report.candidateTree = run('git', ['write-tree']);
    report.dirty = run('git', ['status', '--porcelain']);
    cpSync(join(source, 'template'), consumer, { recursive: true });
    const archives = {};
    for (const name of ['core', 'compose']) {
      const archive = join(evidence, `${name}.tgz`);
      run('bun', ['pm', 'pack', '--ignore-scripts', '--filename', archive], join(root, 'packages', name));
      archives[name] = archive;
      report.archives[name] = { path: archive, sha256: hash(archive) };
      const inventory = join(evidence, `inventory-${name}`);
      mkdirSync(inventory, { recursive: true });
      run('tar', ['-xzf', basename(archive), '-C', relative(evidence, inventory)], evidence);
    }
    const template = JSON.parse(readFileSync(join(source, 'package.template.json'), 'utf8'));
    if (install) {
      const npmCli = join(dirname(process.execPath), 'node_modules/npm/bin/npm-cli.js');
      assert(existsSync(npmCli), 'npm CLI must be installed beside Node');
      copyFileSync(join(source, 'toolchain.package.json'), join(consumer, 'package.json'));
      copyFileSync(join(source, 'toolchain.package-lock.json'), join(consumer, 'package-lock.json'));
      if (toolchainDirectory) {
        const toolchain = realpathSync(toolchainDirectory);
        assert.equal(hash(join(toolchain, 'package.json')), hash(join(source, 'toolchain.package.json')), 'toolchain manifest differs from reviewed baseline');
        assert.equal(hash(join(toolchain, 'package-lock.json')), hash(join(source, 'toolchain.package-lock.json')), 'toolchain lock differs from reviewed baseline');
        cpSync(join(toolchain, 'node_modules'), join(consumer, 'node_modules'), { recursive: true });
        report.toolchain = { method: 'copied installed host dependencies from matching reviewed manifest and lock', manifestSha256: hash(join(toolchain, 'package.json')), lockSha256: hash(join(toolchain, 'package-lock.json')) };
      } else {
        run(process.execPath, [npmCli, 'ci', '--offline=false', '--ignore-scripts', '--no-audit', '--no-fund'], consumer);
      }
      writeFileSync(join(consumer, 'package.json'), JSON.stringify(manifestForArchives(template, archives), null, 2) + '\n');
      run(process.execPath, [npmCli, 'install', '--offline', '--ignore-scripts', '--no-audit', '--no-fund'], consumer);
      for (const name of ['core', 'compose']) {
        const installed = join(consumer, 'node_modules/@mizan', name);
        assert(!lstatSync(installed).isSymbolicLink() && inside(consumer, realpathSync(installed)), 'Mizan must be installed, not linked to workspace');
        const inventory = join(evidence, `inventory-${name}/package`);
        for (const file of files(inventory)) assert.equal(hash(join(installed, relative(inventory, file))), hash(file), `installed bytes differ: ${file}`);
      }
      report.installed = true;
      report.packageLockSha256 = hash(join(consumer, 'package-lock.json'));
    } else {
      writeFileSync(join(consumer, 'package.json'), JSON.stringify(manifestForArchives(template, archives), null, 2) + '\n');
    }
    report.status = 'materialized';
    return report;
  } catch (error) {
    report.status = 'failed';
    report.error = error.message;
    throw error;
  } finally {
    writeFileSync(reportPath, JSON.stringify(report, null, 2) + '\n');
    console.log(`Retained consumer: ${consumer}`);
    console.log(`Materialization evidence: ${reportPath}`);
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const toolchainIndex = process.argv.indexOf('--toolchain-dir');
  if (toolchainIndex !== -1) assert(process.argv[toolchainIndex + 1], '--toolchain-dir requires a path');
  materializeApplication(resolve(dirname(fileURLToPath(import.meta.url)), '../..'), { install: process.argv.includes('--install'), toolchainDirectory: toolchainIndex === -1 ? undefined : resolve(process.argv[toolchainIndex + 1]) });
}
