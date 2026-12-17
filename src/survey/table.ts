import { bytes, clean, count, screen, tilde, truncatePath } from '../output/index.js';
import { LABEL, type Choices, type Effective } from './choices.js';
import { notable, NOISE, type Guess, type Guesser } from './guess.js';
import { ACCESSIONED_TEXT, COLORS, GLYPH, PLAN_TEXT, TAKEN, NOTE, chosenOf, filesOf, itemKey, markOf, itemName, itemSize, itemCount, itemsOf, widthOf, type Item, type Measure, type Run } from './layout.js';
import { fit, profileOf } from './preview.js';
import { monthOf } from './profile.js';
import type { Folder } from './walk.js';

/** A line of the outline: what it shows, how deep, and the tree lines to its left. */
export interface Row { item: Item; key: string; depth: number; lasts: boolean[]; expandable: boolean; expanded: boolean }

/** Whether a row opens to show more rows: a folder shows its folders and files. */
export const expandable = (item: Item) => item.type === 'files' || item.type === 'folder' && item.folder.kind === 'folder' && (item.folder.children.length > 0 || item.folder.ownFiles > 0);

/** The rows shown: the root, then whatever's inside each open row, largest first. */
export function rowsOf(root: Folder, expanded: Set<string>, measure: Measure): Row[] {
  const out: Row[] = [];
  const visit = (item: Item, depth: number, lasts: boolean[]) => {
    const key = itemKey(item), can = expandable(item), open = can && expanded.has(key);
    out.push({ item, key, depth, lasts, expandable: can, expanded: open });
    if (!open) return;
    const inside = item.type === 'files' ? filesOf(item.folder) : itemsOf(item.folder, measure);
    inside.forEach((child, i) => visit(child, depth + 1, [...lasts, i === inside.length - 1]));
  };
  visit({ type: 'folder', folder: root }, 0, []);
  return out;
}

const LEVELS = '▁▂▃▄▅▆▇█';
const { ink, selection } = screen;
// Tree lines and dots are structure. Something not worth keeping as it is reads muted, its timeline faint; one worth a look, bright.
const LINES = ink.faint, SURE = ink.success, UNSURE = ink.warning, NOISY = ink.muted, ACTIVE = ink.text, QUIET = ink.muted, DOTS = ink.rule, DIM = ink.muted, TEXT = ink.text;
const BADGE: Record<string, string> = { accession: 'TAKE IN', unsure: 'UNSURE', ignore: 'IGNORE', 'dispose-later': 'DISPOSE' };
/** An inherited choice as a word: the badge's hue, light enough to read on the terminal's background. */
const WORD: Record<string, string> = { accession: PLAN_TEXT, unsure: ink.warning, ignore: ink.muted, 'dispose-later': ink.danger };

interface Columns { name: number; size: number; files: number; guess: number; time: number; decide: number; narrow: boolean }
/**
 * Column widths for a table `width` cells wide, adding up to it. Narrow, it's
 * a name, a size, and a mark. Wider, files and a guess join it and the
 * timeline gets what's left; files, then guess, give way to the timeline.
 */
function columns(width: number): Columns {
  if (width < 64) return { name: Math.max(6, width - 7 - 3 - 4), size: 7, files: 0, guess: 0, time: 0, decide: 3, narrow: true };
  const c: Columns = { name: Math.min(46, Math.max(24, Math.floor(width * 0.32))), size: 8, files: 8, guess: 19, time: 0, decide: 9, narrow: false };
  // Every column after the name has two cells before it.
  const left = () => width - c.name - (c.size + 2) - (c.files && c.files + 2) - (c.guess && c.guess + 2) - (c.decide + 2) - 2;
  if (left() < 12) c.files = 0;
  if (left() < 12) c.guess = 0;
  c.time = left() >= 12 ? left() : 0;
  if (!c.time) c.name += Math.max(0, left() + 2);
  return c;
}

/** Year marks for the timeline's header: as often as fits, every 1, 2, 5, 10, or 20 years. */
function ticks(from: number, to: number, width: number): string {
  const months = to - from + 1, step = [1, 2, 5, 10, 20].find(years => years * 12 * width / months >= 5) ?? 50;
  const line = Array(width).fill(' ');
  for (let year = Math.ceil(from / 12); year * 12 <= to; year++) {
    if (year % step) continue;
    const x = Math.floor((year * 12 - from) * width / months), label = `╵${String(year % 100).padStart(2, '0')}`;
    if (x + label.length <= width && line.slice(Math.max(0, x - 1), x + label.length).every(c => c === ' ')) [...label].forEach((c, i) => { line[x + i] = c; });
  }
  return line.join('');
}

/** A row's files by month, on the table's shared axis, as one line: dots where it has none. */
function timeline(months: Map<number, number>, from: number, to: number, width: number, color: string, bg: string): Run[] {
  const length = to - from + 1, counts = new Array(width).fill(0);
  for (const [month, n] of months) if (month >= from && month <= to) counts[Math.min(width - 1, Math.floor((month - from) * width / length))] += n;
  const most = Math.max(1, ...counts);
  // A quiet month still shows beside a busy one: the height is the square root of the share.
  return counts.map((n, x) => n ? { text: LEVELS[Math.min(7, Math.max(0, Math.ceil(Math.sqrt(n / most) * 8) - 1))], fg: color, bg }
    : { text: x % 2 ? ' ' : '·', fg: DOTS, bg });
}

export interface TableContext {
  choices: Choices; guess: Guesser; measure: Measure; touched: Set<string>;
  /** The table's shared time axis, in months. */
  axis?: { from: number; to: number };
  /** False for a column you've left: its cursor shows dim, where you went from. */
  active?: boolean;
}

/** How many folders below this one, up to four levels down, have a guess worth a look. Remembered per folder. */
const inside = new WeakMap<Guesser, WeakMap<Folder, number>>();
function notableInside(folder: Folder, guess: Guesser, depth = 0): number {
  const known = inside.get(guess) ?? new WeakMap<Folder, number>();
  inside.set(guess, known);
  if (depth === 0 && known.has(folder)) return known.get(folder)!;
  let n = 0;
  if (depth < 4) for (const child of folder.children) n += (notable(guess({ type: 'folder', folder: child })) ? 1 : 0) + notableInside(child, guess, depth + 1);
  if (depth === 0) known.set(folder, n);
  return n;
}

/**
 * The outline as rows of colored runs: a header of column names and year
 * marks, then the rows from `scroll`, the one at `cursor` highlighted.
 */
export function paintTable(rows: Row[], cursor: number, scroll: number, width: number, height: number, context: TableContext): Run[][] {
  const { choices, guess, measure, touched, axis, active = true } = context, c = columns(width), out: Run[][] = [];
  const cell = (text: string, w: number, fg: string, bg: string, align: 'left' | 'right' = 'left', bold = false): Run => {
    const shown = fit(text, w), pad = ' '.repeat(Math.max(0, w - widthOf(shown)));
    return { text: align === 'right' ? pad + shown : shown + pad, fg, bg, ...(bold && { bold: true }) };
  };
  const gap = (bg: string): Run => ({ text: '  ', fg: TEXT, bg });

  out.push([cell('', c.name, DIM, ''), gap(''), cell('size', c.size, DIM, '', 'right'),
    ...(c.files ? [gap(''), cell('files', c.files, DIM, '', 'right')] : []), ...(c.guess ? [gap(''), cell('guess', c.guess, DIM, '')] : []),
    ...(c.time ? [gap(''), cell(axis ? ticks(axis.from, axis.to, c.time) : '', c.time, DIM, '')] : []), gap(''), cell(c.narrow ? '' : 'decide', c.decide, DIM, '')]);

  for (const [i, row] of rows.slice(scroll, scroll + height - 1).entries()) {
    const selected = scroll + i === cursor, bg = selected ? active ? selection.focus : selection.resting : '', item = row.item;
    const guessed: Guess | undefined = item.type === 'folder' && row.depth === 0 ? undefined : guess(item);
    const noisy = !!guessed && NOISE.has(guessed.label);
    const mark = markOf(choices, item);
    const runs: Run[] = [];

    // The tree: lines, the arrow for an open or closed row, the name, and ✎ for a note.
    // Rows deeper than the column has room for show only their nearest levels, after …
    const levels = row.lasts.slice(-Math.max(1, Math.floor((c.name - 12) / 3)));
    const lines = (levels.length < row.lasts.length ? '…' : '') + levels.map((last, level) => level === levels.length - 1 ? (last ? '└─ ' : '├─ ') : (last ? '   ' : '│  ')).join('');
    const arrow = row.expandable ? (row.expanded ? '▼ ' : '▶ ') : '  ';
    const note = mark?.note ? ` ${NOTE}` : '', room = Math.max(1, c.name - widthOf(lines + arrow));
    // The root is a path, cut in the middle so the folder it names still shows. ✎ follows the name.
    const name = (row.depth === 0 ? truncatePath(tilde(clean(item.folder.path)), room - widthOf(note)) : fit(itemName(item), room - widthOf(note))) + note;
    const nameColor = selected ? selection.text : noisy ? NOISY : TEXT;
    runs.push({ text: lines, fg: LINES, bg }, { text: arrow, fg: selected ? selection.text : TEXT, bg });
    runs.push(cell(name, room, nameColor, bg, 'left', item.type === 'folder' && !noisy));

    runs.push(gap(bg), cell(bytes(itemSize(item)), c.size, selected ? selection.text : DIM, bg, 'right'));
    if (c.files) runs.push(gap(bg), cell(item.type === 'file' ? '' : count(itemCount(item)), c.files, selected ? selection.text : DIM, bg, 'right'));
    if (c.guess) {
      const many = !guessed && row.expandable && !row.expanded && item.type === 'folder' ? notableInside(item.folder, guess) : 0;
      if (guessed) {
        const sure = guessed.confidence.toFixed(2), label = fit(guessed.label, c.guess - 5);
        runs.push(gap(bg), { text: label.padEnd(c.guess - 4), fg: selected ? selection.text : noisy ? NOISY : TEXT, bg },
          { text: sure, fg: selected ? selection.text : guessed.confidence >= 0.85 ? SURE : guessed.confidence >= 0.5 ? UNSURE : NOISY, bg });
      } else runs.push(gap(bg), cell(many ? `★ ${count(many)} inside` : '', c.guess, selected ? selection.text : UNSURE, bg));
    }
    if (c.time) {
      const months = item.type === 'file' ? new Map([[monthOf(item.minutes * 60000), 1]]) : profileOf(item).months;
      runs.push(gap(bg), ...(axis ? timeline(months, axis.from, axis.to, c.time, notable(guessed) ? ACTIVE : noisy ? ink.faint : QUIET, bg) : [cell('', c.time, DIM, bg)]));
    }

    // Decide: a choice made here is a badge; one passed down is the word, in its color. Narrow, each is its glyph.
    const chosen: Effective = chosenOf(choices, item);
    const below = !chosen.choice && item.type === 'folder' && touched.has(item.folder.path) ? choices.under(item.folder.path).filter(m => m.path !== item.folder.path).length : 0;
    runs.push(gap(bg));
    if (chosen.source === 'accessioned') {
      // In the catalog: its number as a badge, in the color that's only ever that.
      const badge = c.narrow ? TAKEN : chosen.number!;
      runs.push({ text: ` ${badge} `, fg: selection.text, bg: COLORS.accessioned, bold: true }, cell('', c.decide - widthOf(badge) - 2, TEXT, bg));
    } else if (chosen.choice && chosen.source === 'own') {
      const badge = c.narrow ? GLYPH[chosen.choice] : BADGE[chosen.choice];
      runs.push({ text: ` ${badge} `, fg: selection.text, bg: COLORS[chosen.choice], bold: true }, cell('', c.decide - widthOf(badge) - 2, TEXT, bg));
    } else if (chosen.choice) runs.push(cell(c.narrow ? ` ${chosen.number ? TAKEN : GLYPH[chosen.choice]}` : chosen.number ?? LABEL[chosen.choice], c.decide, selected ? selection.text : chosen.number ? ACCESSIONED_TEXT : WORD[chosen.choice], bg));
    else runs.push(cell(!below ? '' : c.narrow ? ' ·' : `${count(below)} inside`, c.decide, selected ? selection.text : DIM, bg));
    out.push(runs);
  }
  return out;
}
