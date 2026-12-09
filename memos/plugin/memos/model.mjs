import { MAX_TAGS, isClosingFence, parseMarkdown } from './markdown.mjs';

export { MAX_TAGS, MAX_TAG_LENGTH } from './markdown.mjs';

export const COLLECTION = 'memos';
export const SCHEMA_VERSION = 'v1';
export const MAX_CONTENT_CHARS = 20000;
export const MAX_ATTACHMENTS = 10;
export const MAX_IMAGE_BYTES = 1024 * 1024;
export const MAX_RAW_IMAGE_BYTES = 5 * 1024 * 1024;
export const MAX_FILE_BYTES = 10 * 1024 * 1024;

const ATTACHMENT_KEY_RE = /^[A-Za-z0-9_-]{1,200}$/;
const TASK_LINE_RE = /^(\s*[-*+]\s+\[)([ xX])(\]\s+.*)$/;
const FENCE_RE = /^\s*(`{3,}|~{3,})/;

function normalizeNewlines(text) {
  return String(text ?? '').replace(/\r\n?/g, '\n');
}

function collectTagsFromTokens(tokens, tags, seen) {
  for (const token of tokens) {
    if (tags.length >= MAX_TAGS) return;
    if (token.type === 'tag') {
      if (!seen.has(token.tag)) {
        seen.add(token.tag);
        tags.push(token.tag);
      }
    } else if (token.children) {
      collectTagsFromTokens(token.children, tags, seen);
    }
  }
}

/**
 * Extract unique `#tag` strings using the same Markdown AST as the renderer so
 * sidebar tag counts and inline clickable tag buttons never diverge.
 * @param {string} content
 * @returns {string[]}
 */
export function extractTags(content) {
  const blocks = parseMarkdown(content);
  const tags = [];
  const seen = new Set();

  for (const block of blocks) {
    if (tags.length >= MAX_TAGS) break;
    if (block.type === 'heading') {
      collectTagsFromTokens(block.tokens, tags, seen);
    } else if (block.type === 'blockquote' || block.type === 'paragraph') {
      for (const lineTokens of block.lines) {
        collectTagsFromTokens(lineTokens, tags, seen);
        if (tags.length >= MAX_TAGS) break;
      }
    } else if (block.type === 'list') {
      for (const item of block.items) {
        collectTagsFromTokens(item.tokens, tags, seen);
        if (tags.length >= MAX_TAGS) break;
      }
    }
  }

  return tags;
}

/**
 * Iterate over lines and invoke callback with fence state matching `parseMarkdown`.
 * @param {string} content
 * @param {(line: string, index: number, inFence: boolean) => void} visitor
 */
export function walkMarkdownLines(content, visitor) {
  const lines = normalizeNewlines(content).split('\n');
  let fenceChar = null;
  let fenceLen = 0;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!fenceChar) {
      const fence = FENCE_RE.exec(line);
      if (fence) {
        fenceChar = fence[1][0];
        fenceLen = fence[1].length;
        visitor(line, i, true);
        continue;
      }
      visitor(line, i, false);
      continue;
    }

    if (isClosingFence(line, fenceChar, fenceLen)) {
      fenceChar = null;
      fenceLen = 0;
    }
    visitor(line, i, true);
  }
}

/**
 * Count total and completed markdown task list items outside fenced code blocks.
 * @param {string} content
 * @returns {{ total: number, done: number }}
 */
export function countTasks(content) {
  let total = 0;
  let done = 0;
  for (const block of parseMarkdown(content)) {
    if (block.type !== 'list' || block.ordered) continue;
    for (const item of block.items) {
      if (item.task === null) continue;
      total++;
      if (item.task) done++;
    }
  }
  return { total, done };
}

/**
 * Toggle `[ ]` <-> `[x]` on the specified 0-based line if it is a valid task item outside code fences.
 * @param {string} content
 * @param {number} lineIndex
 * @returns {string}
 */
export function toggleTaskLine(content, lineIndex) {
  if (!Number.isInteger(lineIndex) || lineIndex < 0) return normalizeNewlines(content);
  const lines = normalizeNewlines(content).split('\n');
  if (lineIndex >= lines.length) return lines.join('\n');

  let targetInFence = false;
  walkMarkdownLines(content, (_line, index, inFence) => {
    if (index === lineIndex) targetInFence = inFence;
  });
  if (targetInFence) return lines.join('\n');

  const match = TASK_LINE_RE.exec(lines[lineIndex]);
  if (!match) return lines.join('\n');

  const nextMark = match[2].toLowerCase() === 'x' ? ' ' : 'x';
  lines[lineIndex] = `${match[1]}${nextMark}${match[3]}`;
  return lines.join('\n');
}

/**
 * Validate and normalize an attachment metadata descriptor.
 * @param {unknown} raw
 * @returns {{ key: string, name: string, mimeType: string, size: number, kind: 'image'|'file' }}
 */
export function validateAttachment(raw) {
  if (!raw || typeof raw !== 'object') throw new Error('ATTACHMENT_FAILED');
  const key = String(raw.key ?? '');
  if (!ATTACHMENT_KEY_RE.test(key)) throw new Error('ATTACHMENT_FAILED');
  const name = String(raw.name ?? '').trim().slice(0, 255) || 'attachment';
  const mimeType = String(raw.mimeType ?? 'application/octet-stream').trim().slice(0, 120) || 'application/octet-stream';
  const size = Number(raw.size);
  if (!Number.isFinite(size) || size <= 0) throw new Error('ATTACHMENT_FAILED');
  const kind = raw.kind === 'image' || mimeType.startsWith('image/') ? 'image' : 'file';
  return { key, name, mimeType, size: Math.round(size), kind };
}

/**
 * Build a deterministic, collision-resistant Studio blob key tied to a record ID.
 * Only allows `[A-Za-z0-9_-]` and stays within the 200-char platform cap.
 * @param {string} recordId
 * @param {number} index
 * @param {string} randomHex
 * @returns {string}
 */
export function makeAttachmentKey(recordId, index, randomHex) {
  const safeId = String(recordId ?? '').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 100) || 'memo';
  const safeIdx = Math.max(0, Math.trunc(Number(index) || 0));
  const safeRand = String(randomHex ?? '').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 24) || '0';
  return `rec-${safeId}-att-${safeIdx}-${safeRand}`.slice(0, 200);
}

/**
 * Validate and construct canonical memo body payload.
 * @param {{ content?: string, pinned?: boolean, archived?: boolean, attachments?: unknown[], projectKey?: string|null }} input
 */
export function buildMemoBody({ content = '', pinned = false, archived = false, attachments = [], projectKey = null }) {
  const normalizedContent = normalizeNewlines(content);
  if (normalizedContent.length > MAX_CONTENT_CHARS) throw new Error('CONTENT_TOO_LONG');
  if (!Array.isArray(attachments)) throw new Error('ATTACHMENT_FAILED');
  if (attachments.length > MAX_ATTACHMENTS) throw new Error('TOO_MANY_ATTACHMENTS');
  const cleanAttachments = attachments.map(validateAttachment);
  if (!normalizedContent.trim() && cleanAttachments.length === 0) throw new Error('CONTENT_REQUIRED');

  const body = {
    content: normalizedContent,
    tags: extractTags(normalizedContent),
    pinned: Boolean(pinned),
    archived: Boolean(archived),
    attachments: cleanAttachments,
  };
  if (typeof projectKey === 'string' && projectKey.trim()) {
    body.projectKey = projectKey.trim();
  }
  return body;
}

/**
 * Convert an ISO timestamp string to local calendar `YYYY-MM-DD`.
 * @param {string | null | undefined} timestamp
 * @returns {string}
 */
export function toLocalDateKey(timestamp) {
  if (!timestamp) return '';
  const date = new Date(timestamp);
  if (Number.isNaN(date.getTime())) return '';
  const year = String(date.getFullYear());
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

/**
 * Normalize a raw Studio5 record into the UI view model at the SDK boundary.
 * @param {Record<string, any>} record
 */
export function normalizeMemoRecord(record) {
  const rawBody = record && typeof record.body === 'object' && record.body ? record.body : {};
  const content = normalizeNewlines(typeof rawBody.content === 'string' ? rawBody.content : '');
  const rawAttachments = Array.isArray(rawBody.attachments) ? rawBody.attachments : [];
  const attachments = [];
  for (const item of rawAttachments) {
    try {
      attachments.push(validateAttachment(item));
    } catch {
      // Skip malformed legacy attachment entries without crashing the memo list.
    }
  }
  const tags = extractTags(content);
  const body = {
    content,
    tags,
    pinned: Boolean(rawBody.pinned),
    archived: Boolean(rawBody.archived),
    attachments,
    projectKey: typeof rawBody.projectKey === 'string' && rawBody.projectKey.trim() ? rawBody.projectKey.trim() : null,
  };
  return {
    record,
    body,
    dateKey: toLocalDateKey(record?.created_at || record?.updated_at),
    tasks: countTasks(content),
    isDeleted: Boolean(record?.deleted_at),
  };
}

function timestampMs(value) {
  if (!value) return 0;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : 0;
}

/**
 * Filter and sort normalized memo items.
 * @param {ReturnType<typeof normalizeMemoRecord>[]} items
 * @param {{ view?: 'active'|'archived'|'trash', query?: string, tag?: string|null, date?: string|null, onlyTasks?: boolean, memoId?: string|null, projectKey?: string|null }} filters
 */
export function filterAndSortMemos(items, filters = {}) {
  const view = filters.view || 'active';
  const query = String(filters.query ?? '').trim().toLowerCase();
  const tag = filters.tag || null;
  const date = filters.date || null;
  const onlyTasks = Boolean(filters.onlyTasks);
  const memoId = filters.memoId || null;
  const projectKey = filters.projectKey || null;

  const filtered = items.filter((item) => {
    if (projectKey && item.record?.scope === 'user' && item.body.projectKey !== projectKey) return false;
    if (view === 'trash') {
      if (!item.isDeleted) return false;
    } else if (view === 'archived') {
      if (item.isDeleted || !item.body.archived) return false;
    } else {
      if (item.isDeleted || item.body.archived) return false;
    }

    if (memoId && item.record?.record_id !== memoId) return false;
    if (tag && !item.body.tags.includes(tag)) return false;
    if (date && item.dateKey !== date) return false;
    if (onlyTasks && item.tasks.total <= item.tasks.done) return false;

    if (query) {
      const serialStr = item.record?.serial != null ? `#${item.record.serial}` : '';
      const haystack = [
        item.body.content,
        item.body.tags.join(' '),
        item.record?.created_by_name || '',
        serialStr,
        ...item.body.attachments.map((att) => att.name),
      ]
        .join('\n')
        .toLowerCase();
      if (!haystack.includes(query)) return false;
    }
    return true;
  });

  filtered.sort((a, b) => {
    if (view === 'active' && a.body.pinned !== b.body.pinned) {
      return a.body.pinned ? -1 : 1;
    }
    const createdDiff = timestampMs(b.record?.created_at) - timestampMs(a.record?.created_at);
    if (createdDiff !== 0) return createdDiff;
    return timestampMs(b.record?.updated_at) - timestampMs(a.record?.updated_at);
  });

  return filtered;
}

/**
 * Aggregate tag frequencies across items in the current view.
 * @param {ReturnType<typeof normalizeMemoRecord>[]} items
 * @returns {Array<{ tag: string, count: number }>}
 */
export function collectTagCounts(items) {
  const counts = new Map();
  for (const item of items) {
    for (const tag of item.body.tags) {
      counts.set(tag, (counts.get(tag) || 0) + 1);
    }
  }
  return Array.from(counts.entries())
    .map(([tag, count]) => ({ tag, count }))
    .sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag, 'zh-Hant'));
}

/**
 * Collect unique sorted `YYYY-MM-DD` date strings present in items.
 * @param {ReturnType<typeof normalizeMemoRecord>[]} items
 * @returns {string[]}
 */
export function collectEnabledDates(items) {
  const dates = new Set();
  for (const item of items) {
    if (item.dateKey) dates.add(item.dateKey);
  }
  return Array.from(dates).sort();
}

/**
 * Sanitize a string for safe download filenames (disallows `/`, `\`, `..`, control chars).
 * @param {string} raw
 * @param {string} [fallback]
 * @returns {string}
 */
export function safeFilename(raw, fallback = 'memo.md') {
  const cleaned = String(raw ?? '')
    .replace(/[/\\:*?"<>|\x00-\x1f]/g, '_')
    .replace(/\.\.+/g, '.')
    .replace(/^\.+/, '')
    .trim();
  if (!cleaned || cleaned === '.' || cleaned === '..') return fallback;
  return cleaned.slice(0, 120);
}

/**
 * Format one memo item as Markdown for export.
 * @param {ReturnType<typeof normalizeMemoRecord>} item
 * @param {{ scopeLabel?: string, projectName?: string }} [meta]
 */
export function formatMemoMarkdown(item, meta = {}) {
  const serial = item.record?.serial != null ? `#${item.record.serial}` : item.record?.record_id || '';
  const author = item.record?.created_by_name || item.record?.created_by || '';
  const created = item.record?.created_at || item.record?.updated_at || '';
  const scopePart = meta.projectName ? `${meta.scopeLabel || ''}（${meta.projectName}）` : meta.scopeLabel || '';
  const lines = [
    `## 筆記 ${serial}`.trim(),
    '',
    `- 範圍：${scopePart || '—'}`,
    `- 建立者：${author || '—'}`,
    `- 時間：${created || '—'}`,
    `- 標籤：${item.body.tags.length ? item.body.tags.map((t) => `#${t}`).join(' ') : '無'}`,
  ];
  if (item.body.attachments.length) {
    lines.push(`- 附件：${item.body.attachments.map((att) => att.name).join('、')}`);
  }
  lines.push('', item.body.content);
  return `${lines.join('\n')}\n`;
}

/**
 * Format multiple memo items into one Markdown document.
 * @param {ReturnType<typeof normalizeMemoRecord>[]} items
 * @param {{ title?: string, scopeLabel?: string, projectName?: string }} [meta]
 */
export function formatBatchMarkdown(items, meta = {}) {
  const header = `# ${meta.title || '隨手記匯出'}`;
  const blocks = items.map((item) => formatMemoMarkdown(item, meta).trimEnd());
  return `${[header, '', ...blocks].join('\n\n---\n\n')}\n`;
}

/**
 * Parse a Studio route `?r=` string into `{ scope, view, tag, memoId }`.
 * Supports `scope[/view][/tag/<tag>|/memo/<id>]`.
 * @param {string | null | undefined} raw
 */
export function parseRoute(raw) {
  const state = { scope: 'project', view: 'active', tag: null, memoId: null };
  if (!raw || typeof raw !== 'string') return state;
  const parts = raw.split('/').filter(Boolean);
  if (!parts.length) return state;

  if (parts[0] === 'user' || parts[0] === 'project') {
    state.scope = parts[0];
  } else {
    return state;
  }

  let idx = 1;
  if (parts[idx] === 'archived' || parts[idx] === 'trash' || parts[idx] === 'active') {
    state.view = parts[idx];
    idx++;
  }

  if (parts[idx] === 'tag' && parts[idx + 1]) {
    try {
      state.tag = decodeURIComponent(parts.slice(idx + 1).join('/'));
    } catch {
      state.tag = null;
    }
  } else if (parts[idx] === 'memo' && parts[idx + 1]) {
    state.memoId = parts[idx + 1];
  }
  return state;
}

/**
 * Serialize navigation state into a Studio route string (`?r=`).
 * @param {{ scope?: 'project'|'user', view?: 'active'|'archived'|'trash', tag?: string|null, memoId?: string|null }} state
 * @returns {string}
 */
export function formatRoute(state) {
  const scope = state?.scope === 'user' ? 'user' : 'project';
  const view = state?.view === 'archived' || state?.view === 'trash' ? state.view : 'active';
  const parts = [scope];
  if (view !== 'active') parts.push(view);
  if (state?.memoId) {
    parts.push('memo', state.memoId);
  } else if (state?.tag) {
    parts.push('tag', encodeURIComponent(state.tag));
  }
  if (parts.length === 1 && scope === 'project') return '';
  return parts.join('/');
}

/**
 * Format a human-readable date/time label in zh-Hant locale.
 * @param {string | null | undefined} timestamp
 */
export function formatTimestamp(timestamp) {
  if (!timestamp) return '';
  const date = new Date(timestamp);
  if (Number.isNaN(date.getTime())) return '';
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  const hh = String(date.getHours()).padStart(2, '0');
  const mm = String(date.getMinutes()).padStart(2, '0');
  return `${y}/${m}/${d} ${hh}:${mm}`;
}

/**
 * Build a construction/AEC field memo template snippet with initial cursor offset.
 * @param {'task'|'rfi'|'contact'|'schedule'|'site'|'tag'} kind
 * @param {Date} [date]
 * @returns {{ text: string, cursorOffset: number, block: boolean }}
 */
export function buildTemplateSnippet(kind, date = new Date()) {
  const y = String(date.getFullYear());
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  const today = `${y}/${m}/${d}`;

  switch (kind) {
    case 'task':
      return { text: '- [ ] ', cursorOffset: 6, block: false };
    case 'rfi': {
      const header = '**RFI 釋疑** #RFI\n- 位置／圖號：';
      return {
        text: `${header}\n- 問題說明：\n- 詢問對象：\n- [ ] 待回覆確認`,
        cursorOffset: header.length,
        block: true,
      };
    }
    case 'contact': {
      const header = '**聯絡紀錄** #聯絡\n- 對象／單位：';
      return {
        text: `${header}\n- 通話／口頭重點：\n- [ ] 後續追蹤：`,
        cursorOffset: header.length,
        block: true,
      };
    }
    case 'schedule': {
      const header = `**排程提醒** #排程\n- 預計日期：${today}\n- 工項／廠商：`;
      return {
        text: `${header}\n- [ ] 前置確認（圖面／材料／動線）`,
        cursorOffset: header.length,
        block: true,
      };
    }
    case 'site': {
      const header = '**現場快記** #現場\n- 樓層／位置：';
      return {
        text: `${header}\n- 現況說明：\n- [ ] 需通知廠商處理`,
        cursorOffset: header.length,
        block: true,
      };
    }
    case 'tag':
      return { text: '#', cursorOffset: 1, block: false };
    default:
      return { text: '', cursorOffset: 0, block: false };
  }
}

/**
 * Format byte count for display.
 * @param {number} bytes
 */
export function formatBytes(bytes) {
  const size = Number(bytes) || 0;
  if (size < 1024) return `${size} B`;
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KB`;
  return `${(size / (1024 * 1024)).toFixed(1)} MB`;
}
