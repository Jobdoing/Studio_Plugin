export const MAX_TAGS = 50;
export const MAX_TAG_LENGTH = 60;

const ALLOWED_URL_PROTOCOLS = new Set(['http:', 'https:', 'mailto:', 'tel:']);
const FENCE_OPEN_RE = /^\s*(`{3,}|~{3,})(.*)$/;
const HEADING_RE = /^\s*(#{1,6})\s+(.+?)(?:\s+#+)?\s*$/;
const HR_RE = /^\s*(?:[-*_]\s*){3,}$/;
const BLOCKQUOTE_RE = /^\s*>\s?(.*)$/;
const UL_ITEM_RE = /^\s*[-*+]\s+(.*)$/;
const OL_ITEM_RE = /^\s*\d+\.\s+(.*)$/;
const TASK_PREFIX_RE = /^\[([ xX])\]\s+(.*)$/;
const TAG_BODY_RE = /^[\p{L}\p{N}_/-]+$/u;

/**
 * Validate a link URL against an explicit protocol allow-list.
 * Returns normalized href or null if unsafe/invalid.
 * @param {string} raw
 * @returns {string | null}
 */
export function sanitizeUrl(raw) {
  const candidate = String(raw ?? '').trim();
  if (!candidate) return null;
  try {
    const parsed = new URL(candidate);
    if (!ALLOWED_URL_PROTOCOLS.has(parsed.protocol)) return null;
    return parsed.href;
  } catch {
    return null;
  }
}

function pushTextToken(tokens, value) {
  if (!value) return;
  const last = tokens[tokens.length - 1];
  if (last && last.type === 'text') {
    last.text += value;
  } else {
    tokens.push({ type: 'text', text: value });
  }
}

/**
 * Find the closing `)` for a markdown link `(url)` allowing balanced nested parentheses.
 * Returns `-1` if unbalanced or crossing a newline.
 * @param {string} input
 * @param {number} openParenIdx
 * @returns {number}
 */
function findBalancedParenEnd(input, openParenIdx) {
  let depth = 1;
  for (let idx = openParenIdx + 1; idx < input.length; idx++) {
    const ch = input[idx];
    if (ch === '\n') return -1;
    if (ch === '\\' && idx + 1 < input.length) {
      idx++;
      continue;
    }
    if (ch === '(') depth++;
    else if (ch === ')') {
      depth--;
      if (depth === 0) return idx;
    }
  }
  return -1;
}

/**
 * Parse inline markdown spans (`code`, links, auto-URLs, bold, italic, strike, `#tag`)
 * in linear-bounded time without touching the DOM.
 * @param {string} text
 * @returns {Array<Record<string, any>>}
 */
export function parseInline(text) {
  const input = String(text ?? '');
  const tokens = [];
  // Track delimiters already proven to have no future closing match to avoid O(n^2) scans.
  let noMoreBacktick = false;
  let noMoreBold = false;
  let noMoreStrike = false;
  let noMoreItalic = false;
  let noMoreBracket = false;
  let i = 0;

  while (i < input.length) {
    // 1. Inline code: `...`
    if (input[i] === '`' && !noMoreBacktick) {
      const end = input.indexOf('`', i + 1);
      if (end > i + 1 && !input.slice(i + 1, end).includes('\n')) {
        tokens.push({ type: 'code', text: input.slice(i + 1, end) });
        i = end + 1;
        continue;
      }
      if (end === -1) noMoreBacktick = true;
    }

    // 2. Markdown link: [label](url) with balanced parentheses inside url
    if (input[i] === '[' && !noMoreBracket) {
      const closeBracket = input.indexOf(']', i + 1);
      if (closeBracket === -1) {
        noMoreBracket = true;
      } else if (closeBracket > i + 1 && input[closeBracket + 1] === '(') {
        const closeParen = findBalancedParenEnd(input, closeBracket + 1);
        if (closeParen > closeBracket + 2) {
          const label = input.slice(i + 1, closeBracket);
          const rawUrl = input.slice(closeBracket + 2, closeParen);
          const safeHref = sanitizeUrl(rawUrl);
          if (safeHref) {
            tokens.push({ type: 'link', text: label, href: safeHref });
          } else {
            pushTextToken(tokens, input.slice(i, closeParen + 1));
          }
          i = closeParen + 1;
          continue;
        }
      }
    }

    // 3. Bare http(s) URL
    if (input.startsWith('http://', i) || input.startsWith('https://', i)) {
      const prev = i === 0 ? '' : input[i - 1];
      if (!prev || /[\s([{\u3000]/.test(prev)) {
        const rest = input.slice(i);
        const urlMatch = /^https?:\/\/[^\s<>[\]"']+/.exec(rest);
        if (urlMatch) {
          let rawUrl = urlMatch[0];
          let trailing = '';
          while (/[.,!?;:]$/.test(rawUrl)) {
            trailing = rawUrl.slice(-1) + trailing;
            rawUrl = rawUrl.slice(0, -1);
          }
          // Trim unmatched trailing ')' when URL is wrapped inside prose parentheses.
          while (rawUrl.endsWith(')')) {
            const opens = (rawUrl.match(/\(/g) || []).length;
            const closes = (rawUrl.match(/\)/g) || []).length;
            if (closes <= opens) break;
            trailing = ')' + trailing;
            rawUrl = rawUrl.slice(0, -1);
          }
          const safeHref = sanitizeUrl(rawUrl);
          if (safeHref) {
            tokens.push({ type: 'link', text: rawUrl, href: safeHref });
            if (trailing) pushTextToken(tokens, trailing);
            i += urlMatch[0].length;
            continue;
          }
        }
      }
    }

    // 4. Bold (**...**)
    if (input.startsWith('**', i) && !noMoreBold) {
      const end = input.indexOf('**', i + 2);
      if (end > i + 2 && !input.slice(i + 2, end).includes('\n')) {
        tokens.push({ type: 'bold', children: parseInline(input.slice(i + 2, end)) });
        i = end + 2;
        continue;
      }
      if (end === -1) noMoreBold = true;
    }

    // 5. Strikethrough (~~...~~)
    if (input.startsWith('~~', i) && !noMoreStrike) {
      const end = input.indexOf('~~', i + 2);
      if (end > i + 2 && !input.slice(i + 2, end).includes('\n')) {
        tokens.push({ type: 'strike', children: parseInline(input.slice(i + 2, end)) });
        i = end + 2;
        continue;
      }
      if (end === -1) noMoreStrike = true;
    }

    // 6. Italic (*...*)
    if (input[i] === '*' && input[i + 1] !== '*' && !noMoreItalic) {
      const end = input.indexOf('*', i + 1);
      if (end > i + 1 && input[end - 1] !== ' ' && !input.slice(i + 1, end).includes('\n')) {
        tokens.push({ type: 'italic', children: parseInline(input.slice(i + 1, end)) });
        i = end + 1;
        continue;
      }
      if (end === -1) noMoreItalic = true;
    }

    // 7. Inline #tag (preceded by start of span, whitespace, opening delimiter, or CJK pause comma)
    if (input[i] === '#') {
      const prev = i === 0 ? '' : input[i - 1];
      if (!prev || /[\s([{\u3000、]/.test(prev)) {
        const rest = input.slice(i + 1);
        const tagMatch = /^([^\s#`"'<>()[\]{}.,!?;:：，。！？、]+)/u.exec(rest);
        if (tagMatch) {
          const candidate = tagMatch[1].replace(/\/+$/g, '');
          if (candidate && candidate.length <= MAX_TAG_LENGTH && TAG_BODY_RE.test(candidate)) {
            tokens.push({ type: 'tag', tag: candidate, text: `#${candidate}` });
            i += 1 + candidate.length;
            continue;
          }
        }
      }
    }

    pushTextToken(tokens, input[i]);
    i++;
  }

  return tokens;
}

export function isClosingFence(line, fenceChar, fenceLen) {
  const trimmed = line.trim();
  return trimmed.length >= fenceLen && trimmed === fenceChar.repeat(trimmed.length);
}

/**
 * Parse memo markdown text into a structured block AST.
 * @param {string} source
 * @returns {Array<Record<string, any>>}
 */
export function parseMarkdown(source) {
  const lines = String(source ?? '').replace(/\r\n?/g, '\n').split('\n');
  const blocks = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];

    if (!line.trim()) {
      i++;
      continue;
    }

    // Fenced code block
    const fence = FENCE_OPEN_RE.exec(line);
    if (fence) {
      const marker = fence[1];
      const fenceChar = marker[0];
      const fenceLen = marker.length;
      const lang = fence[2].trim();
      const codeLines = [];
      i++;
      while (i < lines.length) {
        if (isClosingFence(lines[i], fenceChar, fenceLen)) {
          i++;
          break;
        }
        codeLines.push(lines[i]);
        i++;
      }
      blocks.push({ type: 'codeBlock', lang, code: codeLines.join('\n') });
      continue;
    }

    // Horizontal rule
    if (HR_RE.test(line)) {
      blocks.push({ type: 'hr' });
      i++;
      continue;
    }

    // Heading
    const heading = HEADING_RE.exec(line);
    if (heading) {
      blocks.push({
        type: 'heading',
        level: Math.min(3, heading[1].length),
        tokens: parseInline(heading[2]),
      });
      i++;
      continue;
    }

    // Blockquote
    if (BLOCKQUOTE_RE.test(line)) {
      const quoteLines = [];
      while (i < lines.length) {
        const qm = BLOCKQUOTE_RE.exec(lines[i]);
        if (!qm) break;
        quoteLines.push(qm[1]);
        i++;
      }
      blocks.push({
        type: 'blockquote',
        lines: quoteLines.map((ql) => parseInline(ql)),
      });
      continue;
    }

    // Lists (unordered / task / ordered)
    const isUl = UL_ITEM_RE.test(line);
    const isOl = !isUl && OL_ITEM_RE.test(line);
    if (isUl || isOl) {
      const ordered = isOl;
      const items = [];
      while (i < lines.length) {
        const match = ordered ? OL_ITEM_RE.exec(lines[i]) : UL_ITEM_RE.exec(lines[i]);
        if (!match) break;
        let itemText = match[1];
        let task = null;
        if (!ordered) {
          const taskMatch = TASK_PREFIX_RE.exec(itemText);
          if (taskMatch) {
            task = taskMatch[1].toLowerCase() === 'x';
            itemText = taskMatch[2];
          }
        }
        items.push({ lineIndex: i, task, tokens: parseInline(itemText) });
        i++;
      }
      blocks.push({ type: 'list', ordered, items });
      continue;
    }

    // Paragraph (coalesce contiguous plain lines)
    const paraLines = [];
    while (i < lines.length) {
      const next = lines[i];
      if (!next.trim() || FENCE_OPEN_RE.test(next) || HR_RE.test(next) || HEADING_RE.test(next)
        || BLOCKQUOTE_RE.test(next) || UL_ITEM_RE.test(next) || OL_ITEM_RE.test(next)) {
        break;
      }
      paraLines.push(next);
      i++;
    }
    blocks.push({
      type: 'paragraph',
      lines: paraLines.map((pl) => parseInline(pl)),
    });
  }

  return blocks;
}

function appendInlineNodes(parent, tokens, ctx) {
  const { doc, onTagClick, onLinkClick } = ctx;
  for (const token of tokens) {
    if (token.type === 'text') {
      parent.appendChild(doc.createTextNode(token.text));
    } else if (token.type === 'code') {
      const el = doc.createElement('code');
      el.className = 'memo-inline-code';
      el.textContent = token.text;
      parent.appendChild(el);
    } else if (token.type === 'bold') {
      const el = doc.createElement('strong');
      appendInlineNodes(el, token.children, ctx);
      parent.appendChild(el);
    } else if (token.type === 'italic') {
      const el = doc.createElement('em');
      appendInlineNodes(el, token.children, ctx);
      parent.appendChild(el);
    } else if (token.type === 'strike') {
      const el = doc.createElement('del');
      appendInlineNodes(el, token.children, ctx);
      parent.appendChild(el);
    } else if (token.type === 'link') {
      const a = doc.createElement('a');
      a.className = 'memo-link';
      a.href = token.href;
      a.textContent = token.text;
      a.rel = 'noopener noreferrer';
      a.addEventListener('click', (event) => {
        event.preventDefault();
        if (onLinkClick) onLinkClick(token.href);
      });
      parent.appendChild(a);
    } else if (token.type === 'tag') {
      const btn = doc.createElement('button');
      btn.type = 'button';
      btn.className = 'memo-tag-inline';
      btn.textContent = token.text;
      btn.dataset.tag = token.tag;
      btn.addEventListener('click', () => {
        if (onTagClick) onTagClick(token.tag);
      });
      parent.appendChild(btn);
    }
  }
}

let taskInputSeq = 0;

/**
 * Render markdown text strictly using DOM node creation (never `innerHTML`).
 * @param {string} source
 * @param {{
 *   doc?: Document,
 *   onTagClick?: (tag: string) => void,
 *   onLinkClick?: (url: string) => void,
 *   onTaskToggle?: (lineIndex: number) => void,
 *   readOnly?: boolean,
 *   idPrefix?: string
 * }} [options]
 */
export function renderMarkdown(source, options = {}) {
  const doc = options.doc || document;
  const fragment = doc.createDocumentFragment();
  const blocks = parseMarkdown(source);
  const ctx = {
    doc,
    onTagClick: options.onTagClick,
    onLinkClick: options.onLinkClick,
  };
  const prefix = options.idPrefix || `task-${++taskInputSeq}`;

  for (const block of blocks) {
    if (block.type === 'codeBlock') {
      const pre = doc.createElement('pre');
      pre.className = 'memo-code-block';
      const code = doc.createElement('code');
      if (block.lang) code.dataset.lang = block.lang;
      code.textContent = block.code;
      pre.appendChild(code);
      fragment.appendChild(pre);
    } else if (block.type === 'hr') {
      fragment.appendChild(doc.createElement('hr'));
    } else if (block.type === 'heading') {
      const tagName = block.level === 1 ? 'h3' : block.level === 2 ? 'h4' : 'h5';
      const heading = doc.createElement(tagName);
      heading.className = 'memo-heading';
      appendInlineNodes(heading, block.tokens, ctx);
      fragment.appendChild(heading);
    } else if (block.type === 'blockquote') {
      const bq = doc.createElement('blockquote');
      bq.className = 'memo-quote';
      block.lines.forEach((lineTokens, idx) => {
        if (idx > 0) bq.appendChild(doc.createElement('br'));
        appendInlineNodes(bq, lineTokens, ctx);
      });
      fragment.appendChild(bq);
    } else if (block.type === 'list') {
      const hasTasks = !block.ordered && block.items.some((item) => item.task !== null);
      const listEl = doc.createElement(block.ordered ? 'ol' : 'ul');
      listEl.className = hasTasks ? 'memo-list memo-task-list' : 'memo-list';
      for (const item of block.items) {
        const li = doc.createElement('li');
        if (item.task !== null) {
          li.className = item.task ? 'memo-task-item is-done' : 'memo-task-item';
          const checkbox = doc.createElement('input');
          checkbox.type = 'checkbox';
          checkbox.className = 'memo-task-checkbox';
          checkbox.id = `${prefix}-${item.lineIndex}`;
          checkbox.checked = item.task;
          checkbox.disabled = Boolean(options.readOnly);
          checkbox.addEventListener('change', () => {
            if (options.onTaskToggle) options.onTaskToggle(item.lineIndex);
          });
          const label = doc.createElement('label');
          label.htmlFor = checkbox.id;
          label.className = 'memo-task-label';
          appendInlineNodes(label, item.tokens, ctx);
          li.append(checkbox, label);
        } else {
          appendInlineNodes(li, item.tokens, ctx);
        }
        listEl.appendChild(li);
      }
      fragment.appendChild(listEl);
    } else if (block.type === 'paragraph') {
      const p = doc.createElement('p');
      p.className = 'memo-paragraph';
      block.lines.forEach((lineTokens, idx) => {
        if (idx > 0) p.appendChild(doc.createElement('br'));
        appendInlineNodes(p, lineTokens, ctx);
      });
      fragment.appendChild(p);
    }
  }

  return fragment;
}
