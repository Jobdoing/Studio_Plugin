import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { mkdir, mkdtemp, readFile, readdir, rm, symlink } from 'node:fs/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';

const exec = promisify(execFile);
const repository = process.env.STUDIO5_REPOSITORY || fileURLToPath(new URL('../../../Studio5/', import.meta.url));
const plugin = fileURLToPath(new URL('../plugin/memos/', import.meta.url));
const root = existsSync('/Volumes/Vibe-Temp')
  ? '/Volumes/Vibe-Temp/memos/checks'
  : fileURLToPath(new URL('../.tmp/checks', import.meta.url));
if (!existsSync('/Volumes/Vibe-Temp')) console.warn('External scratch volume unavailable; using project .tmp/checks.');

await mkdir(root, { recursive: true });
const scratch = await mkdtemp(`${root}/current-sdk-`);
const snapshot = `${scratch}/studio`;
const originalCwd = process.cwd();
const digest = (value) => createHash('sha256').update(value).digest('hex');

try {
  // Reuse the official platform checker against a read-only origin/main snapshot of Studio5.
  await exec('git', ['-C', repository, 'fetch', '--quiet', 'origin', 'main'], { timeout: 60000 });
  const commit = (await exec('git', ['-C', repository, 'rev-parse', 'origin/main'])).stdout.trim();
  const remote = (await exec('git', ['-C', repository, 'ls-remote', 'origin', 'refs/heads/main'], { timeout: 60000 })).stdout.split(/\s/)[0];
  assert.equal(commit, remote, 'origin/main does not match the current remote main.');

  await mkdir(snapshot);
  await exec('git', ['-C', repository, 'archive', '--format=tar', '--output', `${scratch}/studio.tar`, commit]);
  await exec('tar', ['-xf', `${scratch}/studio.tar`, '-C', snapshot]);
  await rm(`${scratch}/studio.tar`);

  await mkdir(`${snapshot}/node_modules`);
  for (const name of await readdir(`${repository}/node_modules`)) {
    if (name.startsWith('.') && name !== '.bin') continue;
    if (name.startsWith('@')) {
      await mkdir(`${snapshot}/node_modules/${name}`);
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
    const extraDir = `${scratch}/extra`;
    await mkdir(extraDir, { recursive: true });
    await exec('npm', [
      'install', '--prefix', extraDir, '--no-save', '--no-audit', '--no-fund', '--ignore-scripts',
      '--cache', `${scratch}/npm-cache`, ...missing,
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

  process.env.TMPDIR = scratch;
  process.chdir(snapshot);

  const { assembleSdk } = await import(pathToFileURL(`${snapshot}/scripts/build-sdk.mjs`).href);
  const sdk = assembleSdk();
  assert.doesNotMatch(sdk.toString('utf8'), /addEventListener\(\s*['"]unload['"]/);
  const expectedHash = digest(sdk);

  const { runPluginCheck, formatCheckSummary } = await import(pathToFileURL(`${snapshot}/scripts/lib/blocks/plugin-check.mjs`).href);
  const { default: puppeteer } = createRequire(`${snapshot}/package.json`)('puppeteer-core');
  const defaultChromeForTesting = '/Volumes/Vibe-Temp/browsers/chrome/mac_arm-154.0.8037.92/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing';
  const chromePath = process.env.STUDIO5_CHROME_PATH || process.env.CHROME_FOR_TESTING || defaultChromeForTesting;
  assert.equal(existsSync(chromePath), true, `Chrome for Testing executable not found: ${chromePath}. Set STUDIO5_CHROME_PATH.`);

  const sdkResponses = [];
  const diagnostics = [];
  const result = await runPluginCheck({
    dir: plugin,
    chromePath,
    async launch(options) {
      const browser = await puppeteer.launch({ ...options, userDataDir: `${scratch}/profile` });
      const newPage = browser.newPage.bind(browser);
      browser.newPage = async () => {
        const page = await newPage();
        const cdp = await page.createCDPSession();
        await cdp.send('Log.enable');
        cdp.on('Log.entryAdded', ({ entry }) => {
          if (/unload/i.test(entry.text)) diagnostics.push({ text: entry.text, url: entry.url, line: (entry.lineNumber ?? -1) + 1 });
        });
        page.on('console', (message) => {
          if (['error', 'warn'].includes(message.type())) diagnostics.push({ text: message.text(), ...message.location() });
        });
        page.on('response', (response) => {
          if (new URL(response.url()).pathname === '/studio-plugin.js') {
            sdkResponses.push(
              response.text()
                .then((body) => ({ url: response.url(), status: response.status(), sha256: digest(body) }))
                .catch((error) => ({ error: error.message })),
            );
          }
        });
        return page;
      };
      return browser;
    },
  });

  const responses = await Promise.all(sdkResponses);
  console.log(`SDK origin/main ${commit}; SHA-256 ${expectedHash}; verified ${responses.length} browser response(s).`);
  console.log(formatCheckSummary(result));
  if (diagnostics.length) console.log(JSON.stringify({ browserDiagnostics: diagnostics }));
  assert.ok(responses.length, 'The browser did not load /studio-plugin.js.');
  for (const response of responses) {
    assert.equal(response.status, 200, JSON.stringify(response));
    assert.equal(response.sha256, expectedHash, 'The served SDK differs from origin/main.');
  }
  assert.equal(diagnostics.some((item) => /unload/i.test(item.text)), false, 'Browser reported an unload violation.');
  assert.equal(result.ok, true, 'Official Studio5 plugin check failed.');
  assert.equal(result.lint.errors.length, 0, 'Resolve lint errors before proceeding.');
  assert.equal(result.lint.warnings.length, 0, 'Resolve strict lint warnings before proceeding.');

  const flow = await exec(process.execPath, [fileURLToPath(new URL('./browser-check.mjs', import.meta.url))], {
    env: { ...process.env, STUDIO5_ROOT: snapshot, STUDIO5_CHROME_PATH: chromePath, CHROME_FOR_TESTING: chromePath },
    timeout: 120000,
    maxBuffer: 2 * 1024 * 1024,
  });
  console.log(flow.stdout.trim());

  // Build deterministic release package and verify official strict ZIP install inside scratch.
  const releaseDir = `${scratch}/release`;
  const pluginManifest = JSON.parse(await readFile(`${plugin}/plugin.json`, 'utf8'));
  const packaged = await exec('python3', [fileURLToPath(new URL('./package-release.py', import.meta.url)), releaseDir]);
  console.log(packaged.stdout.trim());
  const bundle = `${releaseDir}/memos-${pluginManifest.version}.zip`;
  const { installPlugin } = await import(pathToFileURL(`${snapshot}/scripts/lib/blocks/plugin-install.mjs`).href);
  const installedRoot = `${scratch}/installed/blocks/memos`;
  await installPlugin({
    blocksDir: `${scratch}/installed/blocks`,
    appDataRoot: `${scratch}/installed/app-data`,
    blobRoot: `${scratch}/installed/blob`,
    source: bundle,
    strict: true,
    expectedId: 'memos',
  });
  const listRelativeFiles = async (base, prefix = '') => {
    const entries = await readdir(prefix ? `${base}/${prefix}` : base, { withFileTypes: true });
    const files = [];
    for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (entry.isDirectory()) files.push(...await listRelativeFiles(base, rel));
      else if (entry.isFile()) files.push(rel);
    }
    return files;
  };
  const sourceFiles = await listRelativeFiles(plugin);
  assert.ok(sourceFiles.length > 0, 'No files found in plugin source directory.');
  for (const rel of sourceFiles) {
    assert.deepEqual(
      await readFile(`${installedRoot}/${rel}`),
      await readFile(`${plugin}/${rel}`),
      `Installed file mismatch: ${rel}`,
    );
  }
  console.log(`Official strict ZIP install verified cleanly (${sourceFiles.length} files matched byte-for-byte).`);
} finally {
  process.chdir(originalCwd);
  await rm(scratch, { recursive: true, force: true });
}
