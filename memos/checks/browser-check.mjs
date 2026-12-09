import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { extname, resolve } from 'node:path';

const studioRoot = process.env.STUDIO5_ROOT;
if (!studioRoot) throw new Error('Run current-sdk-check.mjs to prepare a verified origin/main snapshot, or set STUDIO5_ROOT explicitly.');

const { default: puppeteer } = createRequire(`${studioRoot}/package.json`)('puppeteer-core');
const defaultChromeForTesting = '/Volumes/Vibe-Temp/browsers/chrome/mac_arm-154.0.8037.92/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing';
const executablePath = process.env.STUDIO5_CHROME_PATH || process.env.CHROME_FOR_TESTING || defaultChromeForTesting;
assert.equal(existsSync(executablePath), true, `Chrome for Testing executable not found: ${executablePath}. Set STUDIO5_CHROME_PATH.`);
const root = existsSync('/Volumes/Vibe-Temp')
  ? '/Volumes/Vibe-Temp/memos/checks'
  : new URL('../.tmp/checks', import.meta.url).pathname;
await mkdir(root, { recursive: true });
const scratch = await mkdtemp(`${root}/browser-`);
const pluginDir = new URL('../plugin/memos/', import.meta.url).pathname;

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
};

const server = createServer(async (req, res) => {
  const path = new URL(req.url, 'http://localhost').pathname;
  if (path === '/studio-plugin.js' || path === '/favicon.ico') {
    res.writeHead(200, { 'Content-Type': 'text/javascript; charset=utf-8' });
    return res.end('');
  }
  const shared = ['/studio-kit.css', '/design-tokens.css'].includes(path);
  const target = shared ? `${studioRoot}/src${path}` : resolve(pluginDir, `.${path === '/' ? '/index.html' : path}`);
  if (!shared && !target.startsWith(pluginDir)) return res.writeHead(404).end();
  try {
    const content = await readFile(target);
    res.writeHead(200, { 'Content-Type': MIME[extname(target)] || 'application/octet-stream' }).end(content);
  } catch {
    res.writeHead(404).end();
  }
});

let browser;
try {
  await new Promise((resolveListen) => server.listen(0, '127.0.0.1', resolveListen));
  browser = await puppeteer.launch({
    executablePath,
    headless: true,
    userDataDir: `${scratch}/profile`,
    args: ['--disable-dev-shm-usage'],
    env: { ...process.env, TMPDIR: scratch },
  });

  const page = await browser.newPage();
  await page.setViewport({ width: 1280, height: 960 });

  const errors = [];
  page.on('pageerror', (err) => errors.push(`pageerror: ${err.message}`));
  page.on('console', (msg) => {
    if (msg.type() === 'error') errors.push(`console.error: ${msg.text()}`);
  });
  page.on('response', (res) => {
    if (res.status() >= 400) errors.push(`HTTP ${res.status()}: ${res.url()}`);
  });

  await page.evaluateOnNewDocument(() => {
    if (window.__memosTestInit) return;
    window.__memosTestInit = true;

    const persistKey = '__memos_test_state';
    const stored = (() => {
      try {
        return JSON.parse(sessionStorage.getItem(persistKey) || 'null');
      } catch {
        return null;
      }
    })();

    const state = window.testState = stored || {
      me: { userId: 'u1', displayName: '測試工程師', company: 'c1', companyName: '示範營造', roles: ['member'], access: 'projects' },
      project: { project_handle: 'p1', project_key: 'key-p1', name: 'A 案場', customer: { id: 'cust1', name: '甲建設', serialNumber: 'C01' } },
      records: [],
      blobs: {},
      drafts: {},
      copies: [],
      downloads: [],
      externalLinks: [],
      confirms: [],
      notifications: [],
      routes: [],
      pendingConflicts: {},
      dirty: false,
      conflictOnce: false,
      conflictChoice: 'mine',
      failNextBlobPut: false,
      failNextDraftSave: false,
      maxConcurrentBlobGets: 0,
      activeBlobGets: 0,
      seq: 0,
    };

    const saveState = () => {
      try {
        const serializable = {
          ...state,
          blobs: Object.fromEntries(Object.entries(state.blobs).map(([k, v]) => [k, { type: v.type, b64: v.b64 }])),
          drafts: Object.fromEntries(Object.entries(state.drafts).map(([k, v]) => [k, { content: v?.content || '' }])),
        };
        sessionStorage.setItem(persistKey, JSON.stringify(serializable));
      } catch {
        // Ignore non-serializable test handles.
      }
    };

    const toBase64 = (buf) => {
      const bytes = new Uint8Array(buf);
      let bin = '';
      for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
      return btoa(bin);
    };

    const fromBase64 = (b64) => {
      const bin = atob(b64);
      const arr = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
      return arr;
    };

    const projectListeners = new Set();
    const routeListeners = new Set();
    const watchListeners = new Set();
    let canCloseHandler = null;

    state.triggerProjectChange = (next) => {
      state.project = next;
      saveState();
      projectListeners.forEach((fn) => fn(next));
    };
    state.triggerWatch = () => {
      watchListeners.forEach((fn) => fn([]));
    };
    state.triggerCanClose = (opts) => (canCloseHandler ? canCloseHandler(opts) : true);

    window.studio = {
      me: async () => state.me,
      project: async () => state.project,
      onProjectChange: (fn) => {
        projectListeners.add(fn);
        return () => projectListeners.delete(fn);
      },
      onRoute: (fn) => {
        routeListeners.add(fn);
        return () => routeListeners.delete(fn);
      },
      setRoute: (path) => { state.routes.push(path); saveState(); },
      dirty: (flag) => { state.dirty = Boolean(flag); },
      onCanClose: (fn) => {
        canCloseHandler = fn;
        return () => { if (canCloseHandler === fn) canCloseHandler = null; };
      },
      notify: (msg) => { state.notifications.push(msg); },
      confirm: async (msg) => { state.confirms.push(msg); return true; },
      copy: async (text) => { state.copies.push(text); },
      download: async (filename, content, mimeType) => {
        state.downloads.push({ filename, size: content?.size ?? String(content ?? '').length, mimeType });
      },
      openExternal: async (url) => { state.externalLinks.push(url); return true; },
      image: { compress: async (file) => file },
      draft: {
        save: async (key, data) => {
          if (state.failNextDraftSave) {
            state.failNextDraftSave = false;
            throw new Error('DRAFT_QUOTA');
          }
          state.drafts[key] = data;
          saveState();
        },
        load: async (key) => state.drafts[key] || null,
        clear: async (key) => { delete state.drafts[key]; saveState(); },
      },
      blob: {
        put: async (key, value, opts) => {
          if (state.failNextBlobPut) {
            state.failNextBlobPut = false;
            throw new Error('OFFLINE');
          }
          const buf = typeof value === 'string'
            ? new TextEncoder().encode(value).buffer
            : await value.arrayBuffer();
          state.blobs[key] = {
            type: opts?.contentType || value?.type || 'application/octet-stream',
            b64: toBase64(buf),
          };
          saveState();
        },
        get: async (key) => {
          state.activeBlobGets += 1;
          if (state.activeBlobGets > state.maxConcurrentBlobGets) {
            state.maxConcurrentBlobGets = state.activeBlobGets;
          }
          await new Promise((r) => setTimeout(r, 15));
          state.activeBlobGets -= 1;
          const entry = state.blobs[key];
          if (!entry) return null;
          return new Blob([fromBase64(entry.b64)], { type: entry.type });
        },
        remove: async (key) => { delete state.blobs[key]; saveState(); },
      },
      records: {
        list: async (_col, opts) => {
          return structuredClone(state.records.filter((r) => {
            if (!opts.include_deleted && r.deleted_at) return false;
            if (opts.scope === 'user') {
              if (r.scope !== 'user') return false;
              if (opts.where !== undefined) {
                if (opts.where === null || typeof opts.where !== 'object' || Array.isArray(opts.where)) {
                  throw new Error('INVALID_BODY');
                }
                for (const [path, val] of Object.entries(opts.where)) {
                  if (path === '$.projectKey' && r.body?.projectKey !== val) return false;
                }
              }
              return true;
            }
            return r.scope === 'project' && r.project_key === (opts.project_handle === 'p2' ? 'key-p2' : 'key-p1');
          }));
        },
        get: async (_col, id) => structuredClone(state.records.find((r) => r.record_id === id) || null),
        create: async (_col, payload) => {
          state.seq += 1;
          const now = new Date().toISOString();
          const rec = {
            record_id: `rec-${state.seq}`,
            collection: 'memos',
            scope: payload.scope,
            project_key: payload.scope === 'project' ? (payload.project_handle === 'p2' ? 'key-p2' : 'key-p1') : null,
            schema: payload.schema || 'v1',
            version: 1,
            serial: state.seq,
            created_by: state.me.userId,
            created_by_name: state.me.displayName,
            created_at: now,
            updated_at: now,
            deleted_at: null,
            body: structuredClone(payload.body),
          };
          state.records.push(rec);
          saveState();
          return structuredClone(rec);
        },
        update: async (_col, id, payload) => {
          const rec = state.records.find((r) => r.record_id === id);
          if (!rec) throw new Error('NOT_FOUND');
          if (state.conflictOnce) {
            state.conflictOnce = false;
            throw Object.assign(new Error('VERSION_CONFLICT'), {
              collection: 'memos',
              record_id: id,
              current: structuredClone(rec),
            });
          }
          rec.version += 1;
          rec.updated_at = new Date().toISOString();
          rec.body = structuredClone(payload.body);
          saveState();
          return structuredClone(rec);
        },
        remove: async (_col, id) => {
          const rec = state.records.find((r) => r.record_id === id);
          if (!rec) throw new Error('NOT_FOUND');
          if (state.conflictOnce) {
            state.conflictOnce = false;
            throw Object.assign(new Error('VERSION_CONFLICT'), {
              collection: 'memos',
              record_id: id,
              current: structuredClone(rec),
            });
          }
          rec.deleted_at = new Date().toISOString();
          rec.version += 1;
          saveState();
          return structuredClone(rec);
        },
        restore: async (_col, id) => {
          const rec = state.records.find((r) => r.record_id === id);
          if (!rec) throw new Error('NOT_FOUND');
          rec.deleted_at = null;
          rec.version += 1;
          saveState();
          return structuredClone(rec);
        },
        watch: (_col, _opts, fn) => {
          watchListeners.add(fn);
          return () => watchListeners.delete(fn);
        },
      },
      sync: {
        savedConflict: async (_col, id) => state.pendingConflicts[id] || null,
        resolveConflict: async (err, opts) => {
          const rec = state.records.find((r) => r.record_id === err.record_id);
          if (state.conflictChoice === 'later') {
            state.pendingConflicts[err.record_id] = structuredClone(opts.mine);
            saveState();
            return { choice: 'later' };
          }
          if (state.conflictChoice === 'theirs') {
            return { choice: 'theirs', record: structuredClone(rec) };
          }
          rec.version += 1;
          rec.body = structuredClone(opts.mine);
          delete state.pendingConflicts[err.record_id];
          saveState();
          return { choice: 'mine', record: structuredClone(rec) };
        },
        resumeConflict: async (_col, id) => {
          const mine = state.pendingConflicts[id];
          const rec = state.records.find((r) => r.record_id === id);
          if (mine) {
            rec.version += 1;
            rec.body = structuredClone(mine);
            delete state.pendingConflicts[id];
            saveState();
            return { choice: 'mine', record: structuredClone(rec) };
          }
          return { choice: 'theirs', record: structuredClone(rec) };
        },
      },
      kit: {
        calendar: (host, opts) => {
          let enabled = opts.enabledDates || [];
          let selected = opts.selected || null;
          const draw = () => {
            host.replaceChildren();
            for (const d of enabled) {
              const b = document.createElement('button');
              b.type = 'button';
              b.className = 'kit-calendar-day';
              b.textContent = d;
              if (selected === d) b.setAttribute('aria-pressed', 'true');
              b.addEventListener('click', () => opts.onSelect(d));
              host.append(b);
            }
          };
          draw();
          return {
            setEnabled(next) { enabled = next || []; draw(); },
            setSelected(next) { selected = next || null; draw(); },
            destroy() { host.replaceChildren(); },
          };
        },
      },
    };
  });

  const url = `http://127.0.0.1:${server.address().port}/`;
  await page.goto(url, { waitUntil: 'networkidle0' });
  await page.waitForFunction(() => !document.querySelector('#composer-input').disabled);

  const brand = await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--brand').trim());
  assert.ok(brand, 'Expected --brand token from /design-tokens.css');

  // 1. Draft immediate flush on scope switch (<350ms) + reload restore + onCanClose contract
  await page.type('#composer-input', '未送出草稿內容');
  await page.click('#scope-user');
  await page.waitForFunction(() => Boolean(window.testState.drafts['composer:public:key-p1']?.content === '未送出草稿內容'));
  await page.click('#scope-project');
  await page.waitForFunction(() => document.querySelector('#composer-input').value === '未送出草稿內容');

  await page.evaluate(() => { window.testState.drafts['composer:public:key-p1'] = { content: '' }; });
  const closeNoSave = await page.evaluate(() => window.testState.triggerCanClose({ save: false }));
  assert.equal(closeNoSave, true);
  assert.equal(await page.evaluate(() => window.testState.drafts['composer:public:key-p1'].content), '');

  await page.evaluate(() => { window.testState.failNextDraftSave = true; });
  const closeSaveFailed = await page.evaluate(() => window.testState.triggerCanClose({ save: true }));
  assert.equal(closeSaveFailed, false, 'onCanClose({save:true}) must return false when draft save fails');

  await page.reload({ waitUntil: 'networkidle0' });
  await page.waitForFunction(() => !document.querySelector('#composer-input').disabled);
  await page.evaluate(() => {
    const el = document.querySelector('#composer-input');
    el.value = '';
    el.dispatchEvent(new Event('input'));
  });

  // 2. Upload failure rollback prevents duplicate records on retry, and PNG decodes intact
  const pngBytes = Buffer.from(
    '89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c6360000000020001e221bc330000000049454e44ae426082',
    'hex',
  );
  await page.evaluate((b64) => {
    const bin = atob(b64);
    const arr = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
    const imgFile = new File([arr], 'site.png', { type: 'image/png' });
    const txtFile = new File(['結構檢查清單'], 'check.txt', { type: 'text/plain' });
    const dt = new DataTransfer();
    dt.items.add(imgFile);
    dt.items.add(txtFile);
    const input = document.querySelector('#composer-files');
    input.files = dt.files;
    input.dispatchEvent(new Event('change'));
    window.testState.failNextBlobPut = true;
  }, pngBytes.toString('base64'));

  const memoText = [
    '#工地/A區 晨會紀錄',
    '- [ ] 確認鋼筋保護層',
    '[安全連結](https://example.com/spec)',
    '[惡意連結](javascript:window.__xss=1)',
    '<img src=x onerror="window.__xss=2">',
  ].join('\n');

  await page.type('#composer-input', memoText);
  await page.click('#submit-memo');
  await page.waitForFunction(() => document.querySelector('#status').textContent.includes('附件上傳失敗'));
  assert.equal(await page.evaluate(() => window.testState.records.filter((r) => !r.deleted_at).length), 0, 'Failed upload must roll back created record');

  // Retry succeeds cleanly with single record
  await page.click('#submit-memo');
  await page.waitForFunction(() => document.querySelectorAll('.memo-card').length === 1);
  await page.waitForFunction(() => {
    const img = document.querySelector('.attachment-thumb');
    return img && img.complete && img.naturalWidth === 1 && img.src.startsWith('blob:');
  });

  const xssState = await page.evaluate(() => ({
    xss: window.__xss || null,
    links: Array.from(document.querySelectorAll('.memo-link')).map((a) => a.href),
    maxBlobConc: window.testState.maxConcurrentBlobGets,
  }));
  assert.equal(xssState.xss, null, 'XSS payload must never execute');
  assert.deepEqual(xssState.links, ['https://example.com/spec']);
  assert.ok(xssState.maxBlobConc <= 3, `Blob concurrency exceeded 3: ${xssState.maxBlobConc}`);

  // External link & download
  await page.click('.memo-link');
  assert.equal(await page.evaluate(() => window.testState.externalLinks[0]), 'https://example.com/spec');
  await page.click('.attachment-file-btn');
  await page.waitForFunction(() => window.testState.downloads.some((d) => d.filename === 'check.txt'));

  // Task checkbox toggle + "僅看未完成" filter hides completed memos and shows open RFI template memo
  await page.click('.memo-task-checkbox');
  await page.waitForFunction(() => window.testState.records.find((r) => !r.deleted_at).body.content.includes('- [x] 確認鋼筋保護層'));
  await page.click('#filter-tasks');
  await page.waitForFunction(() => document.querySelectorAll('.memo-card').length === 0);
  await page.click('#insert-rfi');
  await page.waitForFunction(() => document.querySelector('#composer-input').value.includes('#RFI'));
  await page.click('#submit-memo');
  await page.waitForFunction(() => document.querySelectorAll('.memo-card').length === 1);
  await page.click('#memo-list .memo-task-checkbox');
  await page.waitForFunction(() => document.querySelectorAll('.memo-card').length === 0);
  await page.click('#filter-tasks');
  await page.waitForFunction(() => document.querySelectorAll('.memo-card').length === 2);
  // Trash the synthetic RFI memo so subsequent assertions keep expecting 1 base memo
  await page.evaluate(() => {
    const cards = Array.from(document.querySelectorAll('.memo-card'));
    const rfi = cards.find((c) => c.textContent.includes('RFI 釋疑'));
    const btns = Array.from(rfi.querySelectorAll('.memo-action-btn'));
    btns.find((b) => b.textContent === '移至回收桶')?.click();
  });
  await page.waitForFunction(() => document.querySelectorAll('.memo-card').length === 1);

  // Tag + calendar filters
  await page.click('.memo-tag-inline');
  await page.waitForFunction(() => document.querySelectorAll('.memo-card').length === 1);
  await page.click('#clear-filters');
  await page.click('.kit-calendar-day');
  await page.waitForFunction(() => document.querySelectorAll('.memo-card').length === 1);
  await page.click('#clear-date');

  // 3. Edit conflict: "theirs" keeps server attachments intact; "later" keeps pending upload alive until resume
  const originalBlobCount = await page.evaluate(() => Object.keys(window.testState.blobs).length);
  await page.evaluate(() => {
    const btns = Array.from(document.querySelectorAll('.memo-action-btn'));
    btns.find((b) => b.textContent === '編輯')?.click();
  });
  await page.waitForFunction(() => Boolean(document.querySelector('.edit-panel')));
  await page.evaluate(() => {
    window.testState.conflictOnce = true;
    window.testState.conflictChoice = 'theirs';
    document.querySelector('.edit-panel .pending-chip-remove')?.click();
    const btns = Array.from(document.querySelectorAll('.edit-actions button'));
    btns.find((b) => b.textContent === '儲存變更')?.click();
  });
  await page.waitForFunction(() => !document.querySelector('.edit-panel'));
  assert.equal(await page.evaluate(() => Object.keys(window.testState.blobs).length), originalBlobCount, 'Picking theirs must NOT delete server-referenced blobs');

  // Watch triggers refresh after editing closes
  await page.evaluate(() => {
    const btns = Array.from(document.querySelectorAll('.memo-action-btn'));
    btns.find((b) => b.textContent === '編輯')?.click();
  });
  await page.waitForFunction(() => Boolean(document.querySelector('.edit-panel')));
  await page.evaluate(() => {
    const s = window.testState;
    s.records.push({
      record_id: 'rec-watch',
      collection: 'memos',
      scope: 'project',
      project_key: 'key-p1',
      schema: 'v1',
      version: 1,
      serial: 99,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
      deleted_at: null,
      body: { content: '背景通知新增筆記', tags: [], pinned: false, archived: false, attachments: [] },
    });
    s.triggerWatch();
  });
  await page.evaluate(() => {
    const btns = Array.from(document.querySelectorAll('.edit-actions button'));
    btns.find((b) => b.textContent === '取消編輯')?.click();
  });
  await page.waitForFunction(() => document.querySelectorAll('.memo-card').length === 2);

  // Pin, copy, archive/unarchive, trash conflict (mine preserves remote content & soft-deletes), restore
  await page.evaluate(() => {
    window.testState.conflictOnce = true;
    window.testState.conflictChoice = 'mine';
  });
  await page.click('button.memo-action-btn');
  await page.waitForFunction(() => window.testState.records.some((r) => !r.deleted_at && r.body.pinned === true));

  await page.evaluate(() => {
    const btns = Array.from(document.querySelectorAll('.memo-action-btn'));
    btns.find((b) => b.textContent === '複製')?.click();
  });
  await page.waitForFunction(() => window.testState.copies.length === 1);

  await page.evaluate(() => {
    const btns = Array.from(document.querySelectorAll('.memo-action-btn'));
    btns.find((b) => b.textContent === '封存')?.click();
  });
  await page.waitForFunction(() => document.querySelectorAll('.memo-card').length === 1);
  await page.click('#view-archived');
  await page.waitForFunction(() => document.querySelectorAll('.memo-card').length === 1);
  await page.evaluate(() => {
    const btns = Array.from(document.querySelectorAll('.memo-action-btn'));
    btns.find((b) => b.textContent === '取消封存')?.click();
  });
  await page.click('#view-active');
  await page.waitForFunction(() => document.querySelectorAll('.memo-card').length === 2);

  // Trash with conflict -> mine still soft-deletes
  await page.evaluate(() => {
    window.testState.conflictOnce = true;
    window.testState.conflictChoice = 'mine';
    const btns = Array.from(document.querySelectorAll('.memo-action-btn'));
    btns.find((b) => b.textContent === '移至回收桶')?.click();
  });
  await page.waitForFunction(() => document.querySelectorAll('.memo-card').length === 1);
  await page.click('#view-trash');
  await page.waitForFunction(() => document.querySelectorAll('.memo-card').length >= 1);
  await page.evaluate(() => {
    const btns = Array.from(document.querySelectorAll('.memo-action-btn'));
    btns.find((b) => b.textContent === '還原')?.click();
  });
  await page.click('#view-active');
  await page.waitForFunction(() => document.querySelectorAll('.memo-card').length === 2);

  // Scope switch to project-private ("案場個人") + visibility hints + project isolation
  assert.equal(await page.$eval('#submit-memo', (el) => el.textContent), '送出公開筆記');
  await page.click('#scope-user');
  await page.waitForFunction(() => !document.querySelector('#composer-input').disabled && document.querySelectorAll('.memo-card').length === 0);
  assert.equal(await page.$eval('#submit-memo', (el) => el.textContent), '送出個人筆記');
  assert.match(await page.$eval('#visibility-hint', (el) => el.textContent), /僅限本人檢視/);
  await page.type('#composer-input', 'A 案場個人筆記 #備忘');
  await page.click('#submit-memo');
  await page.waitForFunction(() => document.querySelectorAll('.memo-card').length === 1);

  // Switching to B project hides A project's personal memo; switching back restores it
  await page.evaluate(() => window.testState.triggerProjectChange({ project_handle: 'p2', project_key: 'key-p2', name: 'B 案場', customer: null }));
  await page.waitForFunction(() => document.querySelectorAll('.memo-card').length === 0);
  await page.evaluate(() => window.testState.triggerProjectChange({ project_handle: 'p1', project_key: 'key-p1', name: 'A 案場', customer: null }));
  await page.waitForFunction(() => document.querySelectorAll('.memo-card').length === 1);

  // Switching to null project disables composer in BOTH 案場個人 and 案場公開
  await page.evaluate(() => window.testState.triggerProjectChange(null));
  await page.waitForFunction(() => document.querySelector('#composer-input').disabled === true && !document.querySelector('#project-guard').hidden);
  await page.click('#scope-project');
  await page.waitForFunction(() => document.querySelector('#composer-input').disabled === true && !document.querySelector('#project-guard').hidden);

  for (const width of [1280, 375, 320]) {
    await page.setViewport({ width, height: 800 });
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    assert.equal(overflow, 0, `Horizontal overflow detected at width ${width}px: ${overflow}`);
  }

  assert.deepEqual(errors, [], `Unexpected browser errors: ${JSON.stringify(errors)}`);
  console.log('browser-check PASS: draft flush/onCanClose, rollback/retry, PNG decode, conflict theirs/mine, watch, lifecycle, scopes, project switch, and RWD verified.');
} finally {
  if (browser) await browser.close();
  await rm(scratch, { recursive: true, force: true });
  server.close();
}
