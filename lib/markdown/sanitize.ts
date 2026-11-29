export type SafeInline =
  | { type: 'text'; text: string }
  | { type: 'code'; code: string }
  | { type: 'bold'; children: SafeInline[] }
  | { type: 'link'; label: string; href: string };

export type SafeBlock =
  | { type: 'heading'; level: 1 | 2 | 3; inlines: SafeInline[] }
  | { type: 'paragraph'; inlines: SafeInline[] }
  | { type: 'list'; items: SafeInline[][] }
  | { type: 'codeblock'; language?: string; code: string };

const MAX_URL_LENGTH = 2048;
const MAX_INLINE_DEPTH = 2;
const DISALLOWED_URL_CHARS = /[\s\u0000-\u001F\u007F]/;
const HTTP_SCHEME_PREFIX_RE = /^https?:\/\//i;

/**
 * Validates and normalizes an http:// or https:// URL without embedded
 * credentials, backslashes, whitespace, control chars, or single-slash forms.
 * Returns canonical parsed.href when safe, or null otherwise.
 */
export function normalizeSafeHttpUrl(raw: string): string | null {
  if (typeof raw !== 'string') {
    return null;
  }
  if (raw.length === 0 || raw.length > MAX_URL_LENGTH) {
    return null;
  }
  if (DISALLOWED_URL_CHARS.test(raw)) {
    return null;
  }
  if (raw.includes('\\')) {
    return null;
  }
  if (!HTTP_SCHEME_PREFIX_RE.test(raw)) {
    return null;
  }

  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      return null;
    }
    if (parsed.username !== '' || parsed.password !== '') {
      return null;
    }
    if (!parsed.hostname) {
      return null;
    }
    return parsed.href;
  } catch {
    return null;
  }
}

/**
 * Validates that a URL uses strictly http:// or https:// without embedded
 * credentials, backslashes, whitespace, control characters, or relative protocols.
 */
export function isSafeHttpUrl(raw: string): boolean {
  return normalizeSafeHttpUrl(raw) !== null;
}

function pushText(target: SafeInline[], text: string): void {
  if (!text) return;
  const last = target[target.length - 1];
  if (last && last.type === 'text') {
    last.text += text;
  } else {
    target.push({ type: 'text', text });
  }
}

function findMatchingParen(
  input: string,
  openIndex: number,
  memo: Map<number, number>
): number {
  const cached = memo.get(openIndex);
  if (cached !== undefined) {
    return cached;
  }

  const limit = Math.min(input.length, openIndex + MAX_URL_LENGTH + 2);
  let depth = 0;
  let result = -1;

  for (let i = openIndex; i < limit; i++) {
    const ch = input[i];
    if (ch === '(') {
      depth++;
    } else if (ch === ')') {
      depth--;
      if (depth === 0) {
        result = i;
        break;
      }
    } else if (ch === '\n') {
      result = -1;
      break;
    }
  }

  memo.set(openIndex, result);
  return result;
}

function parseInlines(input: string, depth = 0): SafeInline[] {
  const result: SafeInline[] = [];
  const parenMemo = new Map<number, number>();
  let noMoreCloseBracket = false;
  let noMoreCloseParen = false;
  let noMoreBacktick = false;
  let noMoreBold = false;
  let i = 0;

  while (i < input.length) {
    const ch = input[i];

    // 1. Inline code span: `...`
    if (ch === '`' && !noMoreBacktick) {
      const end = input.indexOf('`', i + 1);
      if (end === -1) {
        noMoreBacktick = true;
      } else if (end > i + 1) {
        result.push({ type: 'code', code: input.slice(i + 1, end) });
        i = end + 1;
        continue;
      }
      pushText(result, ch);
      i++;
      continue;
    }

    // 2. Markdown link: [label](url)
    if (ch === '[' && !noMoreCloseBracket) {
      const closeBracket = input.indexOf(']', i + 1);
      if (closeBracket === -1) {
        noMoreCloseBracket = true;
      } else if (closeBracket > i && input[closeBracket + 1] === '(' && !noMoreCloseParen) {
        if (input.indexOf(')', closeBracket + 2) === -1) {
          noMoreCloseParen = true;
        } else {
          const closeParen = findMatchingParen(input, closeBracket + 1, parenMemo);
          if (closeParen > closeBracket + 1) {
            const label = input.slice(i + 1, closeBracket);
            const rawUrl = input.slice(closeBracket + 2, closeParen).trim();
            const safeHref = normalizeSafeHttpUrl(rawUrl);

            if (safeHref !== null) {
              result.push({
                type: 'link',
                label: label.length > 0 ? label : safeHref,
                href: safeHref,
              });
            } else if (label.length > 0) {
              // Demote unsafe URLs (javascript:, data:, vbscript:, file:, //, etc.)
              // to plain literal text, stripping the unsafe URL scheme entirely.
              pushText(result, label);
            }
            i = closeParen + 1;
            continue;
          }
        }
      }
      pushText(result, ch);
      i++;
      continue;
    }

    // 3. Bold: **...**
    if (ch === '*' && input[i + 1] === '*' && depth < MAX_INLINE_DEPTH && !noMoreBold) {
      const end = input.indexOf('**', i + 2);
      if (end === -1) {
        noMoreBold = true;
      } else if (end > i + 2) {
        const inner = input.slice(i + 2, end);
        const children = parseInlines(inner, depth + 1);
        if (children.length > 0) {
          result.push({ type: 'bold', children });
        }
        i = end + 2;
        continue;
      }
      pushText(result, '**');
      i += 2;
      continue;
    }

    // 4. Plain literal text (raw HTML like <script> or <img onerror=...> stays literal)
    pushText(result, ch);
    i++;
  }

  return result;
}

const HEADING_RE = /^(#{1,3})\s+(.+)$/;
const LIST_ITEM_RE = /^[-*]\s+(.+)$/;
const FENCE_RE = /^```([a-zA-Z0-9_+-]{0,24})\s*$/;

/**
 * Pure, zero-HTML-injection structured Markdown/text parser.
 * Parses headings (# to ###), paragraphs, unordered bullet lists (- / *),
 * fenced code blocks, inline code, bold (**text**), and safe http(s) links.
 * Raw HTML tags remain literal text nodes; unsafe URL schemes are demoted to plain text.
 */
export function renderSafePlainMarkdown(input: string): SafeBlock[] {
  if (typeof input !== 'string' || input.trim().length === 0) {
    return [];
  }

  const lines = input.replace(/\r\n?/g, '\n').split('\n');
  const blocks: SafeBlock[] = [];
  let paragraphLines: string[] = [];
  let listItems: SafeInline[][] = [];

  const flushParagraph = () => {
    if (paragraphLines.length === 0) return;
    const joined = paragraphLines.join(' ').trim();
    paragraphLines = [];
    if (joined.length > 0) {
      blocks.push({ type: 'paragraph', inlines: parseInlines(joined) });
    }
  };

  const flushList = () => {
    if (listItems.length === 0) return;
    blocks.push({ type: 'list', items: listItems });
    listItems = [];
  };

  let idx = 0;
  while (idx < lines.length) {
    const line = lines[idx];
    const trimmed = line.trim();

    // Fenced code block
    const fenceMatch = trimmed.match(FENCE_RE);
    if (fenceMatch) {
      flushParagraph();
      flushList();
      const language = fenceMatch[1] || undefined;
      const codeLines: string[] = [];
      idx++;
      while (idx < lines.length) {
        if (lines[idx].trim() === '```') {
          idx++;
          break;
        }
        codeLines.push(lines[idx]);
        idx++;
      }
      blocks.push({
        type: 'codeblock',
        ...(language ? { language } : {}),
        code: codeLines.join('\n'),
      });
      continue;
    }

    // Blank line terminates current paragraph or list
    if (trimmed.length === 0) {
      flushParagraph();
      flushList();
      idx++;
      continue;
    }

    // Heading (#, ##, ###)
    const headingMatch = trimmed.match(HEADING_RE);
    if (headingMatch) {
      flushParagraph();
      flushList();
      const level = headingMatch[1].length as 1 | 2 | 3;
      blocks.push({
        type: 'heading',
        level,
        inlines: parseInlines(headingMatch[2].trim()),
      });
      idx++;
      continue;
    }

    // Unordered list item (- or *)
    const listMatch = trimmed.match(LIST_ITEM_RE);
    if (listMatch) {
      flushParagraph();
      listItems.push(parseInlines(listMatch[1].trim()));
      idx++;
      continue;
    }

    // Paragraph text
    flushList();
    paragraphLines.push(trimmed);
    idx++;
  }

  flushParagraph();
  flushList();

  return blocks;
}
