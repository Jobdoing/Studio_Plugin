import {
  COLLECTION,
  MAX_ATTACHMENTS,
  MAX_CONTENT_CHARS,
  MAX_FILE_BYTES,
  MAX_IMAGE_BYTES,
  MAX_RAW_IMAGE_BYTES,
  SCHEMA_VERSION,
  buildMemoBody,
  buildTemplateSnippet,
  collectEnabledDates,
  collectTagCounts,
  filterAndSortMemos,
  formatBatchMarkdown,
  formatBytes,
  formatMemoMarkdown,
  formatRoute,
  formatTimestamp,
  makeAttachmentKey,
  normalizeMemoRecord,
  parseRoute,
  safeFilename,
  toggleTaskLine,
} from './model.mjs';
import { renderMarkdown } from './markdown.mjs';

const sdk = window.studio;
const $ = (id) => document.getElementById(id);

const copyRes = await fetch('./content.zh-Hant.json');
if (!copyRes.ok) throw new Error('COPY_UNAVAILABLE');
const copy = await copyRes.json();

for (const el of document.querySelectorAll('[data-copy]')) {
  const key = el.dataset.copy;
  if (key && copy[key] != null) el.textContent = copy[key];
}
document.title = copy.title;
$('composer-input').placeholder = copy.composerPlaceholder;
$('search-input').placeholder = copy.searchPlaceholder;

const MAX_CONCURRENT_BLOBS = 3;
const CONFLICT_ERROR_CODES = new Set(['VERSION_CONFLICT', 'LEASE_HELD', 'PUBLISHED']);

const state = {
  me: null,
  project: null,
  scope: 'project',
  view: 'active',
  query: '',
  tag: null,
  date: null,
  onlyTasks: false,
  memoId: null,
  items: [],
  editingId: null,
  editingRecord: null,
  editText: '',
  editExistingAttachments: [],
  editNewFiles: [],
  pendingFiles: [],
  busy: false,
  epoch: 0,
  loadSeq: 0,
  needsRefresh: false,
  stopWatch: null,
  draftTimer: null,
  draftDirty: false,
  activeDraftKey: null,
  calendar: null,
  calendarMonth: currentYearMonth(),
  activeDialogAttachment: null,
};

// NOTE(ceiling): studio.blob is plugin-wide rather than project-scoped at platform level;
// loaded object URLs remain cached for this page session until explicitly revoked or unloaded.
const blobUrlCache = new Map();
const blobRawInFlight = new Map();
const blobUrlInFlight = new Map();
const blobQueue = [];
let activeBlobLoads = 0;

function currentYearMonth() {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
}

function createEl(tag, text, className) {
  const node = document.createElement(tag);
  if (text != null) node.textContent = text;
  if (className) node.className = className;
  return node;
}

function setStatus(message, tone = 'info') {
  const banner = $('status');
  if (!message) {
    banner.hidden = true;
    banner.textContent = '';
    delete banner.dataset.status;
    return;
  }
  banner.textContent = message;
  banner.dataset.status = tone;
  banner.hidden = false;
}

function reportError(error) {
  const code = error?.message || 'UNKNOWN_ERROR';
  const msg = copy.errors?.[code] || copy.error;
  setStatus(msg, 'danger');
}

function isProjectReadOnly() {
  return state.scope === 'project' && state.me?.access === 'company';
}

function canWriteScope() {
  if (!state.project?.project_handle) return false;
  return state.scope === 'user' || !isProjectReadOnly();
}

function activeProjectDisplayName() {
  if (!state.project) return copy.projectUnselected;
  if (state.project.customer?.name) {
    return `${state.project.customer.name} › ${state.project.name}`;
  }
  return state.project.name || state.project.project_key || '';
}

function currentScopeOptions() {
  if (!state.project?.project_handle) return null;
  if (state.scope === 'project') {
    return { scope: 'project', project_handle: state.project.project_handle };
  }
  return { scope: 'user' };
}

function currentDraftKey() {
  if (!state.project?.project_key) return null;
  const kind = state.scope === 'user' ? 'private' : 'public';
  return `composer:${kind}:${state.project.project_key}`;
}

function randomHex() {
  if (globalThis.crypto?.getRandomValues) {
    const bytes = new Uint8Array(6);
    globalThis.crypto.getRandomValues(bytes);
    return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  }
  return Math.random().toString(16).slice(2, 14);
}

function pumpBlobQueue() {
  while (activeBlobLoads < MAX_CONCURRENT_BLOBS && blobQueue.length > 0) {
    const job = blobQueue.shift();
    activeBlobLoads++;
    Promise.resolve()
      .then(() => sdk.blob.get(job.key))
      .then((blob) => {
        if (!blob) throw new Error('NOT_FOUND');
        job.resolve(blob);
      })
      .catch((err) => job.reject(err))
      .finally(() => {
        activeBlobLoads--;
        blobRawInFlight.delete(job.key);
        pumpBlobQueue();
      });
  }
}

/**
 * Shared bounded-concurrency (`<= MAX_CONCURRENT_BLOBS`) loader for all `studio.blob.get` calls
 * (thumbnails, lightbox, and file downloads).
 */
function loadBlob(key) {
  if (blobRawInFlight.has(key)) return blobRawInFlight.get(key);
  const promise = new Promise((resolve, reject) => {
    blobQueue.push({ key, resolve, reject });
    pumpBlobQueue();
  });
  blobRawInFlight.set(key, promise);
  return promise;
}

function loadBlobObjectUrl(key) {
  if (blobUrlCache.has(key)) return Promise.resolve(blobUrlCache.get(key));
  if (blobUrlInFlight.has(key)) return blobUrlInFlight.get(key);
  const promise = loadBlob(key)
    .then((blob) => {
      if (blobUrlCache.has(key)) return blobUrlCache.get(key);
      const url = URL.createObjectURL(blob);
      blobUrlCache.set(key, url);
      return url;
    })
    .finally(() => {
      blobUrlInFlight.delete(key);
    });
  blobUrlInFlight.set(key, promise);
  return promise;
}

function revokeCachedBlobUrl(key) {
  const cachedUrl = blobUrlCache.get(key);
  if (cachedUrl) {
    URL.revokeObjectURL(cachedUrl);
    blobUrlCache.delete(key);
  }
}

function validateCandidateFiles(existingCount, fileList) {
  const files = Array.from(fileList || []);
  if (existingCount + files.length > MAX_ATTACHMENTS) {
    throw new Error('TOO_MANY_ATTACHMENTS');
  }
  for (const file of files) {
    const isImage = file.type.startsWith('image/');
    const maxBytes = isImage ? MAX_RAW_IMAGE_BYTES : MAX_FILE_BYTES;
    if (file.size <= 0 || file.size > maxBytes) {
      throw new Error('FILE_TOO_LARGE');
    }
  }
  return files;
}

async function prepareUploadBlob(file) {
  const isCompressibleImage = /^image\/(jpeg|png|webp)$/i.test(file.type);
  if (!isCompressibleImage) {
    return {
      blob: file,
      mimeType: file.type || 'application/octet-stream',
      kind: file.type.startsWith('image/') ? 'image' : 'file',
    };
  }
  try {
    if (typeof sdk?.photo?.compress === 'function') {
      const res = await sdk.photo.compress(file, { maxBytes: MAX_IMAGE_BYTES, maxEdge: 1600 });
      if (res?.blob) {
        if (res.over_limit && res.blob.size > MAX_RAW_IMAGE_BYTES) {
          throw new Error('FILE_TOO_LARGE');
        }
        return { blob: res.blob, mimeType: res.blob.type || 'image/jpeg', kind: 'image' };
      }
    }
    if (typeof sdk?.image?.compress === 'function') {
      const compressed = await sdk.image.compress(file, { maxEdge: 1600 });
      if (compressed) {
        if (compressed.size > MAX_RAW_IMAGE_BYTES) throw new Error('FILE_TOO_LARGE');
        return { blob: compressed, mimeType: compressed.type || 'image/jpeg', kind: 'image' };
      }
    }
  } catch (err) {
    if (err?.message === 'FILE_TOO_LARGE') throw err;
    // Fall back to original image if compression helper rejects for an unsupported subtype.
  }
  if (file.size > MAX_RAW_IMAGE_BYTES) throw new Error('FILE_TOO_LARGE');
  return { blob: file, mimeType: file.type || 'image/jpeg', kind: 'image' };
}

async function uploadAttachmentsForRecord(recordId, startIndex, files) {
  const uploaded = [];
  try {
    for (let i = 0; i < files.length; i++) {
      const file = files[i];
      const prepared = await prepareUploadBlob(file);
      const key = makeAttachmentKey(recordId, startIndex + i, randomHex());
      await sdk.blob.put(key, prepared.blob, { contentType: prepared.mimeType });
      uploaded.push({
        key,
        name: file.name || `attachment-${startIndex + i + 1}`,
        mimeType: prepared.mimeType,
        size: prepared.blob.size || file.size,
        kind: prepared.kind,
      });
    }
    return uploaded;
  } catch (err) {
    await Promise.allSettled(uploaded.map((att) => sdk.blob.remove(att.key)));
    throw err;
  }
}

function syncRoute() {
  // NOTE(ceiling): Studio5 App.tsx passes live window.location.search as `search` prop to
  // AppBlockView, whose useEffect([id, basePath, search, ...]) tears down and remounts the
  // iframe whenever a subsequent host re-render (e.g. dirty(true) or notify()) observes a
  // changed `?r=`. Keep initial `?r=` parsing and `onRoute` handling active, and avoid
  // mutating `?r=` mid-session until the host stops keying iframe registration on `?r=`.
}

function updateDirtyFlag() {
  const hasComposer = $('composer-input').value.trim().length > 0 || state.pendingFiles.length > 0;
  state.draftDirty = hasComposer;
  sdk?.dirty?.(hasComposer);
}

async function flushDraftFor(key, content, files, { updateIndicator = true } = {}) {
  if (!key || typeof sdk?.draft?.save !== 'function') return true;
  if (!content.trim() && files.length === 0) {
    await sdk.draft.clear(key).catch(() => {});
    if (updateIndicator) $('draft-indicator').textContent = '';
    return true;
  }
  try {
    await sdk.draft.save(key, { content, files });
    if (updateIndicator) $('draft-indicator').textContent = copy.draftSaved;
    return true;
  } catch (err) {
    reportError(err);
    return false;
  }
}

async function flushDraftNow() {
  clearTimeout(state.draftTimer);
  state.draftTimer = null;
  return flushDraftFor(state.activeDraftKey || currentDraftKey(), $('composer-input').value, state.pendingFiles);
}

function scheduleDraftSave() {
  updateDirtyFlag();
  updateComposerControls();
  clearTimeout(state.draftTimer);
  const targetKey = state.activeDraftKey || currentDraftKey();
  const contentSnapshot = $('composer-input').value;
  const filesSnapshot = state.pendingFiles.slice();
  state.draftTimer = setTimeout(() => {
    state.draftTimer = null;
    void flushDraftFor(targetKey, contentSnapshot, filesSnapshot, {
      updateIndicator: targetKey === currentDraftKey(),
    });
  }, 350);
}

async function restoreDraftForScope(token = state.epoch) {
  clearTimeout(state.draftTimer);
  state.draftTimer = null;
  const key = currentDraftKey();
  state.activeDraftKey = key;
  $('composer-input').value = '';
  state.pendingFiles = [];
  $('draft-indicator').textContent = '';
  if (!key || typeof sdk?.draft?.load !== 'function') {
    updateDirtyFlag();
    renderPendingAttachments();
    updateComposerControls();
    return;
  }
  try {
    const saved = await sdk.draft.load(key);
    if (token !== state.epoch) return;
    if (saved && typeof saved === 'object') {
      if (typeof saved.content === 'string') $('composer-input').value = saved.content;
      if (Array.isArray(saved.files)) state.pendingFiles = saved.files;
      if ($('composer-input').value.trim() || state.pendingFiles.length) {
        $('draft-indicator').textContent = copy.draftSaved;
      }
    }
  } catch {
    // Ignore draft load failure so composer stays usable.
  }
  updateDirtyFlag();
  renderPendingAttachments();
  updateComposerControls();
}

function updateComposerControls() {
  const input = $('composer-input');
  const writable = canWriteScope() && !state.busy && state.view === 'active';
  input.disabled = !writable;
  $('composer-files').disabled = !writable;
  $('insert-task').disabled = !writable;
  $('insert-rfi').disabled = !writable;
  $('insert-contact').disabled = !writable;
  $('insert-schedule').disabled = !writable;
  $('insert-site').disabled = !writable;
  $('insert-tag').disabled = !writable;
  $('clear-draft').disabled = !writable || (!input.value.trim() && state.pendingFiles.length === 0);
  $('submit-memo').disabled = !writable || (!input.value.trim() && state.pendingFiles.length === 0);
  $('char-count').textContent = `${input.value.length} / ${MAX_CONTENT_CHARS}`;
}

function renderPendingAttachments() {
  const host = $('composer-attachments');
  host.replaceChildren();
  if (!state.pendingFiles.length) {
    host.hidden = true;
    return;
  }
  host.hidden = false;
  state.pendingFiles.forEach((file, index) => {
    const chip = createEl('span', null, 'pending-chip');
    chip.append(createEl('span', `${file.name} (${formatBytes(file.size)})`, 'pending-chip-name'));
    const removeBtn = createEl('button', '×', 'pending-chip-remove');
    removeBtn.type = 'button';
    removeBtn.setAttribute('aria-label', copy.removeAttachment);
    removeBtn.addEventListener('click', () => {
      state.pendingFiles.splice(index, 1);
      renderPendingAttachments();
      scheduleDraftSave();
    });
    chip.append(removeBtn);
    host.append(chip);
  });
}

function updateNavigationChrome() {
  $('project-badge').textContent = activeProjectDisplayName();

  $('scope-project').setAttribute('aria-selected', String(state.scope === 'project'));
  $('scope-user').setAttribute('aria-selected', String(state.scope === 'user'));
  $('view-active').setAttribute('aria-selected', String(state.view === 'active'));
  $('view-archived').setAttribute('aria-selected', String(state.view === 'archived'));
  $('view-trash').setAttribute('aria-selected', String(state.view === 'trash'));

  const guard = $('project-guard');
  if (!state.project?.project_handle) {
    guard.textContent = copy.projectGuard;
    guard.hidden = false;
  } else if (isProjectReadOnly()) {
    guard.textContent = copy.readOnlyNotice;
    guard.hidden = false;
  } else {
    guard.hidden = true;
    guard.textContent = '';
  }

  const visHint = $('visibility-hint');
  if (state.scope === 'user') {
    visHint.textContent = copy.visibilityPrivate;
    visHint.dataset.visibility = 'private';
    $('submit-memo').textContent = copy.submitMemoPrivate;
  } else {
    visHint.textContent = copy.visibilityPublic;
    visHint.dataset.visibility = 'public';
    $('submit-memo').textContent = copy.submitMemoPublic;
  }

  $('composer-section').hidden = state.view !== 'active';
  $('filter-tasks').setAttribute('aria-pressed', String(state.onlyTasks));
  updateComposerControls();
}

function activeProjectKeyFilter() {
  return state.scope === 'user' ? state.project?.project_key || null : null;
}

function viewPoolItems() {
  return filterAndSortMemos(state.items, { view: state.view, projectKey: activeProjectKeyFilter() });
}

function visibleItems() {
  return filterAndSortMemos(state.items, {
    view: state.view,
    query: state.query,
    tag: state.tag,
    date: state.date,
    onlyTasks: state.onlyTasks,
    memoId: state.memoId,
    projectKey: activeProjectKeyFilter(),
  });
}

function renderSidebar() {
  const pool = viewPoolItems();
  let totalTasks = 0;
  let doneTasks = 0;
  for (const item of pool) {
    totalTasks += item.tasks.total;
    doneTasks += item.tasks.done;
  }
  const tagCounts = collectTagCounts(pool);

  $('stat-memos').textContent = String(pool.length);
  $('stat-tasks').textContent = `${doneTasks}/${totalTasks}`;
  $('stat-tags').textContent = String(tagCounts.length);

  const enabledDates = collectEnabledDates(pool);
  $('clear-date').hidden = !state.date;
  if (typeof sdk?.kit?.calendar === 'function') {
    if (!state.calendar) {
      state.calendar = sdk.kit.calendar($('calendar-host'), {
        month: state.calendarMonth,
        enabledDates,
        selected: state.date,
        onSelect: (picked) => {
          state.date = state.date === picked ? null : picked;
          state.memoId = null;
          renderAll();
        },
        onMonthChange: (month) => {
          state.calendarMonth = month;
        },
      });
    } else {
      state.calendar.setEnabled(enabledDates);
      state.calendar.setSelected(state.date || null);
    }
  }

  const tagHost = $('tag-list');
  tagHost.replaceChildren();
  if (!tagCounts.length) {
    tagHost.append(createEl('p', copy.noTags, 'muted'));
    return;
  }
  for (const entry of tagCounts) {
    const btn = createEl('button', `#${entry.tag} (${entry.count})`, 'kit-chip');
    btn.type = 'button';
    btn.setAttribute('aria-pressed', String(state.tag === entry.tag));
    btn.addEventListener('click', () => {
      state.tag = state.tag === entry.tag ? null : entry.tag;
      state.memoId = null;
      syncRoute();
      renderAll();
    });
    tagHost.append(btn);
  }
}

function renderActiveFilters() {
  const container = $('active-filters');
  container.replaceChildren();
  const chips = [];

  if (state.tag) {
    chips.push({
      label: `${copy.filterTagPrefix}#${state.tag} ×`,
      clear: () => {
        state.tag = null;
        syncRoute();
      },
    });
  }
  if (state.date) {
    chips.push({
      label: `${copy.filterDatePrefix}${state.date} ×`,
      clear: () => {
        state.date = null;
      },
    });
  }
  if (state.memoId) {
    chips.push({
      label: `${copy.filterMemoPrefix}${state.memoId.slice(0, 8)} ×`,
      clear: () => {
        state.memoId = null;
        syncRoute();
      },
    });
  }

  const hasAny = chips.length > 0 || Boolean(state.query.trim()) || state.onlyTasks;
  $('clear-filters').hidden = !hasAny;

  if (!chips.length) {
    container.hidden = true;
    return;
  }
  container.hidden = false;
  for (const item of chips) {
    const btn = createEl('button', item.label, 'kit-chip');
    btn.type = 'button';
    btn.setAttribute('aria-pressed', 'true');
    btn.addEventListener('click', () => {
      item.clear();
      renderAll();
    });
    container.append(btn);
  }
}

function openImageLightbox(attachment) {
  const dialog = $('image-dialog');
  const img = $('dialog-image');
  $('dialog-image-title').textContent = attachment.name;
  img.alt = attachment.name;
  img.removeAttribute('src');
  state.activeDialogAttachment = attachment;
  if (typeof dialog.showModal === 'function') dialog.showModal();
  else dialog.setAttribute('open', '');

  void loadBlobObjectUrl(attachment.key)
    .then((url) => {
      if (state.activeDialogAttachment?.key === attachment.key) img.src = url;
    })
    .catch((err) => reportError(err));
}

function closeImageLightbox() {
  const dialog = $('image-dialog');
  state.activeDialogAttachment = null;
  $('dialog-image').removeAttribute('src');
  if (typeof dialog.close === 'function' && dialog.open) dialog.close();
  else dialog.removeAttribute('open');
}

async function downloadAttachment(attachment) {
  try {
    const blob = await loadBlob(attachment.key);
    await sdk.download(safeFilename(attachment.name, 'attachment'), blob, attachment.mimeType);
  } catch (err) {
    reportError(err);
  }
}

function renderCardAttachments(item) {
  const attachments = item.body.attachments;
  if (!attachments.length) return null;

  const wrapper = createEl('div', null, 'memo-attachments');
  const images = attachments.filter((att) => att.kind === 'image');
  const files = attachments.filter((att) => att.kind !== 'image');

  if (images.length) {
    const grid = createEl('div', null, 'attachment-images');
    for (const att of images) {
      const btn = createEl('button', null, 'attachment-image-btn');
      btn.type = 'button';
      btn.setAttribute('aria-label', `${copy.openImage}：${att.name}`);
      const img = createEl('img', null, 'attachment-thumb');
      img.alt = att.name;
      btn.append(img);
      btn.addEventListener('click', () => openImageLightbox(att));
      grid.append(btn);

      void loadBlobObjectUrl(att.key)
        .then((url) => {
          img.src = url;
        })
        .catch(() => {
          btn.textContent = `${att.name}（${copy.attachmentLoadFailed}）`;
        });
    }
    wrapper.append(grid);
  }

  if (files.length) {
    const list = createEl('div', null, 'attachment-files');
    for (const att of files) {
      const btn = createEl('button', `${att.name} (${formatBytes(att.size)})`, 'attachment-file-btn');
      btn.type = 'button';
      btn.addEventListener('click', () => void downloadAttachment(att));
      list.append(btn);
    }
    wrapper.append(list);
  }

  return wrapper;
}

function upsertLocalRecord(record) {
  if (!record?.record_id) return;
  const idx = state.items.findIndex((item) => item.record.record_id === record.record_id);
  const normalized = normalizeMemoRecord(record);
  if (idx >= 0) state.items[idx] = normalized;
  else state.items.unshift(normalized);
}

/**
 * Update a memo record with Studio5 standard optimistic conflict handling (`resolveConflict`).
 * Returns explicit resolution status `{ status: 'ok'|'mine'|'theirs'|'later', record }` so callers
 * can safely decide attachment retention, composer reset, and status messaging.
 */
async function updateMemoRecord(record, nextBody, label) {
  const token = state.epoch;
  try {
    const updated = await sdk.records.update(COLLECTION, record.record_id, {
      version: record.version,
      schema: SCHEMA_VERSION,
      body: nextBody,
      label,
    });
    if (token === state.epoch) upsertLocalRecord(updated);
    return { status: 'ok', record: updated };
  } catch (err) {
    if (!CONFLICT_ERROR_CODES.has(err?.message)) throw err;
    const resolution = await sdk.sync.resolveConflict(err, {
      mine: nextBody,
      schema: SCHEMA_VERSION,
      label,
    });
    if (resolution?.choice === 'later') {
      if (token === state.epoch) setStatus(copy.statusConflictDeferred, 'warning');
      return { status: 'later', record: null };
    }
    if (token === state.epoch) {
      if (resolution?.record) upsertLocalRecord(resolution.record);
      setStatus(copy.statusConflictResolved, 'info');
    }
    return {
      status: resolution?.choice === 'theirs' ? 'theirs' : 'mine',
      record: resolution?.record || null,
    };
  }
}

/**
 * Soft-delete a memo record with Studio5 `resolveConflict` handling.
 * If the user picks `'mine'` on a remove conflict, re-executes `records.remove` with the
 * resolved version so newer content is not written over and the memo is actually trashed.
 */
async function trashMemoRecord(record, { silent = false } = {}) {
  const token = state.epoch;
  const label = `#${record.serial || ''}`;
  try {
    const removed = await sdk.records.remove(COLLECTION, record.record_id, { version: record.version });
    if (token === state.epoch) upsertLocalRecord(removed);
    return { status: 'ok', record: removed };
  } catch (err) {
    if (!CONFLICT_ERROR_CODES.has(err?.message)) throw err;
    // Preserve remote text on remove-conflict so choosing "mine" advances version before soft-deleting.
    const latestBody = err?.current?.body && typeof err.current.body === 'object' ? err.current.body : record.body;
    const resolution = await sdk.sync.resolveConflict(err, {
      mine: latestBody,
      schema: SCHEMA_VERSION,
      label,
    });
    if (resolution?.choice === 'mine' && resolution?.record) {
      const removed = await sdk.records.remove(COLLECTION, record.record_id, { version: resolution.record.version });
      if (token === state.epoch) {
        upsertLocalRecord(removed);
        if (!silent) setStatus(copy.statusTrashed, 'success');
      }
      return { status: 'mine', record: removed };
    }
    if (token === state.epoch) {
      if (resolution?.record) upsertLocalRecord(resolution.record);
      if (!silent) {
        setStatus(resolution?.choice === 'later' ? copy.statusConflictDeferred : copy.statusConflictResolved, 'warning');
      }
    }
    return { status: resolution?.choice === 'theirs' ? 'theirs' : 'later', record: resolution?.record || null };
  }
}

function flushPendingRefreshIfIdle() {
  if (state.needsRefresh && !state.editingId && !state.busy) {
    state.needsRefresh = false;
    void loadRecords(state.epoch, { quiet: true });
  }
}

async function startEditing(item) {
  if (!canWriteScope() || state.busy) return;
  const token = state.epoch;
  try {
    state.busy = true;
    renderAll();
    let loaded = await sdk.records.get(COLLECTION, item.record.record_id);
    if (token !== state.epoch) return;
    if (!loaded) throw new Error('NOT_FOUND');

    if (typeof sdk?.sync?.savedConflict === 'function') {
      const pendingConflict = await sdk.sync.savedConflict(COLLECTION, item.record.record_id);
      if (token !== state.epoch) return;
      if (pendingConflict) {
        const res = await sdk.sync.resumeConflict(COLLECTION, item.record.record_id, { current: loaded });
        if (token !== state.epoch) return;
        if (res?.choice === 'later') {
          setStatus(copy.statusConflictDeferred, 'warning');
          return;
        }
        if (res?.record) loaded = res.record;
      }
    }

    upsertLocalRecord(loaded);
    const normalized = normalizeMemoRecord(loaded);
    state.editingId = loaded.record_id;
    state.editingRecord = loaded;
    state.editText = normalized.body.content;
    state.editExistingAttachments = normalized.body.attachments.map((att) => ({ ...att }));
    state.editNewFiles = [];
  } catch (err) {
    reportError(err);
  } finally {
    state.busy = false;
    renderAll();
    flushPendingRefreshIfIdle();
  }
}

async function saveEditing(item) {
  if (!canWriteScope() || state.busy) return;
  const token = state.epoch;
  const editingRecord = state.editingRecord?.record_id === item.record.record_id ? state.editingRecord : item.record;
  let uploaded = [];
  try {
    state.busy = true;
    renderAll();
    const totalCount = state.editExistingAttachments.length + state.editNewFiles.length;
    if (totalCount > MAX_ATTACHMENTS) throw new Error('TOO_MANY_ATTACHMENTS');
    if (!state.editText.trim() && totalCount === 0) throw new Error('CONTENT_REQUIRED');

    if (state.editNewFiles.length) {
      uploaded = await uploadAttachmentsForRecord(
        editingRecord.record_id,
        editingRecord.body?.attachments?.length || item.body.attachments.length,
        state.editNewFiles,
      );
    }

    const nextAttachments = [...state.editExistingAttachments, ...uploaded];
    const nextBody = buildMemoBody({
      content: state.editText,
      pinned: item.body.pinned,
      archived: item.body.archived,
      attachments: nextAttachments,
      projectKey: editingRecord.scope === 'user' ? (item.body.projectKey || state.project?.project_key || null) : null,
    });

    const res = await updateMemoRecord(editingRecord, nextBody, `#${editingRecord.serial || ''}`);

    if (res.status === 'theirs') {
      if (uploaded.length) await Promise.allSettled(uploaded.map((att) => sdk.blob.remove(att.key)));
      if (token === state.epoch) {
        state.editingId = null;
        state.editingRecord = null;
        state.editText = '';
        state.editExistingAttachments = [];
        state.editNewFiles = [];
      }
      return;
    }

    if (res.status === 'later') {
      // Keep uploaded blobs because Studio sync queued `mine` referencing these keys.
      if (token === state.epoch) {
        state.editingId = null;
        state.editingRecord = null;
        state.editText = '';
        state.editExistingAttachments = [];
        state.editNewFiles = [];
      }
      return;
    }

    const finalAttachments = Array.isArray(res.record?.body?.attachments) ? res.record.body.attachments : nextAttachments;
    const retainedKeys = new Set(finalAttachments.map((att) => att.key));
    const prevAttachments = Array.isArray(editingRecord.body?.attachments) ? editingRecord.body.attachments : item.body.attachments;
    const keysToDelete = prevAttachments.map((att) => att.key).filter((k) => !retainedKeys.has(k));

    for (const key of keysToDelete) {
      revokeCachedBlobUrl(key);
      await sdk.blob.remove(key).catch(() => {});
    }

    if (token === state.epoch) {
      state.editingId = null;
      state.editingRecord = null;
      state.editText = '';
      state.editExistingAttachments = [];
      state.editNewFiles = [];
      if (res.status === 'ok') setStatus(copy.statusUpdated, 'success');
    }
  } catch (err) {
    if (uploaded.length) {
      await Promise.allSettled(uploaded.map((att) => sdk.blob.remove(att.key)));
    }
    if (token === state.epoch) reportError(err);
  } finally {
    state.busy = false;
    renderAll();
    flushPendingRefreshIfIdle();
  }
}

function renderEditPanel(item) {
  const panel = createEl('div', null, 'edit-panel');
  const field = createEl('div', null, 'kit-field');
  const label = createEl('label', copy.editLabel, 'kit-sr-only');
  const areaId = `edit-area-${item.record.record_id}`;
  label.htmlFor = areaId;
  const textarea = createEl('textarea');
  textarea.id = areaId;
  textarea.maxLength = MAX_CONTENT_CHARS;
  textarea.value = state.editText;
  textarea.rows = Math.max(4, Math.min(12, state.editText.split('\n').length + 1));
  textarea.addEventListener('input', () => {
    state.editText = textarea.value;
  });
  field.append(label, textarea);
  panel.append(field);

  if (state.editExistingAttachments.length || state.editNewFiles.length) {
    const chips = createEl('div', null, 'pending-attachments');
    state.editExistingAttachments.forEach((att, idx) => {
      const chip = createEl('span', null, 'pending-chip');
      chip.append(createEl('span', att.name, 'pending-chip-name'));
      const rmBtn = createEl('button', '×', 'pending-chip-remove');
      rmBtn.type = 'button';
      rmBtn.setAttribute('aria-label', copy.removeAttachment);
      rmBtn.addEventListener('click', () => {
        state.editExistingAttachments.splice(idx, 1);
        renderMemoList();
      });
      chip.append(rmBtn);
      chips.append(chip);
    });
    state.editNewFiles.forEach((file, idx) => {
      const chip = createEl('span', null, 'pending-chip');
      chip.append(createEl('span', `${file.name} (${formatBytes(file.size)})`, 'pending-chip-name'));
      const rmBtn = createEl('button', '×', 'pending-chip-remove');
      rmBtn.type = 'button';
      rmBtn.setAttribute('aria-label', copy.removeAttachment);
      rmBtn.addEventListener('click', () => {
        state.editNewFiles.splice(idx, 1);
        renderMemoList();
      });
      chip.append(rmBtn);
      chips.append(chip);
    });
    panel.append(chips);
  }

  const fileRow = createEl('div', null, 'kit-file-row');
  const fileInputId = `edit-files-${item.record.record_id}`;
  const fileLabel = createEl('label', copy.addFiles, 'kit-button kit-button--secondary kit-file-row-button');
  fileLabel.htmlFor = fileInputId;
  const fileInput = createEl('input', null, 'kit-sr-only');
  fileInput.id = fileInputId;
  fileInput.type = 'file';
  fileInput.multiple = true;
  fileInput.addEventListener('change', () => {
    try {
      const existing = state.editExistingAttachments.length + state.editNewFiles.length;
      const valid = validateCandidateFiles(existing, fileInput.files);
      state.editNewFiles.push(...valid);
      renderMemoList();
    } catch (err) {
      reportError(err);
    } finally {
      fileInput.value = '';
    }
  });
  fileRow.append(fileLabel, fileInput);
  panel.append(fileRow);

  const actions = createEl('div', null, 'edit-actions');
  const cancelBtn = createEl('button', copy.cancelEdit, 'kit-button kit-button--secondary');
  cancelBtn.type = 'button';
  cancelBtn.addEventListener('click', () => {
    state.editingId = null;
    state.editingRecord = null;
    state.editNewFiles = [];
    renderMemoList();
    flushPendingRefreshIfIdle();
  });
  const saveBtn = createEl('button', copy.saveEdit, 'kit-button');
  saveBtn.type = 'button';
  saveBtn.disabled = state.busy;
  saveBtn.addEventListener('click', () => void saveEditing(item));
  actions.append(cancelBtn, saveBtn);
  panel.append(actions);

  return panel;
}

function makeActionBtn(label, onClick, { danger = false, disabled = false } = {}) {
  const btn = createEl('button', label, danger ? 'memo-action-btn memo-action-btn--danger' : 'memo-action-btn');
  btn.type = 'button';
  btn.disabled = disabled;
  btn.addEventListener('click', onClick);
  return btn;
}

function renderMemoCard(item) {
  const card = createEl('article', null, item.body.pinned ? 'kit-card memo-card is-pinned' : 'kit-card memo-card');
  const writable = canWriteScope() && !state.busy;
  const rec = item.record;

  const head = createEl('div', null, 'memo-card-head');
  const meta = createEl('div', null, 'memo-meta');

  const serialLabel = rec.serial != null ? `#${rec.serial}` : rec.record_id.slice(0, 6);
  const serialBtn = createEl('button', serialLabel, 'memo-serial-link');
  serialBtn.type = 'button';
  serialBtn.addEventListener('click', () => {
    state.memoId = state.memoId === rec.record_id ? null : rec.record_id;
    syncRoute();
    renderAll();
  });
  meta.append(serialBtn);

  const timeText = formatTimestamp(rec.created_at || rec.updated_at);
  if (timeText) meta.append(createEl('span', timeText));
  if (rec.created_by_name) meta.append(createEl('span', rec.created_by_name));

  if (item.body.pinned && state.view === 'active') {
    const badge = createEl('span', copy.pinnedBadge, 'kit-chip');
    badge.dataset.status = 'info';
    meta.append(badge);
  }
  if (item.tasks.total > 0) {
    const taskChip = createEl('span', `${item.tasks.done}/${item.tasks.total}`, 'kit-chip');
    if (item.tasks.done === item.tasks.total) taskChip.dataset.status = 'success';
    meta.append(taskChip);
  }

  const actions = createEl('div', null, 'memo-card-actions');
  if (state.view === 'trash') {
    actions.append(
      makeActionBtn(copy.restoreAction, () => void restoreMemo(item), { disabled: !writable }),
    );
  } else {
    if (state.view === 'active') {
      actions.append(
        makeActionBtn(item.body.pinned ? copy.unpinAction : copy.pinAction, () => void togglePin(item), { disabled: !writable }),
        makeActionBtn(copy.editAction, () => void startEditing(item), { disabled: !writable }),
      );
    }
    actions.append(
      makeActionBtn(copy.copyAction, () => void copyMemo(item)),
      makeActionBtn(copy.exportAction, () => void exportSingleMemo(item)),
      makeActionBtn(item.body.archived ? copy.unarchiveAction : copy.archiveAction, () => void toggleArchive(item), { disabled: !writable }),
      makeActionBtn(copy.trashAction, () => void moveToTrash(item), { danger: true, disabled: !writable }),
    );
  }

  head.append(meta, actions);
  card.append(head);

  if (state.editingId === rec.record_id) {
    card.append(renderEditPanel(item));
    return card;
  }

  const bodyEl = createEl('div', null, 'memo-body');
  const fragment = renderMarkdown(item.body.content, {
    readOnly: !writable || state.view !== 'active',
    idPrefix: `memo-${rec.record_id}`,
    onTagClick: (tag) => {
      state.tag = state.tag === tag ? null : tag;
      state.memoId = null;
      syncRoute();
      renderAll();
    },
    onLinkClick: (url) => {
      void sdk.openExternal(url).catch((err) => reportError(err));
    },
    onTaskToggle: (lineIndex) => {
      void handleTaskToggle(item, lineIndex);
    },
  });
  bodyEl.append(fragment);
  card.append(bodyEl);

  const attEl = renderCardAttachments(item);
  if (attEl) card.append(attEl);

  return card;
}

function renderMemoList() {
  const host = $('memo-list');
  host.replaceChildren();
  const list = visibleItems();
  $('export-visible').disabled = list.length === 0;

  if (!list.length) {
    const hasFilter = Boolean(state.query.trim() || state.tag || state.date || state.onlyTasks || state.memoId);
    const emptyText = hasFilter
      ? copy.emptyFiltered
      : state.view === 'archived'
        ? copy.emptyArchived
        : state.view === 'trash'
          ? copy.emptyTrash
          : copy.emptyActive;
    host.append(createEl('p', emptyText, 'kit-empty'));
    return;
  }

  for (const item of list) {
    host.append(renderMemoCard(item));
  }
}

function renderAll() {
  updateNavigationChrome();
  renderActiveFilters();
  renderSidebar();
  renderMemoList();
}

async function mutateMemoField(item, buildNextBody, successStatus) {
  if (!canWriteScope() || state.busy) {
    renderMemoList();
    return;
  }
  const token = state.epoch;
  try {
    state.busy = true;
    const nextBody = buildNextBody(item.body);
    const res = await updateMemoRecord(item.record, nextBody, `#${item.record.serial || ''}`);
    if (token === state.epoch && res.status === 'ok' && successStatus) {
      setStatus(successStatus, 'success');
    }
  } catch (err) {
    if (token === state.epoch) reportError(err);
  } finally {
    state.busy = false;
    renderAll();
    flushPendingRefreshIfIdle();
  }
}

async function handleTaskToggle(item, lineIndex) {
  const nextContent = toggleTaskLine(item.body.content, lineIndex);
  if (nextContent === item.body.content) {
    renderMemoList();
    return;
  }
  await mutateMemoField(
    item,
    (body) => buildMemoBody({
      content: nextContent,
      pinned: body.pinned,
      archived: body.archived,
      attachments: body.attachments,
      projectKey: item.record.scope === 'user' ? (body.projectKey || state.project?.project_key || null) : null,
    }),
    copy.statusUpdated,
  );
}

async function togglePin(item) {
  await mutateMemoField(
    item,
    (body) => buildMemoBody({
      content: body.content,
      pinned: !body.pinned,
      archived: body.archived,
      attachments: body.attachments,
      projectKey: item.record.scope === 'user' ? (body.projectKey || state.project?.project_key || null) : null,
    }),
    copy.statusPinned,
  );
}

async function toggleArchive(item) {
  const nextArchived = !item.body.archived;
  await mutateMemoField(
    item,
    (body) => buildMemoBody({
      content: body.content,
      pinned: nextArchived ? false : body.pinned,
      archived: nextArchived,
      attachments: body.attachments,
      projectKey: item.record.scope === 'user' ? (body.projectKey || state.project?.project_key || null) : null,
    }),
    nextArchived ? copy.statusArchived : copy.statusUnarchived,
  );
}

async function moveToTrash(item) {
  if (!canWriteScope() || state.busy) return;
  const token = state.epoch;
  try {
    const ok = await sdk.confirm(copy.confirmTrash, {
      title: copy.confirmTrashTitle,
      confirmLabel: copy.trashAction,
      tone: 'danger',
    });
    if (!ok || token !== state.epoch) return;
    state.busy = true;
    renderAll();
    const res = await trashMemoRecord(item.record);
    if (token === state.epoch && (res.status === 'ok' || res.status === 'mine')) {
      if (state.memoId === item.record.record_id) {
        state.memoId = null;
        syncRoute();
      }
      if (res.status === 'ok') setStatus(copy.statusTrashed, 'success');
    }
  } catch (err) {
    if (token === state.epoch) reportError(err);
  } finally {
    state.busy = false;
    renderAll();
    flushPendingRefreshIfIdle();
  }
}

async function restoreMemo(item) {
  if (!canWriteScope() || state.busy) return;
  const token = state.epoch;
  try {
    state.busy = true;
    renderAll();
    const restored = await sdk.records.restore(COLLECTION, item.record.record_id);
    if (token !== state.epoch) return;
    upsertLocalRecord(restored);
    setStatus(copy.statusRestored, 'success');
  } catch (err) {
    if (token === state.epoch) reportError(err);
  } finally {
    state.busy = false;
    renderAll();
    flushPendingRefreshIfIdle();
  }
}

async function copyMemo(item) {
  try {
    await sdk.copy(item.body.content);
    setStatus(copy.statusCopied, 'success');
  } catch (err) {
    reportError(err);
  }
}

async function exportSingleMemo(item) {
  try {
    const scopeLabel = state.scope === 'user' ? copy.scopeUser : copy.scopeProject;
    const projectName = state.scope === 'project' ? activeProjectDisplayName() : '';
    const md = formatMemoMarkdown(item, { scopeLabel, projectName });
    const serial = item.record?.serial != null ? `memo-${item.record.serial}` : 'memo';
    await sdk.download(safeFilename(`${serial}.md`), md, 'text/markdown; charset=utf-8');
    setStatus(copy.statusExported, 'success');
  } catch (err) {
    reportError(err);
  }
}

async function exportVisibleMemos() {
  const list = visibleItems();
  if (!list.length) return;
  try {
    const scopeLabel = state.scope === 'user' ? copy.scopeUser : copy.scopeProject;
    const projectName = state.scope === 'project' ? activeProjectDisplayName() : '';
    const md = formatBatchMarkdown(list, { title: copy.title, scopeLabel, projectName });
    const stamp = currentYearMonth();
    await sdk.download(safeFilename(`memos-${state.scope}-${stamp}.md`), md, 'text/markdown; charset=utf-8');
    setStatus(copy.statusExported, 'success');
  } catch (err) {
    reportError(err);
  }
}

async function clearSubmittedDraft(targetDraftKey, targetEpoch) {
  if (targetDraftKey && typeof sdk?.draft?.clear === 'function') {
    await sdk.draft.clear(targetDraftKey).catch(() => {});
  }
  if (targetEpoch === state.epoch) {
    clearTimeout(state.draftTimer);
    state.draftTimer = null;
    $('composer-input').value = '';
    state.pendingFiles = [];
    $('draft-indicator').textContent = '';
    updateDirtyFlag();
    renderPendingAttachments();
  }
}

async function submitComposer() {
  if (!canWriteScope() || state.busy) return;
  const targetEpoch = state.epoch;
  const targetScopeOpts = currentScopeOptions();
  const targetDraftKey = state.activeDraftKey || currentDraftKey();
  const targetProjectKey = state.scope === 'user' ? (state.project?.project_key || null) : null;
  if (!targetScopeOpts) return;

  const content = $('composer-input').value;
  const files = state.pendingFiles.slice();
  if (!content.trim() && files.length === 0) {
    reportError(new Error('CONTENT_REQUIRED'));
    return;
  }

  let created = null;
  let uploaded = [];
  try {
    state.busy = true;
    updateComposerControls();

    const baseBody = buildMemoBody({
      content: content.trim() ? content : files.map((f) => f.name).join('、'),
      pinned: false,
      archived: false,
      attachments: [],
      projectKey: targetProjectKey,
    });
    const label = content.trim().slice(0, 24) || files[0]?.name || copy.title;

    created = await sdk.records.create(COLLECTION, {
      ...targetScopeOpts,
      schema: SCHEMA_VERSION,
      body: baseBody,
      label,
    });

    if (files.length === 0) {
      if (targetEpoch === state.epoch) upsertLocalRecord(created);
      await clearSubmittedDraft(targetDraftKey, targetEpoch);
      if (targetEpoch === state.epoch) setStatus(copy.statusCreated, 'success');
      sdk?.notify?.(copy.statusCreated);
      return;
    }

    try {
      uploaded = await uploadAttachmentsForRecord(created.record_id, 0, files);
    } catch (uploadErr) {
      await trashMemoRecord(created, { silent: true }).catch(() => {});
      throw new Error(uploadErr?.message === 'FILE_TOO_LARGE' ? 'FILE_TOO_LARGE' : 'ATTACHMENT_FAILED');
    }

    const bodyWithAttachments = buildMemoBody({
      content,
      pinned: false,
      archived: false,
      attachments: uploaded,
      projectKey: targetProjectKey,
    });

    let res;
    try {
      res = await updateMemoRecord(created, bodyWithAttachments, label);
    } catch (updateErr) {
      await Promise.allSettled(uploaded.map((att) => sdk.blob.remove(att.key)));
      await trashMemoRecord(created, { silent: true }).catch(() => {});
      throw updateErr;
    }

    if (res.status === 'theirs') {
      await Promise.allSettled(uploaded.map((att) => sdk.blob.remove(att.key)));
      await clearSubmittedDraft(targetDraftKey, targetEpoch);
      return;
    }

    if (res.status === 'later') {
      // Keep uploaded blobs because Studio sync queued `mine` referencing these keys.
      await clearSubmittedDraft(targetDraftKey, targetEpoch);
      return;
    }

    if (targetEpoch === state.epoch && res.record) upsertLocalRecord(res.record);
    await clearSubmittedDraft(targetDraftKey, targetEpoch);
    if (targetEpoch === state.epoch) setStatus(copy.statusCreated, 'success');
    sdk?.notify?.(copy.statusCreated);
  } catch (err) {
    if (targetEpoch === state.epoch) reportError(err);
  } finally {
    state.busy = false;
    renderAll();
    flushPendingRefreshIfIdle();
  }
}

function stopWatcher() {
  if (typeof state.stopWatch === 'function') {
    state.stopWatch();
    state.stopWatch = null;
  }
}

function startWatcher(token = state.epoch) {
  stopWatcher();
  const scopeOpts = currentScopeOptions();
  if (!scopeOpts || typeof sdk?.records?.watch !== 'function') return;
  state.stopWatch = sdk.records.watch(COLLECTION, scopeOpts, () => {
    if (token !== state.epoch) return;
    if (state.editingId || state.busy) {
      state.needsRefresh = true;
      return;
    }
    void loadRecords(token, { quiet: true });
  });
}

async function loadRecords(token = state.epoch, { quiet = false } = {}) {
  const seq = ++state.loadSeq;
  const scopeOpts = currentScopeOptions();
  const projectKey = state.project?.project_key || null;
  if (!scopeOpts || (state.scope === 'user' && !projectKey)) {
    state.items = [];
    renderAll();
    return;
  }
  try {
    if (!quiet) setStatus(copy.loading, 'info');
    // NOTE(ceiling): Studio5 scope:"user" records have no server project_key column;
    // personal memos filter by body.projectKey while preserving platform owner-only privacy.
    const listOpts = {
      ...scopeOpts,
      order: 'updated_at desc',
      include_deleted: true,
    };
    if (state.scope === 'user' && projectKey) {
      listOpts.where = { '$.projectKey': projectKey };
    }
    const rows = await sdk.records.list(COLLECTION, listOpts);
    if (token !== state.epoch || seq !== state.loadSeq) return;
    state.items = Array.isArray(rows) ? rows.map(normalizeMemoRecord) : [];
    if (!quiet) setStatus('');
    renderAll();
  } catch (err) {
    if (token !== state.epoch || seq !== state.loadSeq) return;
    if (!quiet) reportError(err);
  }
}

async function switchContext() {
  const prevKey = state.activeDraftKey;
  const prevContent = $('composer-input').value;
  const prevFiles = state.pendingFiles.slice();
  const prevDirty = state.draftDirty;
  clearTimeout(state.draftTimer);
  state.draftTimer = null;

  const token = ++state.epoch;
  state.busy = true;
  state.needsRefresh = false;
  state.editingId = null;
  state.editingRecord = null;
  state.editNewFiles = [];
  state.items = [];
  stopWatcher();
  renderAll();

  try {
    if (prevKey && prevDirty) {
      await flushDraftFor(prevKey, prevContent, prevFiles, { updateIndicator: false });
    }
    if (token !== state.epoch) return;

    await restoreDraftForScope(token);
    if (token !== state.epoch) return;
  } finally {
    if (token === state.epoch) {
      state.busy = false;
      updateComposerControls();
    }
  }

  await loadRecords(token);
  if (token !== state.epoch) return;
  startWatcher(token);
}

function insertTemplate(kind) {
  const snippet = buildTemplateSnippet(kind);
  if (!snippet.text) return;
  const area = $('composer-input');
  const start = area.selectionStart ?? area.value.length;
  const end = area.selectionEnd ?? area.value.length;
  const before = area.value.slice(0, start);
  let prefix = '';
  if (snippet.block) {
    if (before.length > 0 && !before.endsWith('\n\n')) {
      prefix = before.endsWith('\n') ? '\n' : '\n\n';
    }
  } else if (kind === 'task') {
    if (before.length > 0 && !before.endsWith('\n')) prefix = '\n';
  } else if (kind === 'tag') {
    if (before.length > 0 && !/[\s([{\u3000、]$/.test(before)) prefix = ' ';
  }
  const inserted = `${prefix}${snippet.text}`;
  area.value = `${before}${inserted}${area.value.slice(end)}`;
  const cursor = start + prefix.length + snippet.cursorOffset;
  area.focus();
  area.setSelectionRange(cursor, cursor);
  scheduleDraftSave();
}

function wireEvents() {
  $('scope-project').addEventListener('click', () => {
    if (state.scope === 'project') return;
    state.scope = 'project';
    state.tag = null;
    state.date = null;
    state.memoId = null;
    syncRoute();
    void switchContext();
  });

  $('scope-user').addEventListener('click', () => {
    if (state.scope === 'user') return;
    state.scope = 'user';
    state.tag = null;
    state.date = null;
    state.memoId = null;
    syncRoute();
    void switchContext();
  });

  for (const [btnId, view] of [
    ['view-active', 'active'],
    ['view-archived', 'archived'],
    ['view-trash', 'trash'],
  ]) {
    $(btnId).addEventListener('click', () => {
      if (state.view === view) return;
      state.view = view;
      state.editingId = null;
      state.editingRecord = null;
      state.memoId = null;
      syncRoute();
      renderAll();
    });
  }

  $('composer-input').addEventListener('input', () => scheduleDraftSave());
  $('composer-input').addEventListener('keydown', (event) => {
    if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') {
      event.preventDefault();
      void submitComposer();
    }
  });

  $('insert-task').addEventListener('click', () => insertTemplate('task'));
  $('insert-rfi').addEventListener('click', () => insertTemplate('rfi'));
  $('insert-contact').addEventListener('click', () => insertTemplate('contact'));
  $('insert-schedule').addEventListener('click', () => insertTemplate('schedule'));
  $('insert-site').addEventListener('click', () => insertTemplate('site'));
  $('insert-tag').addEventListener('click', () => insertTemplate('tag'));

  $('composer-files').addEventListener('change', (event) => {
    const input = event.target;
    try {
      const valid = validateCandidateFiles(state.pendingFiles.length, input.files);
      state.pendingFiles.push(...valid);
      renderPendingAttachments();
      scheduleDraftSave();
    } catch (err) {
      reportError(err);
    } finally {
      input.value = '';
    }
  });

  $('clear-draft').addEventListener('click', async () => {
    const ok = await sdk.confirm(copy.confirmClearDraft, {
      title: copy.confirmClearDraftTitle,
      confirmLabel: copy.clearDraft,
      tone: 'danger',
    });
    if (!ok) return;
    clearTimeout(state.draftTimer);
    state.draftTimer = null;
    $('composer-input').value = '';
    state.pendingFiles = [];
    $('draft-indicator').textContent = '';
    const key = state.activeDraftKey || currentDraftKey();
    if (key && typeof sdk?.draft?.clear === 'function') {
      await sdk.draft.clear(key).catch(() => {});
    }
    updateDirtyFlag();
    renderPendingAttachments();
    updateComposerControls();
    setStatus(copy.statusDraftCleared, 'info');
  });

  $('submit-memo').addEventListener('click', () => void submitComposer());
  $('export-visible').addEventListener('click', () => void exportVisibleMemos());

  $('search-input').addEventListener('input', (event) => {
    state.query = event.target.value;
    renderActiveFilters();
    renderMemoList();
  });

  $('filter-tasks').addEventListener('click', () => {
    state.onlyTasks = !state.onlyTasks;
    renderAll();
  });

  $('clear-date').addEventListener('click', () => {
    state.date = null;
    renderAll();
  });

  $('clear-filters').addEventListener('click', () => {
    state.query = '';
    $('search-input').value = '';
    state.tag = null;
    state.date = null;
    state.onlyTasks = false;
    state.memoId = null;
    syncRoute();
    renderAll();
  });

  $('dialog-close-x').addEventListener('click', closeImageLightbox);
  $('dialog-close-btn').addEventListener('click', closeImageLightbox);
  $('dialog-download').addEventListener('click', () => {
    if (state.activeDialogAttachment) void downloadAttachment(state.activeDialogAttachment);
  });
  $('image-dialog').addEventListener('cancel', (event) => {
    event.preventDefault();
    closeImageLightbox();
  });

  if (typeof window.matchMedia === 'function') {
    const mq = window.matchMedia('(max-width: 40rem)');
    if (mq.matches) $('sidebar-drawer').open = false;
  }
}

async function init() {
  wireEvents();

  const initialRoute = parseRoute(new URLSearchParams(window.location.search).get('r'));
  state.scope = initialRoute.scope;
  state.view = initialRoute.view;
  state.tag = initialRoute.tag;
  state.memoId = initialRoute.memoId;

  const [meRes, projectRes] = await Promise.all([
    sdk.me ? sdk.me().catch(() => null) : Promise.resolve(null),
    sdk.project ? sdk.project().catch(() => null) : Promise.resolve(null),
  ]);
  state.me = meRes;
  state.project = projectRes;

  if (typeof sdk?.onProjectChange === 'function') {
    sdk.onProjectChange((nextProject) => {
      state.project = nextProject;
      state.memoId = null;
      void switchContext();
    });
  }

  if (typeof sdk?.onRoute === 'function') {
    sdk.onRoute((rawRoute) => {
      if (rawRoute === null) {
        const scopeChanged = state.scope !== 'project';
        state.scope = 'project';
        state.view = 'active';
        state.tag = null;
        state.date = null;
        state.onlyTasks = false;
        state.memoId = null;
        if (scopeChanged) void switchContext();
        else renderAll();
        return;
      }
      const next = parseRoute(rawRoute);
      const scopeChanged = next.scope !== state.scope;
      state.scope = next.scope;
      state.view = next.view;
      state.tag = next.tag;
      state.memoId = next.memoId;
      if (scopeChanged) void switchContext();
      else renderAll();
    });
  }

  if (typeof sdk?.onCanClose === 'function') {
    sdk.onCanClose(async ({ save } = {}) => {
      if (!save || !state.draftDirty) return true;
      return await flushDraftNow();
    }, { saves: true });
  }

  await switchContext();
}

await init();
