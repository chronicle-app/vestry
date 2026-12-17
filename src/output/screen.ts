/**
 * Full-screen views, like `vestry survey`, draw their own colors rather than
 * writing escape codes. These are the roles `tokens` has, as colors, and the
 * lines a screen is built from. Each kind of text has one look, so what you
 * read first is what matters: the title, then values, then the labels and
 * notes about them, then the lines that hold it all together.
 */

/** A run of text on a line, and how it looks. */
export interface Span { text: string; fg?: string; bg?: string; bold?: boolean }
export type Line = Span[];

/** Text colors, loudest first. */
export const ink = {
  /** What you're looking at, as a title. Always bold. */
  strong: '#ffffff',
  /** Values and content: what a line says. */
  text: '#e0e0e0',
  /** Labels, and notes about the rest: what a value is, or more about it. */
  muted: '#8c8c8c',
  /** What holds a screen together: tree lines, axes, ticks. */
  faint: '#5a5a5a',
  /** Rules between sections and panes. */
  rule: '#383838',
  /** Something to type: a key or a command. */
  code: '#5fb8c8',
  success: '#7cc77f',
  danger: '#e07a7a',
  warning: '#e0b84a',
} as const;

/** The selection is blue where the keys act, and gray where they don't. Text on it is white. */
export const selection = { focus: '#285ea8', resting: '#3c3c3c', text: '#ffffff' } as const;

/** Cells a character takes: wide for CJK and emoji, none for joiners and combining marks. */
export function charCells(cp: number): number {
  if (cp >= 0x300 && cp <= 0x36f || cp === 0x200d || cp >= 0xfe00 && cp <= 0xfe0f) return 0;
  if (cp >= 0x1100 && cp <= 0x115f || cp >= 0x2e80 && cp <= 0xa4cf || cp >= 0xac00 && cp <= 0xd7a3 || cp >= 0xf900 && cp <= 0xfaff
    || cp >= 0xfe30 && cp <= 0xfe4f || cp >= 0xff00 && cp <= 0xff60 || cp >= 0xffe0 && cp <= 0xffe6 || cp >= 0x1f300 && cp <= 0x1faff || cp >= 0x20000 && cp <= 0x3fffd) return 2;
  return 1;
}
/** Cells some text takes on screen. */
export function cells(text: string): number {
  let n = 0;
  for (const c of text) n += charCells(c.codePointAt(0)!);
  return n;
}
/** Text cut with … to fit `width` cells. */
export function fit(text: string, width: number): string {
  if (cells(text) <= width) return text;
  if (width < 1) return '';
  let out = '';
  for (const c of text) { if (cells(out + c) > width - 1) break; out += c; }
  return `${out}…`;
}
/** Text in lines `width` cells wide, broken between words. A word too long for a line is cut. */
export function wrap(text: string, width: number): string[] {
  const out: string[] = [];
  let line = '';
  for (const word of text.split(/\s+/).filter(Boolean)) {
    const next = line ? `${line} ${word}` : word;
    if (cells(next) <= width) { line = next; continue; }
    if (line) out.push(line);
    line = cells(word) <= width ? word : fit(word, width);
  }
  if (line) out.push(line);
  return out;
}
/** Cells a line takes. */
export const lineCells = (line: Line) => line.reduce((n, span) => n + cells(span.text), 0);
/** A line cut to `width` cells, with … where it's cut. */
export function clip(line: Line, width: number): Line {
  const out: Line = [];
  let left = width;
  for (const span of line) {
    if (left <= 0) break;
    const w = cells(span.text);
    if (w <= left) { out.push(span); left -= w; continue; }
    out.push({ ...span, text: fit(span.text, left) });
    break;
  }
  return out;
}

/** Text where a `code span` is in the code color, without its backticks, and the rest in `fg`. */
export function spans(text: string, fg: string = ink.muted): Line {
  return text.split(/(`[^`]*`)/).filter(Boolean).map(part => part.startsWith('`') && part.endsWith('`') && part.length > 1
    ? { text: part.slice(1, -1), fg: ink.code } : { text: part, fg });
}

/** The one title: what's selected, or what a pane is about. */
export const title = (text: string, width: number): Line => [{ text: fit(text, width), fg: ink.strong, bold: true }];

/**
 * A section's label: its name in capitals, muted, and a rule on to the
 * edge. What's at the `end` goes after the rule, muted: column names, or
 * what the section measures.
 */
export function section(name: string, width: number, end = ''): Line {
  const head = name.toUpperCase(), tail = end ? ` ${end}` : '';
  const room = width - cells(head) - cells(tail) - 1;
  if (room < 2) return clip([{ text: head, fg: ink.muted }, ...(end ? [{ text: `  ${end}`, fg: ink.muted }] : [])], width);
  return [{ text: head, fg: ink.muted }, { text: ` ${'─'.repeat(room)}`, fg: ink.rule }, ...(tail ? [{ text: tail, fg: ink.muted }] : [])];
}

/**
 * Labels and their values, as a card has them: labels muted in a column as
 * wide as the longest, values beside them, wrapped under themselves. A value
 * is text, or spans for one with parts, which isn't wrapped but cut.
 */
export function fields(entries: [label: string, value: string | Line][], width: number): Line[] {
  const column = Math.min(12, Math.max(0, ...entries.map(([label]) => cells(label)))) + 2, room = Math.max(1, width - column);
  return entries.flatMap(([label, value]): Line[] => {
    const lead: Span = { text: fit(label, column - 2).padEnd(column), fg: ink.muted };
    if (typeof value !== 'string') return [[lead, ...clip(value, room)]];
    const [first = '', ...rest] = wrap(value, room);
    return [[lead, { text: first, fg: ink.text }], ...rest.map(part => [{ text: ' '.repeat(column) }, { text: part, fg: ink.text }])];
  });
}

/**
 * A note about the rest, or a hint: muted, with `code spans` in the code
 * color, wrapped to the width between words. A code span stays whole on a
 * line, cut only when it's wider than one.
 */
export function note(text: string, width: number, fg: string = ink.muted): Line[] {
  const lines: Line[] = [];
  let line: Line = [], used = 0;
  for (const token of text.match(/`[^`]*`\S*|\S+/g) ?? []) {
    const [, code, after = ''] = /^`([^`]*)`(\S*)$/.exec(token) ?? [];
    const parts: Span[] = code === undefined ? [{ text: token, fg }] : [{ text: code, fg: ink.code }, ...(after ? [{ text: after, fg }] : [])];
    const w = parts.reduce((n, part) => n + cells(part.text), 0);
    if (used && used + 1 + w > width) { lines.push(line); line = []; used = 0; }
    if (used) { line.push({ text: ' ', fg }); used++; }
    const placed = clip(parts, width - used);
    line.push(...placed); used += lineCells(placed);
  }
  if (line.length) lines.push(line);
  return lines;
}
/** A command on a line of its own, to copy, in the code color. */
export const command = (text: string, width: number): Line => [{ text: fit(text, width), fg: ink.code }];

/** Keys and what they do, as a bar along the bottom: each key in the code color, what it does muted. Cut to the width. */
export function keys(pairs: [key: string, does: string][], width: number): Line {
  return clip(pairs.flatMap(([key, does], i): Line => [...(i ? [{ text: '  ' }] : []), { text: key, fg: ink.code }, { text: ` ${does}`, fg: ink.muted }]), width);
}
