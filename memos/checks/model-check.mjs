import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { promisify } from 'node:util';
import {
  COLLECTION,
  MAX_CONTENT_CHARS,
  buildMemoBody,
  buildTemplateSnippet,
  collectEnabledDates,
  collectTagCounts,
  countTasks,
  extractTags,
  filterAndSortMemos,
  formatBatchMarkdown,
  formatRoute,
  makeAttachmentKey,
  normalizeMemoRecord,
  parseRoute,
  safeFilename,
  toggleTaskLine,
  validateAttachment,
} from '../plugin/memos/model.mjs';
import { parseInline, parseMarkdown, sanitizeUrl } from '../plugin/memos/markdown.mjs';

const exec = promisify(execFile);

function makeRecord(overrides = {}) {
  return {
    record_id: overrides.record_id || 'rec-1',
    collection: COLLECTION,
    scope: overrides.scope || 'project',
    schema: 'v1',
    version: overrides.version ?? 1,
    serial: overrides.serial ?? 1,
    created_by: 'u1',
    created_by_name: overrides.created_by_name || '王小明',
    created_at: overrides.created_at || '2026-12-09T09:00:00.000Z',
    updated_at: overrides.updated_at || '2026-12-09T09:00:00.000Z',
    deleted_at: overrides.deleted_at ?? null,
    body: overrides.body || { content: '預設筆記', tags: [], pinned: false, archived: false, attachments: [] },
  };
}

function runSuite() {
  // 1. Tag extraction aligned with AST (bold/italic/strike included, links/code/headings excluded)
  const sampleMd = [
    '# 這是標題不該變成標籤',
    '現場檢查 #工地/A區 與 **#急件**、*#追蹤*、~~#舊標籤~~、#混凝土-2F 與 #工地/A區 重複',
    '連結 [#連結不該算](https://example.com/page#section-1) 與網址 https://example.com/#anchor 不該算',
    '行內程式碼 `#not-a-tag` 不該算',
    '````sh',
    '```',
    '#fence-not-a-tag',
    '````',
    '~~~~',
    '~~~',
    '#tilde-not-a-tag',
    '~~~~',
    '最後一行 #收尾',
  ].join('\n');
  assert.deepEqual(extractTags(sampleMd), ['工地/A區', '急件', '追蹤', '舊標籤', '混凝土-2F', '收尾']);

  // 2. Task counting and toggling (matches 4-backtick/tilde fence length)
  const taskMd = [
    '````md',
    '```',
    '- [ ] code block fake task',
    '````',
    '- [ ] 第一項待辦 #待辦',
    '- [x] 第二項已完成',
  ].join('\n');
  assert.deepEqual(countTasks(taskMd), { total: 2, done: 1 });
  assert.equal(toggleTaskLine(taskMd, 2), taskMd); // inside 4-backtick block -> unchanged
  const toggled = toggleTaskLine(taskMd, 4);
  assert.deepEqual(countTasks(toggled), { total: 2, done: 2 });
  assert.equal(toggleTaskLine(toggled, 4), taskMd);

  // 3. Body validation & attachments
  assert.throws(() => buildMemoBody({ content: '   ' }), /CONTENT_REQUIRED/);
  assert.throws(() => buildMemoBody({ content: 'x'.repeat(MAX_CONTENT_CHARS + 1) }), /CONTENT_TOO_LONG/);
  assert.throws(() => validateAttachment({ key: 'bad.key', name: 'a.png', mimeType: 'image/png', size: 10 }), /ATTACHMENT_FAILED/);
  const key = makeAttachmentKey('rec-abc', 0, 'deadbeef');
  assert.match(key, /^rec-rec-abc-att-0-deadbeef$/);
  const built = buildMemoBody({
    content: '測試 **#標籤A**',
    pinned: true,
    attachments: [{ key, name: 'photo.jpg', mimeType: 'image/jpeg', size: 2048 }],
    projectKey: 'key-p1',
  });
  assert.deepEqual(built.tags, ['標籤A']);
  assert.equal(built.attachments[0].kind, 'image');
  assert.equal(built.projectKey, 'key-p1');

  // 4. Normalization, filtering, sorting, aggregation
  const items = [
    normalizeMemoRecord(makeRecord({
      record_id: 'r1',
      serial: 1,
      created_at: '2026-12-08T02:00:00.000Z',
      body: { content: '較舊但釘選 #A區', pinned: true, archived: false, attachments: [] },
    })),
    normalizeMemoRecord(makeRecord({
      record_id: 'r2',
      serial: 2,
      created_at: '2026-12-09T03:00:00.000Z',
      body: { content: '- [ ] 最新待辦 #A區 **#急件**', pinned: false, archived: false, attachments: [] },
    })),
    normalizeMemoRecord(makeRecord({
      record_id: 'r2done',
      serial: 5,
      created_at: '2026-12-09T02:00:00.000Z',
      body: { content: '- [x] 全部完成的待辦', pinned: false, archived: false, attachments: [] },
    })),
    normalizeMemoRecord(makeRecord({
      record_id: 'r3',
      serial: 3,
      created_at: '2026-12-07T03:00:00.000Z',
      body: { content: '已封存紀錄 #封存', pinned: true, archived: true, attachments: [] },
    })),
    normalizeMemoRecord(makeRecord({
      record_id: 'r4',
      serial: 4,
      created_at: '2026-12-06T03:00:00.000Z',
      deleted_at: '2026-12-09T04:00:00.000Z',
      body: { content: '回收桶紀錄 #舊', pinned: false, archived: false, attachments: [] },
    })),
  ];

  const active = filterAndSortMemos(items, { view: 'active' });
  assert.deepEqual(active.map((i) => i.record.record_id), ['r1', 'r2', 'r2done']);
  // onlyTasks shows memos with at least one unchecked task (`done < total`) and excludes all-done memos.
  assert.deepEqual(filterAndSortMemos(items, { view: 'active', onlyTasks: true }).map((i) => i.record.record_id), ['r2']);
  assert.deepEqual(filterAndSortMemos(items, { view: 'active', tag: '急件' }).map((i) => i.record.record_id), ['r2']);
  assert.deepEqual(filterAndSortMemos(items, { view: 'active', query: '#2' }).map((i) => i.record.record_id), ['r2']);
  assert.deepEqual(filterAndSortMemos(items, { view: 'archived' }).map((i) => i.record.record_id), ['r3']);
  assert.deepEqual(filterAndSortMemos(items, { view: 'trash' }).map((i) => i.record.record_id), ['r4']);
  assert.deepEqual(collectTagCounts(active), [{ tag: 'A區', count: 2 }, { tag: '急件', count: 1 }]);
  assert.equal(collectEnabledDates(active).length, 2);

  // Project-scoped personal (`scope: 'user'` + `body.projectKey`) isolation
  const userMemos = [
    normalizeMemoRecord(makeRecord({
      record_id: 'u-p1',
      scope: 'user',
      body: { content: 'A 案場個人筆記', pinned: false, archived: false, attachments: [], projectKey: 'key-p1' },
    })),
    normalizeMemoRecord(makeRecord({
      record_id: 'u-p2',
      scope: 'user',
      body: { content: 'B 案場個人筆記', pinned: false, archived: false, attachments: [], projectKey: 'key-p2' },
    })),
  ];
  assert.deepEqual(filterAndSortMemos(userMemos, { view: 'active', projectKey: 'key-p1' }).map((i) => i.record.record_id), ['u-p1']);
  assert.deepEqual(filterAndSortMemos(userMemos, { view: 'active', projectKey: 'key-p2' }).map((i) => i.record.record_id), ['u-p2']);

  // 5. Markdown AST, balanced parentheses links, heading trailing #, and URL sanitization
  assert.equal(sanitizeUrl('javascript:alert(1)'), null);
  assert.equal(sanitizeUrl('data:text/html,<script>'), null);
  assert.equal(sanitizeUrl('https://example.com/a?b=1'), 'https://example.com/a?b=1');
  const wikiTokens = parseInline('[Wiki](https://en.wikipedia.org/wiki/Concrete_(material))');
  assert.equal(wikiTokens.length, 1);
  assert.equal(wikiTokens[0].href, 'https://en.wikipedia.org/wiki/Concrete_(material)');
  assert.equal(parseMarkdown('# C#')[0].tokens[0].text, 'C#');
  assert.equal(parseMarkdown('# C# ##')[0].tokens[0].text, 'C#');

  const ast = parseMarkdown([
    '## 標題 **粗體**',
    '> 引言 `inline`',
    '- [ ] 待辦 [安全](https://example.com) [危險](javascript:alert(1)) #現場',
    '<img src=x onerror=alert(1)>',
  ].join('\n'));
  assert.equal(ast[0].type, 'heading');
  assert.equal(ast[1].type, 'blockquote');
  assert.equal(ast[2].type, 'list');
  assert.equal(ast[2].items[0].task, false);
  const linkTokens = ast[2].items[0].tokens.filter((t) => t.type === 'link');
  assert.equal(linkTokens.length, 1);
  assert.equal(linkTokens[0].href, 'https://example.com/');
  assert.equal(ast[3].type, 'paragraph');

  // 6. Routes (preserving view + tag/memoId), safeFilename & export
  assert.deepEqual(parseRoute('user/archived'), { scope: 'user', view: 'archived', tag: null, memoId: null });
  assert.deepEqual(parseRoute('project/tag/%E5%B7%A5%E5%9C%B0'), { scope: 'project', view: 'active', tag: '工地', memoId: null });
  assert.deepEqual(parseRoute(formatRoute({ scope: 'user', view: 'archived', tag: '工地' })), { scope: 'user', view: 'archived', tag: '工地', memoId: null });
  assert.deepEqual(parseRoute(formatRoute({ scope: 'user', view: 'trash', memoId: 'abc-1' })), { scope: 'user', view: 'trash', tag: null, memoId: 'abc-1' });
  assert.equal(safeFilename('../../etc/passwd'), '_._etc_passwd');
  const exported = formatBatchMarkdown(active, { title: '隨手記', scopeLabel: '案場筆記', projectName: '示範案場' });
  assert.match(exported, /^# 隨手記/);
  assert.match(exported, /#A區/);

  // 7. Construction/AEC composer template snippets
  const fixedDate = new Date(2026, 11, 9);
  const taskTpl = buildTemplateSnippet('task', fixedDate);
  assert.equal(taskTpl.text, '- [ ] ');
  assert.equal(taskTpl.cursorOffset, 6);
  const rfiTpl = buildTemplateSnippet('rfi', fixedDate);
  assert.deepEqual(extractTags(rfiTpl.text), ['RFI']);
  assert.deepEqual(countTasks(rfiTpl.text), { total: 1, done: 0 });
  assert.equal(rfiTpl.text.slice(0, rfiTpl.cursorOffset), '**RFI 釋疑** #RFI\n- 位置／圖號：');
  const contactTpl = buildTemplateSnippet('contact', fixedDate);
  assert.deepEqual(extractTags(contactTpl.text), ['聯絡']);
  assert.deepEqual(countTasks(contactTpl.text), { total: 1, done: 0 });
  const schedTpl = buildTemplateSnippet('schedule', fixedDate);
  assert.match(schedTpl.text, /預計日期：2026\/12\/09/);
  assert.deepEqual(extractTags(schedTpl.text), ['排程']);
  const siteTpl = buildTemplateSnippet('site', fixedDate);
  assert.deepEqual(extractTags(siteTpl.text), ['現場']);
  const tagTpl = buildTemplateSnippet('tag', fixedDate);
  assert.equal(tagTpl.text, '#');
}

runSuite();

// 7. Mutation checks: first confirm unmutated files pass the exact runner script, then assert each mutation fails by AssertionError.
const root = existsSync('/Volumes/Vibe-Temp')
  ? '/Volumes/Vibe-Temp/memos/checks'
  : new URL('../.tmp/checks', import.meta.url).pathname;
await mkdir(root, { recursive: true });
const scratch = await mkdtemp(`${root}/model-mut-`);
const modelSrc = await readFile(new URL('../plugin/memos/model.mjs', import.meta.url), 'utf8');
const mdSrc = await readFile(new URL('../plugin/memos/markdown.mjs', import.meta.url), 'utf8');

const runnerSource = `
  import assert from 'node:assert/strict';
  import * as model from './model.mjs';
  import * as md from './markdown.mjs';
  assert.deepEqual(model.extractTags('# Heading\\n~~~~\\n~~~\\n#fake\\n~~~~\\n**#ok**'), ['ok']);
  const taskMd = '\`\`\`md\\n- [ ] code\\n\`\`\`\\n- [ ] real';
  assert.equal(model.toggleTaskLine(taskMd, 1), taskMd);
  const sorted = model.filterAndSortMemos([
    model.normalizeMemoRecord({ record_id: 'a', created_at: '2026-12-08T00:00:00Z', body: { content: 'p', pinned: true, archived: false, attachments: [] } }),
    model.normalizeMemoRecord({ record_id: 'b', created_at: '2026-12-09T00:00:00Z', body: { content: 'n', pinned: false, archived: false, attachments: [] } }),
  ], { view: 'active' });
  assert.equal(sorted[0].record.record_id, 'a');
  assert.equal(md.sanitizeUrl('javascript:alert(1)'), null);
  assert.equal(model.safeFilename('../../etc/passwd').includes('/'), false);
  assert.equal(model.parseRoute(model.formatRoute({ scope: 'user', view: 'archived', tag: 'work' })).view, 'archived');
`;

const mutations = [
  {
    name: 'isClosingFence-ignores-fence-length',
    file: 'markdown',
    find: 'return trimmed.length >= fenceLen && trimmed === fenceChar.repeat(trimmed.length);',
    replace: 'return trimmed.length >= 3 && trimmed === fenceChar.repeat(trimmed.length);',
  },
  {
    name: 'toggleTaskLine-ignores-fence-guard',
    file: 'model',
    find: "if (targetInFence) return lines.join('\\n');",
    replace: "if (false && targetInFence) return lines.join('\\n');",
  },
  {
    name: 'filterAndSortMemos-ignores-pinned-order',
    file: 'model',
    find: "if (view === 'active' && a.body.pinned !== b.body.pinned) {",
    replace: "if (false && view === 'active' && a.body.pinned !== b.body.pinned) {",
  },
  {
    name: 'sanitizeUrl-allows-javascript-scheme',
    file: 'markdown',
    find: "const ALLOWED_URL_PROTOCOLS = new Set(['http:', 'https:', 'mailto:', 'tel:']);",
    replace: "const ALLOWED_URL_PROTOCOLS = new Set(['http:', 'https:', 'mailto:', 'tel:', 'javascript:']);",
  },
  {
    name: 'safeFilename-allows-traversal',
    file: 'model',
    find: ".replace(/[/\\\\:*?\"<>|\\x00-\\x1f]/g, '_')",
    replace: ".replace(/[:*?\"<>|\\x00-\\x1f]/g, '_')",
  },
  {
    name: 'formatRoute-drops-archived-view',
    file: 'model',
    find: "if (view !== 'active') parts.push(view);",
    replace: "if (false && view !== 'active') parts.push(view);",
  },
];

try {
  // Baseline verification on unmutated copies
  const baseDir = `${scratch}/baseline`;
  await mkdir(baseDir, { recursive: true });
  await writeFile(`${baseDir}/model.mjs`, modelSrc);
  await writeFile(`${baseDir}/markdown.mjs`, mdSrc);
  await writeFile(`${baseDir}/runner.mjs`, runnerSource);
  await exec(process.execPath, [`${baseDir}/runner.mjs`], { timeout: 10000 });

  for (const mut of mutations) {
    const dir = `${scratch}/${mut.name}`;
    await mkdir(dir, { recursive: true });
    let nextModel = modelSrc;
    let nextMd = mdSrc;
    if (mut.file === 'model') {
      assert.ok(nextModel.includes(mut.find), `Mutation target not found in model.mjs: ${mut.name}`);
      nextModel = nextModel.replace(mut.find, mut.replace);
    } else {
      assert.ok(nextMd.includes(mut.find), `Mutation target not found in markdown.mjs: ${mut.name}`);
      nextMd = nextMd.replace(mut.find, mut.replace);
    }
    await writeFile(`${dir}/model.mjs`, nextModel);
    await writeFile(`${dir}/markdown.mjs`, nextMd);
    await writeFile(`${dir}/runner.mjs`, runnerSource);

    let assertionFailed = false;
    try {
      await exec(process.execPath, [`${dir}/runner.mjs`], { timeout: 10000 });
    } catch (err) {
      assertionFailed = /ERR_ASSERTION|AssertionError/.test(String(err.stderr || err.message));
      if (!assertionFailed) throw new Error(`Mutation ${mut.name} failed unexpectedly: ${err.stderr || err.message}`);
    }
    assert.equal(assertionFailed, true, `Mutation ${mut.name} escaped detection!`);
  }
  console.log(`model-check PASS: unit suite + baseline + ${mutations.length}/${mutations.length} assertions triggered by mutations.`);
} finally {
  await rm(scratch, { recursive: true, force: true });
}
