import { execFile, spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const exec = promisify(execFile);
const repository = process.env.STUDIO5_REPOSITORY || fileURLToPath(new URL('../../../Studio5/', import.meta.url));
const pluginDir = fileURLToPath(new URL('../plugin/memos/', import.meta.url));
const port = Number(process.env.MEMOS_PREVIEW_PORT || 5196);
const maintenancePort = Number(process.env.MEMOS_MAINTENANCE_PORT || 5198);

const previewRoot = existsSync('/Volumes/Vibe-Temp')
  ? '/Volumes/Vibe-Temp/memos/preview'
  : fileURLToPath(new URL('../.tmp/preview', import.meta.url));
const snapshot = `${previewRoot}/studio`;
const dataDir = process.env.MEMOS_PREVIEW_DATA || `${previewRoot}/data`;
const commitFile = `${previewRoot}/studio.commit`;

async function prepareSnapshot() {
  const commit = (await exec('git', ['-C', repository, 'rev-parse', 'origin/main'])).stdout.trim();
  const currentCommit = existsSync(commitFile) ? (await readFile(commitFile, 'utf8')).trim() : '';

  if (!existsSync(`${snapshot}/scripts/plugin-dev.mjs`) || currentCommit !== commit) {
    await rm(snapshot, { recursive: true, force: true });
    await mkdir(snapshot, { recursive: true });
    const tarPath = `${previewRoot}/studio.tar`;
    await exec('git', ['-C', repository, 'archive', '--format=tar', '--output', tarPath, commit]);
    await exec('tar', ['-xf', tarPath, '-C', snapshot]);
    await rm(tarPath, { force: true });

    await mkdir(`${snapshot}/node_modules`, { recursive: true });
    for (const name of await readdir(`${repository}/node_modules`)) {
      if (name.startsWith('.') && name !== '.bin') continue;
      if (name.startsWith('@')) {
        await mkdir(`${snapshot}/node_modules/${name}`, { recursive: true });
        for (const child of await readdir(`${repository}/node_modules/${name}`)) {
          await symlink(`${repository}/node_modules/${name}/${child}`, `${snapshot}/node_modules/${name}/${child}`);
        }
      } else {
        await symlink(`${repository}/node_modules/${name}`, `${snapshot}/node_modules/${name}`);
      }
    }

    const manifest = JSON.parse(await readFile(`${snapshot}/package.json`, 'utf8'));
    const missing = [];
    for (const [name, version] of Object.entries({ ...manifest.dependencies, ...manifest.devDependencies })) {
      if (version.startsWith('file:') && version.endsWith('.tgz')) {
        const target = `${snapshot}/node_modules/${name}`;
        await rm(target, { recursive: true, force: true });
        await mkdir(target, { recursive: true });
        await exec('tar', ['-xf', `${snapshot}/${version.slice(5)}`, '-C', target, '--strip-components=1']);
        continue;
      }
      if (!existsSync(`${snapshot}/node_modules/${name}`)) {
        missing.push(`${name}@${version}`);
      }
    }
    if (missing.length) {
      const extraDir = `${previewRoot}/extra`;
      const npmCache = `${previewRoot}/npm-cache`;
      await mkdir(extraDir, { recursive: true });
      await exec('npm', [
        'install', '--prefix', extraDir, '--no-save', '--no-audit', '--no-fund', '--ignore-scripts',
        '--cache', npmCache, ...missing,
      ], { timeout: 60000 });
      for (const name of await readdir(`${extraDir}/node_modules`)) {
        if (name.startsWith('.')) continue;
        if (name.startsWith('@')) {
          await mkdir(`${snapshot}/node_modules/${name}`, { recursive: true });
          for (const child of await readdir(`${extraDir}/node_modules/${name}`)) {
            const linkPath = `${snapshot}/node_modules/${name}/${child}`;
            if (!existsSync(linkPath)) await symlink(`${extraDir}/node_modules/${name}/${child}`, linkPath);
          }
        } else {
          const linkPath = `${snapshot}/node_modules/${name}`;
          if (!existsSync(linkPath)) await symlink(`${extraDir}/node_modules/${name}`, linkPath);
        }
      }
    }
    await writeFile(commitFile, `${commit}\n`);
  }
}

await mkdir(previewRoot, { recursive: true });
await mkdir(dataDir, { recursive: true });
await prepareSnapshot();

const child = spawn(
  process.execPath,
  [
    `${snapshot}/scripts/plugin-dev.mjs`,
    '--blocks', pluginDir,
    '--data', dataDir,
    '--port', String(port),
    '--maintenance-port', String(maintenancePort),
  ],
  {
    cwd: snapshot,
    stdio: 'inherit',
  },
);

console.log(`Memos preview URL: http://127.0.0.1:${port}/api/auth/dev-login?user=dev&id=memos`);

for (const sig of ['SIGINT', 'SIGTERM']) {
  process.once(sig, () => {
    child.kill(sig);
  });
}

child.on('exit', (code) => process.exit(code ?? 0));
