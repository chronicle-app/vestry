import { bytes, clean, count, glyphs, plural, screen } from '../output/index.js';
import { LABEL, STATES, stateOf, type Choice, type Choices, type Effective, type Shares, type State } from './choices.js';
import { join } from 'node:path';
import { monthName, monthOf, own, profile, type Profile } from './profile.js';
import type { Folder } from './walk.js';

export interface Rect { x: number; y: number; w: number; h: number }
/**
 * A tile or row: a folder, or a file. Inside a card, a folder's own files are
 * drawn together as one block, `files`.
 */
export type Item = { type: 'folder'; folder: Folder } | { type: 'files'; folder: Folder } | { type: 'file'; folder: Folder; name: string; size: number; minutes: number };
/** What sets a tile's size: the bytes in it, or how many files. */
export type Measure = 'bytes' | 'files';

export const itemSize = (item: Item) => item.type === 'file' ? item.size : item.type === 'files' ? item.folder.ownBytes : item.folder.bytes;
export const itemCount = (item: Item) => item.type === 'file' ? 1 : item.type === 'files' ? item.folder.ownFiles : item.folder.files;
/** Where it is on disk: the folder, or the file. A folder's files together are the folder. */
export const itemPath = (item: Item) => item.type === 'file' ? join(item.folder.path, item.name) : item.folder.path;
/** Tells items apart, for selection and expanded rows. */
export const itemKey = (item: Item) => item.type === 'files' ? `${item.folder.path}\0files` : itemPath(item);
/** A folder's own files, one item each, largest first. */
export const filesOf = (folder: Folder): Item[] => folder.entries.map(([name, size, minutes]) => ({ type: 'file', folder, name, size, minutes }));
export const measured = (item: Item, measure: Measure) => measure === 'files' ? itemCount(item) : itemSize(item);
/** A size as a tile says it: bytes, or a count of files. */
export const sizeLabel = (n: number, measure: Measure) => measure === 'files' ? `${count(n)} ${plural('files', n)}` : bytes(n);
/** Whether enter opens it: bundles, other drives, and files stay one tile. */
export const opens = (item: Item) => item.type === 'folder' && item.folder.kind === 'folder';
/** A folder's files together go by how many there are. */
export const itemName = (item: Item) => item.type === 'file' ? clean(item.name) : item.type === 'files' ? `${count(item.folder.ownFiles)} ${plural('files', item.folder.ownFiles)}` : clean(item.folder.name);
const largest = (measure: Measure) => (a: Item, b: Item) => measured(b, measure) - measured(a, measure) || itemSize(b) - itemSize(a);

// A folder can hold thousands of files, so what it holds is worked out once per folder and measure.
const held = { bytes: new WeakMap<Folder, Item[]>(), files: new WeakMap<Folder, Item[]>() };
/** What a folder holds, its folders and files together, largest first by the measure. Don't change what it returns. */
export function itemsOf(view: Folder, measure: Measure = 'bytes'): Item[] {
  const known = held[measure].get(view);
  if (known) return known;
  const items = [...view.children.map((folder): Item => ({ type: 'folder', folder })), ...filesOf(view)].sort(largest(measure));
  held[measure].set(view, items);
  return items;
}
/** A folder's folders, and its own files together as one item, as `--json` sums up a folder. */
export function partsOf(view: Folder, measure: Measure = 'bytes'): Item[] {
  const items: Item[] = view.children.map(folder => ({ type: 'folder', folder }));
  if (view.ownFiles) items.push({ type: 'files', folder: view });
  return items.sort(largest(measure));
}
/** The mark recorded right on an item: a folder, a file, or a folder's files together. */
export const markOf = (choices: Choices, item: Item) => item.type === 'files' ? choices.get(item.folder.path, true) : choices.get(itemPath(item));
/** An item's choice, and where it comes from. */
export const chosenOf = (choices: Choices, item: Item): Effective => item.type === 'file' ? choices.effectiveFile(item.folder, item.name) : choices.effective(item.folder, item.type === 'files');

const sum = (values: number[]) => values.reduce((a, b) => a + b, 0);

/**
 * Squarified treemap (Bruls, Huizing, van Wijk): weights, largest first, as
 * rectangles as close to square as they can be. A terminal cell is about
 * twice as tall as it is wide, so rows count `aspect` times. Edges are
 * rounded to whole cells, so neighbors meet without gaps or overlaps.
 */
export function squarify(weights: number[], rect: Rect, aspect = 2): Rect[] {
  const total = sum(weights);
  if (!weights.length || total <= 0 || rect.w <= 0 || rect.h <= 0) return weights.map(() => ({ x: rect.x, y: rect.y, w: 0, h: 0 }));
  let x = 0, y = 0, w = rect.w, h = rect.h * aspect;
  const areas = weights.map(v => Math.max(v, total * 1e-9) * (w * h) / total), out: Rect[] = [];
  // How far from square the worst rectangle in a row is, from the row's total and its smallest and largest.
  const worst = (s: number, lo: number, hi: number, side: number) => Math.max(side * side * hi / (s * s), s * s / (side * side * lo));
  for (let i = 0; i < areas.length;) {
    const side = Math.min(w, h);
    let s = areas[i], lo = s, hi = s, j = i + 1;
    for (; j < areas.length; j++) {
      const a = areas[j], more = s + a, low = Math.min(lo, a), high = Math.max(hi, a);
      if (worst(more, low, high, side) > worst(s, lo, hi, side)) break;
      s = more; lo = low; hi = high;
    }
    const row = areas.slice(i, j);
    if (w >= h) {
      const across = s / h;
      let at = y;
      for (const r of row) { out.push({ x, y: at, w: across, h: r / across }); at += r / across; }
      x += across; w -= across;
    } else {
      const down = s / w;
      let at = x;
      for (const r of row) { out.push({ x: at, y, w: r / down, h: down }); at += r / down; }
      y += down; h -= down;
    }
    i = j;
  }
  return out.map(r => {
    const x0 = Math.round(r.x), x1 = Math.round(r.x + r.w), y0 = Math.round(r.y / aspect), y1 = Math.round((r.y + r.h) / aspect);
    return { x: rect.x + x0, y: rect.y + y0, w: x1 - x0, h: y1 - y0 };
  });
}

/**
 * Which items get a tile: each with room for at least `minArea` cells, up to
 * `max`, largest first. What's smaller is `hidden`, and takes its share of the
 * room together in a last tile, index -1, when it adds up to anything.
 */
export function place(sizes: number[], rect: Rect, minArea: number, max = Infinity): { tiles: { index: number; rect: Rect }[]; hidden: number[] } {
  const all = sizes.map((_, i) => i);
  if (!sizes.length || rect.w < 1 || rect.h < 1) return { tiles: [], hidden: all };
  const weights = sum(sizes) > 0 ? sizes : sizes.map(() => 1), total = sum(weights), area = rect.w * rect.h;
  let shown = 0;
  while (shown < weights.length && shown < max && weights[shown] / total * area >= minArea) shown++;
  const hidden = all.slice(shown);
  if (!shown) return { tiles: [{ index: -1, rect }], hidden };
  const list = all.slice(0, shown).map(index => ({ index, weight: weights[index] })), rest = sum(hidden.map(i => weights[i]));
  // Last, however much it is, so it fills what's left after the smallest tiles.
  if (rest > 0) list.push({ index: -1, weight: rest });
  const rects = squarify(list.map(l => l.weight), rect);
  return { tiles: list.map((l, i) => ({ index: l.index, rect: rects[i] })), hidden };
}

/**
 * Colors carry the choice; an inherited one is the same hue, darker. Green is
 * kept for what's accessioned; what's only marked to take in is a cooler color. A tile
 * with nothing recorded on it or inside it is in fog: dark and stippled. Any
 * choice or note, there or inside, clears the fog.
 */
export const COLORS = { accessioned: '#2f7d3a', accession: '#1f6f8b', unsure: '#a07c18', ignore: '#4a4e57', 'dispose-later': '#a33a3a', explored: '#3b3b3b', fog: '#232323', closed: '#1a1a1a' } as const;
/** Text on tiles: a shade lighter than the screen's own, since it sits on color. */
export const TEXT = '#f2f2f2', DIM = '#b8b8b8', FOG_TEXTURE = '#3a3a3a';
/** The selection where the arrow keys act is blue, in the outline or on the map. Where they don't, it's gray. */
export const FOCUS = screen.selection.focus, RESTING = screen.selection.resting;
/** A mark for accession is a plan, so it points on: the check is kept for what's in the catalog. */
export const TAKEN = '✓';
export const GLYPH: Record<Choice, string> = { accession: '→', unsure: '!', ignore: '·', 'dispose-later': '✗' };
/** On a tile with a note, before the note or in its place. */
export const NOTE = '✎';
const FOG = '░';

export function shade(hex: string, factor: number): string {
  const n = parseInt(hex.slice(1), 16), part = (shift: number) => Math.min(255, Math.round(((n >> shift) & 255) * factor)).toString(16).padStart(2, '0');
  return `#${part(16)}${part(8)}${part(0)}`;
}
export const tint = (effective: Effective & { choice: Choice }) => effective.source === 'inherited' ? shade(COLORS[stateOf(effective)!], 0.6) : COLORS[stateOf(effective)!];
/** What a state is called in the legend. */
const STATE_LABEL: Record<State, string> = { ...LABEL, accessioned: 'accessioned' };

/**
 * What the map's colors show:
 * - choice: what you decided, and fog where nothing's recorded.
 * - progress: how much of each folder is decided, filled from the bottom like a gauge.
 * - type: what the files are. A choice keeps the color bright, or fades it.
 * - age: when the files were last changed, sepia to blue.
 * - fog: fog of war. A tile shows nothing but its size until you've looked at it.
 */
export type MapStyle = 'choice' | 'progress' | 'type' | 'age' | 'fog';
export const MAP_STYLES: { style: MapStyle; says: string }[] = [
  { style: 'choice', says: 'Map by mark, with fog where nothing\'s surveyed' },
  { style: 'progress', says: 'Map by progress: how much of each folder is decided' },
  { style: 'type', says: 'Map by file type. Accession stays bright, ignore and dispose later fade' },
  { style: 'age', says: 'Map by when files last changed: sepia is old, blue is recent' },
  { style: 'fog', says: 'Map as fog of war: a tile shows once you\'ve looked at it' },
];
export interface PaintOptions {
  measure: Measure; touched: Set<string>; style?: MapStyle;
  /** For progress: the bytes under each choice within each folder. */
  inside?: Map<Folder, Shares>;
  /** For age: the months the colors run across. */
  axis?: { from: number; to: number };
  /** For fog of war: the items you've looked at, by key. */
  seen?: Set<string>;
  /** Whether the arrow keys move on the map. The selected tile is blue then, and gray while they move in the outline. */
  focused?: boolean;
}

/** Kinds of file, by extension, and their colors: none green, red, or amber, which are the choices'. */
export const KINDS: { kind: string; color: string; extensions: Set<string> }[] = [
  { kind: 'photos', color: '#3d6fb0', extensions: new Set(['jpg', 'jpeg', 'heic', 'png', 'gif', 'cr2', 'cr3', 'nef', 'arw', 'dng', 'raw', 'orf', 'raf', 'tif', 'tiff', 'psd', 'webp']) },
  { kind: 'video', color: '#7d55b0', extensions: new Set(['mov', 'mp4', 'm4v', 'avi', 'mts', 'mkv', '3gp', 'wmv']) },
  { kind: 'audio', color: '#a8508f', extensions: new Set(['mp3', 'm4a', 'aac', 'flac', 'wav', 'aiff', 'ogg', 'm4p']) },
  { kind: 'documents', color: '#2f8a96', extensions: new Set(['pdf', 'doc', 'docx', 'pages', 'odt', 'rtf', 'txt', 'md', 'tex', 'key', 'ppt', 'pptx', 'xls', 'xlsx', 'numbers', 'csv', 'eml', 'emlx', 'mbox']) },
  { kind: 'code', color: '#5d6f8f', extensions: new Set(['js', 'ts', 'py', 'rb', 'c', 'h', 'cpp', 'java', 'go', 'rs', 'swift', 'php', 'cs', 'json', 'html', 'css', 'map', 'jsx', 'tsx', 'lock']) },
  { kind: 'archives', color: '#8a6a48', extensions: new Set(['zip', 'dmg', 'pkg', 'iso', 'tar', 'gz', 'tgz', '7z', 'rar', 'exe', 'msi', 'bz2']) },
];
export const MIXED = '#4c4c58';
/** Sepia for the oldest files, slate, then blue for the newest. */
export const AGES = ['#6e5232', '#505a64', '#2f74c0'];

const extension = (name: string) => { const dot = name.lastIndexOf('.'); return dot > 0 ? name.slice(dot + 1).toLowerCase() : ''; };
const profileOf = (item: Item): Profile => item.type === 'files' ? own(item.folder) : item.type === 'folder' ? profile(item.folder)
  : { types: new Map([[extension(item.name), { files: 1, bytes: item.size }]]), months: new Map([[monthOf(item.minutes * 60000), 1]]) };
/** The kind most of a tile's bytes are, at least 40% of them, or mixed. */
export function kindOf(item: Item): { kind: string; color: string } {
  const by = new Map<string, number>();
  let total = 0;
  for (const [type, { bytes }] of profileOf(item).types) {
    total += bytes;
    const kind = KINDS.find(k => k.extensions.has(type));
    if (kind) by.set(kind.kind, (by.get(kind.kind) ?? 0) + bytes);
  }
  const [best, most] = [...by].reduce((b, e) => e[1] > b[1] ? e : b, ['', 0]);
  return best && most >= total * 0.4 ? KINDS.find(k => k.kind === best)! : { kind: 'mixed', color: MIXED };
}
/** The month half a tile's files were last changed by. */
export function middleMonth(item: Item): number | undefined {
  const months = [...profileOf(item).months].sort((a, b) => a[0] - b[0]), half = months.reduce((n, [, c]) => n + c, 0) / 2;
  let seen = 0;
  for (const [month, n] of months) { seen += n; if (seen >= half) return month; }
  return undefined;
}
const mix = (a: string, b: string, t: number) => {
  const [x, y] = [a, b].map(h => parseInt(h.slice(1), 16));
  const part = (shift: number) => Math.round(((x >> shift) & 255) * (1 - t) + ((y >> shift) & 255) * t).toString(16).padStart(2, '0');
  return `#${part(16)}${part(8)}${part(0)}`;
};
export function ageColor(month: number | undefined, axis?: { from: number; to: number }): string {
  if (month === undefined || !axis) return MIXED;
  const t = Math.max(0, Math.min(1, (month - axis.from) / Math.max(1, axis.to - axis.from)));
  return t < 0.5 ? mix(AGES[0], AGES[1], t * 2) : mix(AGES[1], AGES[2], (t - 0.5) * 2);
}

export type Direction = 'left' | 'right' | 'up' | 'down';
/**
 * The tile next to `from` in a direction: of those past its edge, one beside
 * it, then the closest, then the one in line with its name, which is at its
 * top left. Down from a wide tile goes to the one under its name.
 */
export function nearest<T extends { rect: Rect }>(tiles: T[], from: Rect, direction: Direction): T | undefined {
  const across = direction === 'left' || direction === 'right';
  let best: T | undefined, score = Infinity;
  for (const tile of tiles) {
    const r = tile.rect;
    const gap = direction === 'right' ? r.x - (from.x + from.w) : direction === 'left' ? from.x - (r.x + r.w)
      : direction === 'down' ? r.y - (from.y + from.h) : from.y - (r.y + r.h);
    if (gap < 0) continue;
    const [start, end, a, b] = across ? [r.y, r.y + r.h, from.y, from.y + from.h] : [r.x, r.x + r.w, from.x, from.x + from.w];
    const at = across ? a : a + 1, off = at < start ? start - at : at >= end ? at - end + 1 : 0;
    const s = (start < b && a < end ? 0 : 1e6) + gap * 1e3 + off;
    if (s < score) { score = s; best = tile; }
  }
  return best;
}

/** A line saying what the map's colors mean, `width` cells wide at most. */
export function legend(style: MapStyle, width: number, axis?: { from: number; to: number }, draw?: DrawStyle): Run[] {
  const d = drawingOf(draw), key = (text: string) => ({ text: ` ${text}   `, fg: screen.ink.muted, bg: '' });
  const swatch = (bg: string, text: string, fog = false): Run[] => {
    if (d.fill === 'shade' || d.fill === 'none' || d.fill === 'tint') {
      const choice = STATES.find(c => COLORS[c] === bg);
      const mark = !choice ? fog ? (d.ascii ? '. ' : '· ') : '  ' : d.fill === 'shade' ? (d.ascii ? PLAIN_TEXTURES : TEXTURES)[choice].repeat(2) : d.ascii ? '--' : '──';
      return [{ text: mark, fg: choice ? d.fill === 'shade' && !d.ascii ? '#a8a8a8' : BRIGHT[choice] : FOG_DOT, bg: choice || fog ? '' : bg }, key(text)];
    }
    if (d.fill === 'hatch' && (bg === COLORS['dispose-later'] || bg === COLORS.unsure)) return [{ text: bg === COLORS['dispose-later'] ? '╱╱' : '╌╌', fg: shade(bg, 1.35), bg: shade(bg, 0.45) }, key(text)];
    return [{ text: fog ? '░░' : '  ', fg: FOG_TEXTURE, bg }, key(text)];
  };
  const choices = STATES.flatMap(state => swatch(COLORS[state], STATE_LABEL[state]));
  const runs: Run[] = style === 'choice' ? [...choices, ...swatch(COLORS.explored, 'looked at'), ...swatch(COLORS.fog, 'unsurveyed', true)]
    : style === 'progress' ? [...choices, ...swatch(COLORS.fog, 'unsurveyed', true)]
    : style === 'type' ? [...KINDS.flatMap(k => swatch(k.color, k.kind)), ...swatch(MIXED, 'mixed')]
    : style === 'age' ? axis ? [{ text: `${monthName(axis.from).slice(0, 4)} `, fg: DIM, bg: '' },
      ...Array.from({ length: 16 }, (_, i) => ({ text: ' ', fg: TEXT, bg: ageColor(axis.from + (axis.to - axis.from) * i / 15, axis) })),
      { text: ` ${monthName(axis.to).slice(0, 4)}   `, fg: DIM, bg: '' }, { text: 'year half the files are from', fg: DIM, bg: '' }] : []
    : [...choices, ...swatch(COLORS.fog, 'not looked at yet', true)];
  const line = clip(merge(runs), width);
  return d.ascii ? line.map(run => ({ ...run, text: [...run.text].map(c => TO_ASCII[c] ?? c).join('') })) : line;
}

/**
 * How a tile looks. `bg` fills it, with `texture` stippled over it as fog.
 * `bands` fill it from the bottom instead, each color its share, the rest fog.
 * `bar` colors its first line, for a choice made right there. `hidden` shows
 * nothing but fog. `extra` follows the size.
 */
export interface Look { bg: string; texture?: string; bands?: [string, number][]; bar?: string; fg: string; dim: string; chosen: Effective; note?: string; hidden?: boolean; extra?: string }
export function look(item: Item, choices: Choices, options: PaintOptions): Look {
  const files = item.type === 'files', chosen = chosenOf(choices, item), note = markOf(choices, item)?.note;
  const base = { fg: TEXT, dim: DIM, chosen, note };
  if (item.type === 'folder' && (item.folder.kind === 'mount' || item.folder.kind === 'unreadable')) return { ...base, bg: COLORS.closed };
  // Something recorded here or inside: a choice or a note.
  const marked = !!chosen.choice || !!note || !files && options.touched.has(itemPath(item));
  const style = options.style ?? 'choice';
  if (style === 'progress') {
    if (chosen.choice) return { ...base, bg: tint(chosen as Effective & { choice: Choice }) };
    const shares = item.type === 'folder' ? options.inside?.get(item.folder) : undefined, total = itemSize(item);
    const bands = !shares || !total ? [] : STATES.filter(c => shares[c]).map(c => [COLORS[c], shares[c] / total] as [string, number]);
    const done = bands.reduce((n, [, share]) => n + share, 0);
    return { ...base, bg: COLORS.fog, texture: FOG_TEXTURE, bands, ...(done && { extra: `${Math.max(1, Math.floor(done * 100))}% surveyed` }) };
  }
  if (style === 'type' || style === 'age') {
    const month = style === 'age' ? middleMonth(item) : undefined;
    const hue = style === 'type' ? kindOf(item).color : ageColor(month, options.axis);
    // Accession leaves the color bright, and ignore and dispose later fade it. Fog dims what nobody's looked at.
    const level = chosen.choice === 'accession' ? 1 : chosen.choice === 'unsure' ? 0.75 : chosen.choice === 'ignore' ? 0.45 : chosen.choice === 'dispose-later' ? 0.38 : marked ? 0.75 : 0.55;
    return {
      ...base, bg: shade(hue, level), ...(!marked && { texture: shade(hue, 0.8) }),
      ...(chosen.choice && chosen.source === 'own' && { bar: COLORS[chosen.choice] }),
      ...((chosen.choice === 'ignore' || chosen.choice === 'dispose-later') && { fg: '#a8a8a8', dim: '#8a8a8a' }),
      ...(month !== undefined && { extra: monthName(month).slice(0, 4) }),
    };
  }
  const hidden = style === 'fog' && !marked && !options.seen?.has(itemKey(item));
  if (chosen.choice) return { ...base, bg: tint(chosen as Effective & { choice: Choice }) };
  return marked ? { ...base, bg: COLORS.explored } : { ...base, bg: COLORS.fog, texture: FOG_TEXTURE, hidden };
}

/** Cells a character takes: wide for CJK and emoji, none for joiners and combining marks. */
function cells(cp: number): number {
  if (cp >= 0x300 && cp <= 0x36f || cp === 0x200d || cp >= 0xfe00 && cp <= 0xfe0f) return 0;
  if (cp >= 0x1100 && cp <= 0x115f || cp >= 0x2e80 && cp <= 0xa4cf || cp >= 0xac00 && cp <= 0xd7a3 || cp >= 0xf900 && cp <= 0xfaff
    || cp >= 0xfe30 && cp <= 0xfe4f || cp >= 0xff00 && cp <= 0xff60 || cp >= 0xffe0 && cp <= 0xffe6 || cp >= 0x1f300 && cp <= 0x1faff || cp >= 0x20000 && cp <= 0x3fffd) return 2;
  return 1;
}
export const widthOf = (text: string) => sum([...text].map(c => cells(c.codePointAt(0)!)));

export interface Cell { ch: string; fg: string; bg: string; bold?: boolean }
export interface Run { text: string; fg: string; bg: string; bold?: boolean }
/** Runs joined where they look the same, so a line is a few pieces of text rather than one per cell. */
export function merge(runs: Run[]): Run[] {
  const out: Run[] = [];
  for (const run of runs) {
    const last = out.at(-1);
    // A space shows only its background, so it joins whatever's before it on the same background.
    if (last && last.bg === run.bg && (last.fg === run.fg && !!last.bold === !!run.bold || !run.text.trim())) out[out.length - 1] = { ...last, text: last.text + run.text };
    else if (run.text) out.push(run);
  }
  return out;
}
/** A line cut or padded to exactly `width` cells, so panes side by side line up. */
export function clip(runs: Run[], width: number): Run[] {
  const out: Run[] = [];
  let used = 0;
  for (const run of runs) {
    const w = widthOf(run.text);
    if (used + w <= width) { out.push(run); used += w; continue; }
    let text = '';
    for (const c of run.text) { const n = cells(c.codePointAt(0)!); if (used + n > width) break; text += c; used += n; }
    if (text) out.push({ ...run, text });
    break;
  }
  if (used < width) out.push({ text: ' '.repeat(width - used), fg: TEXT, bg: '' });
  return out;
}
export interface Painted { rows: Run[][]; tiles: { index: number; rect: Rect }[]; hidden: number[] }

/**
 * How tiles are drawn, apart from what their colors mean. Each has an edge (a
 * blank gap, a half-cell seam, lines shared between neighbors, a box each, or
 * corners only), a fill (solid, shaded top to bottom, a dark tint, shade
 * characters, hatching, or none), and a place for names (a tile's first line,
 * or set into its top border).
 */
export type DrawStyle = 'blocks' | 'seams' | 'cushions' | 'lines' | 'cards' | 'roundlines' | 'tabs' | 'spaced' | 'spacedflush' | 'spacedcorner' | 'outlines' | 'filled' | 'windows'
  | 'brackets' | 'shades' | 'hatching' | 'ascii';
type Fill = 'solid' | 'gradient' | 'tint' | 'shade' | 'hatch' | 'none';
/**
 * `round` rounds shared lines where they only turn. A box can be `spaced` a
 * cell from its neighbors, carry its name on a `tab`, go `dashed` while
 * nothing's decided, or be a `window` with a title bar. `inside: 'blocks'`
 * draws what's in a box as solid tiles rather than more boxes. A `bright`
 * selection keeps its shape and turns white; otherwise it's heavy. A `flush`
 * name starts right after the box's corner, or in place of it.
 */
interface Drawing {
  edge: 'gap' | 'half' | 'shared' | 'box' | 'corners'; fill: Fill; ascii?: boolean;
  round?: boolean; spaced?: boolean; tab?: boolean; dashed?: boolean; window?: boolean; inside?: 'blocks'; selected?: 'bright'; flush?: 'edge' | 'corner';
}
const DRAWINGS: Record<DrawStyle, Drawing> = {
  blocks: { edge: 'gap', fill: 'solid' },
  seams: { edge: 'half', fill: 'solid' },
  cushions: { edge: 'gap', fill: 'gradient' },
  lines: { edge: 'shared', fill: 'tint' },
  cards: { edge: 'box', fill: 'tint' },
  roundlines: { edge: 'shared', fill: 'tint', round: true, selected: 'bright' },
  tabs: { edge: 'box', fill: 'tint', tab: true, selected: 'bright' },
  spaced: { edge: 'box', fill: 'tint', spaced: true, inside: 'blocks', selected: 'bright' },
  spacedflush: { edge: 'box', fill: 'tint', spaced: true, inside: 'blocks', selected: 'bright', flush: 'edge' },
  spacedcorner: { edge: 'box', fill: 'tint', spaced: true, inside: 'blocks', selected: 'bright', flush: 'corner' },
  outlines: { edge: 'box', fill: 'none', dashed: true, selected: 'bright' },
  filled: { edge: 'box', fill: 'solid', spaced: true, inside: 'blocks', selected: 'bright' },
  windows: { edge: 'box', fill: 'tint', window: true, inside: 'blocks', selected: 'bright' },
  brackets: { edge: 'corners', fill: 'none' },
  shades: { edge: 'gap', fill: 'shade' },
  hatching: { edge: 'gap', fill: 'hatch' },
  ascii: { edge: 'shared', fill: 'shade', ascii: true },
};
/** The first is how the map is drawn; v steps through the rest. */
export const DRAW_STYLES: { style: DrawStyle; name: string; says: string }[] = [
  { style: 'spacedflush', name: 'Spaced, flush', says: 'Spaced cards with the name right after the corner' },
  { style: 'blocks', name: 'Blocks', says: 'Solid tiles with a blank gap between' },
  { style: 'seams', name: 'Seams', says: 'Solid tiles, half a cell apart' },
  { style: 'cushions', name: 'Cushions', says: 'Tiles shaded from light at the top to dark at the bottom' },
  { style: 'lines', name: 'Lines', says: 'Borders shared between neighbors, joined where they meet, names set into them' },
  { style: 'cards', name: 'Cards', says: 'A rounded box for each tile' },
  { style: 'roundlines', name: 'Rounded lines', says: 'Lines shared between neighbors and joined, rounded where they only turn' },
  { style: 'tabs', name: 'Tabs', says: 'A rounded box for each tile, its name on a tab in the border' },
  { style: 'spaced', name: 'Spaced cards', says: 'Rounded boxes a cell apart, with what\'s inside them as solid tiles' },
  { style: 'spacedcorner', name: 'Spaced, name in the corner', says: 'Spaced cards with the name in place of the top-left corner, in line with the border below' },
  { style: 'outlines', name: 'Outlines', says: 'Rounded outlines in the state\'s color, dashed where nothing\'s decided' },
  { style: 'filled', name: 'Filled cards', says: 'Solid tiles inside a rounded outline, a cell apart' },
  { style: 'windows', name: 'Windows', says: 'A rounded box with a title bar in the state\'s color, what\'s inside below it' },
  { style: 'brackets', name: 'Brackets', says: 'Corners only, with the state in the text\'s color' },
  { style: 'shades', name: 'Shades', says: 'Texture instead of color: █ accessioned, ▓ take in, ▒ unsure, ┄ ignore, ░ dispose later, dots for fog' },
  { style: 'hatching', name: 'Hatching', says: 'Color, with dispose later struck through and unsure dashed' },
  { style: 'ascii', name: 'ASCII', says: 'Plain characters only: + - | borders, @ accessioned, # take in, = unsure, - ignore, / dispose later' },
];
export const drawingOf = (style: DrawStyle = 'spacedflush') => DRAWINGS[style];

// Box drawing by which sides a cell joins: up 1, right 2, down 4, left 8.
const LIGHT = [' ', '╵', '╶', '└', '╷', '│', '┌', '├', '╴', '┘', '─', '┴', '┐', '┤', '┬', '┼'];
const HEAVY = [' ', '╹', '╺', '┗', '╻', '┃', '┏', '┣', '╸', '┛', '━', '┻', '┓', '┫', '┳', '╋'];
const PLAIN = [' ', '|', '-', '+', '|', '|', '+', '+', '-', '+', '-', '+', '+', '+', '+', '+'];
const ROUND = { tl: '╭', tr: '╮', bl: '╰', br: '╯', h: '─', v: '│' }, THICK = { tl: '┏', tr: '┓', bl: '┗', br: '┛', h: '━', v: '┃' };
const DASHED = { tl: '╭', tr: '╮', bl: '╰', br: '╯', h: '┄', v: '┆' };
/** Shared lines that only turn, rounded: up and right, right and down, up and left, down and left. */
const TURNS: Record<number, string> = { 3: '╰', 6: '╭', 9: '╯', 12: '╮' };
const TEXTURES: Record<State, string> = { accessioned: '█', accession: '▓', unsure: '▒', ignore: '┄', 'dispose-later': '░' }, PLAIN_TEXTURES: Record<State, string> = { accessioned: '@', accession: '#', unsure: '=', ignore: '-', 'dispose-later': '/' };
/** In ASCII, the few other characters the map uses. */
const TO_ASCII: Record<string, string> = { '…': '~', '→': '>', '✓': '+', '✗': 'x', '✎': '*', '❯': '>', '░': '.', '·': '.', '█': '@', '▓': '#', '▒': '=', '┄': '-', '▌': '|', '▀': '-', '▘': "'", '▖': '.', '▗': '.', '▝': "'" };
/** Choices as text colors, light enough to read on the terminal's background. */
const BRIGHT: Record<State, string> = { accessioned: '#7cc77f', accession: '#6fc3d6', unsure: '#e0b84a', ignore: '#a8a8a8', 'dispose-later': '#e07a7a' };
/** What's in the catalog, as text: green, which is never a mark. And a mark to take a place in, which is a plan and not done. */
export const ACCESSIONED_TEXT = BRIGHT.accessioned, PLAN_TEXT = BRIGHT.accession;
const FOG_DOT = '#4e4e4e';
/** Quarter-cell specks, for what's too small to draw one by one. */
const SPECKS = ['▖', '▝', '▗', '▘'];
/** A tile's state as a color for lines and text, where no fill carries it. */
const ink = (seen: Look) => seen.chosen.choice ? seen.chosen.source === 'inherited' ? shade(BRIGHT[stateOf(seen.chosen)!], 0.72) : BRIGHT[stateOf(seen.chosen)!]
  : seen.texture ? '#5c5c5c' : '#a0a0a0';
/** Where a tile's name goes, what's below it for files, and where what's inside it is laid out. */
interface Frame { label: { x: number; y: number; w: number; inset: boolean; fill: Fill; edge: string; tab?: boolean; window?: boolean; flush?: boolean }; inside: Rect; region: Rect }

/**
 * The map of one folder: a tile per item, each with what's inside it drawn
 * within when there's room (folders as tiles, loose files as a list), as rows
 * of colored runs. `tiles` is where each top-level tile landed.
 */
export function paint(items: Item[], selected: number, width: number, height: number, choices: Choices, options: PaintOptions & { draw?: DrawStyle }): Painted {
  const { measure } = options, d = drawingOf(options.draw);
  const grid: Cell[][] = Array.from({ length: height }, () => Array.from({ length: width }, () => ({ ch: ' ', fg: TEXT, bg: '' })));
  const on = (x: number, y: number) => x >= 0 && y >= 0 && x < width && y < height;
  const each = (r: Rect, f: (x: number, y: number) => void) => { for (let y = Math.max(0, r.y); y < Math.min(height, r.y + r.h); y++) for (let x = Math.max(0, r.x); x < Math.min(width, r.x + r.w); x++) f(x, y); };
  const fill = (r: Rect, bg: string, fog = false) => each(r, (x, y) => { grid[y][x] = fog ? { ch: FOG, fg: FOG_TEXTURE, bg } : { ch: ' ', fg: TEXT, bg }; });
  /** Take the texture off a run of cells inside a tile, keeping their color, so text on it reads cleanly. */
  const clear = (x: number, y: number, w: number) => {
    for (let i = x; i < Math.min(x + w, width); i++) if (on(i, y)) grid[y][i] = { ch: ' ', fg: TEXT, bg: grid[y][i].bg };
  };
  /** Text from x, cut with … to max cells, over whatever background is there unless `bg` is given. Returns where it ended. */
  const write = (x: number, y: number, max: number, text: string, fg: string, bold = false, bg?: string) => {
    if (max < 1 || !on(x, y)) return x;
    let chars = [...text];
    if (widthOf(text) > max) {
      const kept: string[] = [];
      for (const c of chars) { if (widthOf(kept.join('') + c) > max - 1) break; kept.push(c); }
      chars = [...kept, '…'];
    }
    for (const c of chars) {
      const n = cells(c.codePointAt(0)!);
      if (n === 0) { if (x > 0) grid[y][x - 1].ch += c; continue; }
      if (!on(x, y)) break;
      const under = bg ?? grid[y][x].bg;
      grid[y][x] = { ch: c, fg, bg: under, bold };
      if (n === 2 && on(x + 1, y)) grid[y][x + 1] = { ch: '', fg, bg: under, bold };
      x += n;
    }
    return x;
  };

  // Lines shared between neighbors, joined where they meet. Each tile adds its own; they're drawn once all have.
  const joins = new Uint8Array(width * height), lineColor: string[] = [], linePriority = new Uint8Array(width * height);
  const line = (x0: number, y0: number, x1: number, y1: number, color: string, priority: number) => {
    const across = y0 === y1;
    for (let x = x0, y = y0; across ? x <= x1 : y <= y1; across ? x++ : y++) {
      if (!on(x, y)) continue;
      const i = y * width + x;
      joins[i] |= across ? (x > x0 ? 8 : 0) | (x < x1 ? 2 : 0) : (y > y0 ? 1 : 0) | (y < y1 ? 4 : 0);
      if (priority >= linePriority[i]) { linePriority[i] = priority; lineColor[i] = color; }
    }
  };
  // Names and lists go on last, over fills and lines.
  const texts: (() => void)[] = [];

  /** A tile's inside, filled the drawing's way. */
  const body = (r: Rect, seen: Look, kind: Fill = d.fill) => {
    if (r.w < 1 || r.h < 1) return;
    const choice = seen.chosen.choice, solid = () => {
      fill(r, seen.bg, !!seen.texture);
      if (seen.texture) each(r, (x, y) => { if (grid[y][x].ch === FOG) grid[y][x].fg = seen.texture!; });
      // Cells from the bottom left, row by row upward, each band its share of them.
      const total = r.w * r.h;
      let at = 0;
      for (const [color, share] of seen.bands ?? []) {
        const end = Math.min(total, at + Math.round(share * total));
        for (; at < end; at++) grid[r.y + r.h - 1 - Math.floor(at / r.w)][r.x + at % r.w] = { ch: ' ', fg: TEXT, bg: kind === 'tint' ? shade(color, 0.6) : color };
      }
    };
    // Fog as a sparse field of dots, every fourth cell, rows offset.
    const dots = (bg: string) => each(r, (x, y) => { grid[y][x] = { ch: (x + (y % 2) * 2) % 4 ? ' ' : '·', fg: FOG_DOT, bg }; });
    switch (kind) {
      case 'solid': return solid();
      case 'gradient': {
        solid();
        // Light at the top, dark at the bottom, like a cushion lit from above.
        each(r, (x, y) => {
          const f = 1.25 - 0.55 * (y - r.y) / Math.max(1, r.h - 1), cell = grid[y][x];
          grid[y][x] = { ...cell, bg: cell.bg && shade(cell.bg, f), fg: cell.ch === FOG ? shade(cell.fg, f) : cell.fg };
        });
        return;
      }
      case 'tint':
        if (seen.texture && !seen.bands?.length) return dots('');
        fill(r, shade(seen.bg, 0.5));
        if (seen.bands?.length) solid();
        return;
      case 'shade': {
        if (!choice) return seen.texture ? dots('') : fill(r, '');
        const ch = (d.ascii ? PLAIN_TEXTURES : TEXTURES)[stateOf(seen.chosen)!], fg = d.ascii ? ink(seen) : seen.chosen.source === 'inherited' ? '#6a6a6a' : '#a8a8a8';
        return each(r, (x, y) => { grid[y][x] = { ch, fg, bg: '' }; });
      }
      case 'hatch': {
        if (choice !== 'dispose-later' && choice !== 'unsure') return solid();
        // Dispose later struck through, unsure dashed, on a darker ground of the same color.
        const ch = choice === 'dispose-later' ? '╱' : '╌', fg = shade(seen.bg, 1.35), bg = shade(seen.bg, 0.45);
        return each(r, (x, y) => { grid[y][x] = { ch, fg, bg }; });
      }
      case 'none': return fill(r, '');
    }
  };
  /** Half a cell of a tile's color along its right and bottom edge, so tiles sit half a cell apart. */
  const seam = (inner: Rect, gap: string) => {
    const right = inner.x + inner.w, bottom = inner.y + inner.h;
    for (let y = inner.y; y < bottom; y++) if (on(right, y) && grid[y][right - 1].bg) grid[y][right] = { ch: '▌', fg: grid[y][right - 1].bg, bg: gap };
    for (let x = inner.x; x < right; x++) if (on(x, bottom) && grid[bottom - 1][x].bg) grid[bottom][x] = { ch: '▀', fg: grid[bottom - 1][x].bg, bg: gap };
    if (on(right, bottom) && grid[bottom - 1][right - 1].bg) grid[bottom][right] = { ch: '▘', fg: grid[bottom - 1][right - 1].bg, bg: gap };
  };
  /** Draw a tile's edge and fill, and say where its name and contents go. Inner tiles are drawn dimmer. */
  const frame = (rect: Rect, seen: Look, isSelected: boolean, inner: boolean, gap: string): Frame | undefined => {
    // What's inside a box may be solid tiles instead of more boxes.
    const blocks = inner && d.inside === 'blocks', kind = blocks ? 'gap' : d.edge, fillKind: Fill = blocks ? 'solid' : d.fill;
    // Lines take the state's color; around a solid fill, a lighter shade of it.
    const edge = isSelected ? options.focused ? '#ffffff' : '#d0d0d0' : fillKind === 'solid' && kind === 'box' ? shade(seen.bg, inner ? 1.3 : 1.6) : inner ? shade(ink(seen), 0.75) : ink(seen);
    const empty = { ...rect, w: 0, h: 0 }, labelOf = (x: number, y: number, w: number, inset: boolean, extra: Partial<Frame['label']> = {}) => ({ x, y, w, inset, fill: fillKind, edge, ...extra });
    if (kind === 'shared') {
      if (rect.w < 1 || rect.h < 1) return undefined;
      const x0 = rect.x, y0 = rect.y, x1 = rect.x + rect.w, y1 = rect.y + rect.h, priority = isSelected ? 3 : inner ? 1 : 2;
      line(x0, y0, x1, y0, edge, priority); line(x0, y1, x1, y1, edge, priority); line(x0, y0, x0, y1, edge, priority); line(x1, y0, x1, y1, edge, priority);
      const inside = { x: x0 + 1, y: y0 + 1, w: rect.w - 1, h: rect.h - 1 };
      body(inside, seen, fillKind);
      return { label: inner ? labelOf(x0 + 1, y0 + 1, rect.w - 1, false) : labelOf(x0 + 2, y0, rect.w - 3, true), inside, region: rect };
    }
    if (kind === 'box') {
      // Spaced, the last column and row are a gap.
      const r = d.spaced ? { x: rect.x, y: rect.y, w: rect.w - 1, h: rect.h - 1 } : rect;
      if (r.w < 1 || r.h < 1) return undefined;
      // Too small for a box with some of a name in it: a block, solid so it shows even where the drawing only tints.
      if (r.w < 6 || r.h < (inner ? 3 : 2)) { body(r, seen, fillKind === 'tint' ? 'solid' : fillKind); return { label: labelOf(r.x, r.y, r.w, false), inside: empty, region: empty }; }
      const g = isSelected && d.selected !== 'bright' ? THICK : d.dashed && seen.texture && !isSelected ? DASHED : ROUND;
      const x1 = r.x + r.w - 1, y1 = r.y + r.h - 1;
      const put = (x: number, y: number, ch: string) => { if (on(x, y)) grid[y][x] = { ch, fg: edge, bg: gap }; };
      const window = d.window && r.h >= 5 && r.w >= 8;
      const inside = window ? { x: r.x + 1, y: r.y + 3, w: r.w - 2, h: r.h - 4 } : { x: r.x + 1, y: r.y + 1, w: r.w - 2, h: r.h - 2 };
      body(inside, seen, fillKind);
      for (let x = r.x + 1; x < x1; x++) { put(x, r.y, g.h); put(x, y1, g.h); }
      for (let y = r.y + 1; y < y1; y++) { put(r.x, y, g.v); put(x1, y, g.v); }
      put(r.x, r.y, g.tl); put(x1, r.y, g.tr); put(r.x, y1, g.bl); put(x1, y1, g.br);
      if (window) {
        // A title bar under the top border, and a rule under it.
        put(r.x, r.y + 2, '├'); put(x1, r.y + 2, '┤');
        for (let x = r.x + 1; x < x1; x++) put(x, r.y + 2, '─');
        return { label: labelOf(r.x + 1, r.y + 1, r.w - 2, false, { window: true }), inside, region: inside };
      }
      // The name after `╭─ `, right after `╭`, or where `╭` would be; at least one `─` is left before `╮`.
      const lead = d.flush === 'corner' ? 0 : d.flush === 'edge' ? 1 : 2;
      return { label: labelOf(r.x + lead, r.y, r.w - lead - 2, true, { tab: d.tab, flush: !!d.flush }), inside, region: inside };
    }
    // The last column and row are a gap, so neighbors read apart.
    const box = { x: rect.x, y: rect.y, w: rect.w - 1, h: rect.h - 1 };
    if (box.w < 1 || box.h < 1) return undefined;
    body(box, seen, fillKind);
    if (kind === 'half') seam(box, gap);
    if (kind === 'corners') {
      const x1 = box.x + box.w - 1, y1 = box.y + box.h - 1, put = (x: number, y: number, ch: string) => { if (on(x, y)) grid[y][x] = { ch, fg: edge, bg: grid[y][x].bg }; };
      put(box.x, box.y, '┌'); if (box.w > 1) put(x1, box.y, '┐');
      if (box.h > 1) { put(box.x, y1, '└'); if (box.w > 1) put(x1, y1, '┘'); }
      const inside = { x: box.x + 1, y: box.y + 1, w: box.w - 2, h: box.h - 2 };
      return { label: labelOf(box.x + (box.w > 2 ? 1 : 0), box.y, box.w > 2 ? box.w - 2 : box.w, false), inside, region: inside };
    }
    const inside = { x: box.x, y: box.y + 1, w: box.w, h: box.h - 1 };
    return { label: labelOf(box.x, box.y, box.w, false), inside, region: inside };
  };
  /**
   * A tile's name, size, and note on its label line, or set into its border.
   * The ✎ always shows when there's a note. Returns whether the size fit.
   */
  const title = (at: Frame['label'], head: string, size: string | undefined, seen: Look, isSelected: boolean, inner: boolean) => {
    if (at.w < 1) return false;
    // Filled tiles take the look's text colors. With no fill, the name carries the state; on a tint or texture, it's plain.
    const filled = at.fill === 'solid' || at.fill === 'gradient' || at.fill === 'hatch';
    const plainInk = filled ? inner ? seen.dim : seen.fg
      : at.fill === 'none' || inner ? shade(ink(seen), inner ? 0.85 : 1) : seen.chosen.choice || !seen.texture ? TEXT : '#8a8a8a';
    const fg = isSelected ? options.focused ? '#ffffff' : TEXT : plainInk, dim = isSelected ? options.focused ? '#ffffff' : DIM : inner ? plainInk : filled ? seen.dim : DIM;
    // A window's title bar is the state's color; a choice made right here can color the name's line.
    const bg = isSelected ? options.focused ? FOCUS : RESTING : at.window ? seen.bar ?? (seen.texture ? '#262626' : seen.bg) : seen.bar && !inner ? seen.bar : undefined;
    if (at.inset) {
      // Set into the border: a space either side, so the line breaks around it, or on a tab: ┤ name ├.
      // A tab only where there's room for a name on it.
      const tabbed = at.tab && at.w >= 6, tab = tabbed ? 2 : 0, room = at.w - tab;
      const before = at.flush ? '' : ' ', text = `${before}${head} `, withSize = size ? `${before}${head}  ${size} ` : text, note = seen.note === undefined ? '' : `${NOTE} `;
      const shown = widthOf(withSize) + widthOf(note) <= room ? withSize : text;
      let end = tabbed ? write(at.x, at.y, 1, '┤', at.edge) : at.x;
      end = write(end, at.y, room, shown, fg, !inner, bg);
      if (note && end + 2 <= at.x + room) end = write(end, at.y, 2, note, fg, false, bg);
      if (tabbed) write(end, at.y, 1, '├', at.edge);
      return shown === withSize;
    }
    if (bg) { for (let x = at.x; x < at.x + at.w; x++) if (on(x, at.y)) grid[at.y][x] = { ch: ' ', fg, bg }; }
    else clear(at.x, at.y, at.w);
    const end = at.x + at.w, reserve = seen.note === undefined ? 0 : 2;
    let x = write(at.x, at.y, at.w - reserve, head, fg, !inner), fits = false;
    if (size && x + 2 + widthOf(size) <= end - reserve) { x = write(x + 2, at.y, end - reserve - x - 2, size, dim); fits = true; }
    if (seen.note !== undefined && end - x - 1 >= 1) write(x + 1, at.y, end - x - 1, end - x - 1 >= 4 ? `${NOTE} ${clean(seen.note)}` : NOTE, fg);
    return fits;
  };
  /** Whether a drawing gives a tile's last column and row to the gap after it, which leaves nothing of a tile one cell thick. */
  const gapped = (kind: Drawing['edge']) => kind === 'gap' || kind === 'half' || kind === 'corners' || kind === 'box' && !!d.spaced;
  /**
   * A tile one cell thick, with no room for its gap or a name, as a line half
   * a cell thick in its color: on the left of a column, the top of a row. It
   * still shows that something takes that room.
   */
  const sliver = (r: Rect, seen: Look, isSelected: boolean) => {
    const ch = r.w === 1 && r.h === 1 ? '▘' : r.w === 1 ? '▌' : '▀';
    const fg = isSelected ? options.focused ? '#ffffff' : '#d0d0d0' : seen.texture ? FOG_DOT : shade(seen.bg, 1.4);
    each(r, (x, y) => { grid[y][x] = { ch, fg, bg: grid[y][x].bg }; });
  };
  const thin = (r: Rect) => r.w === 1 || r.h === 1;
  /**
   * What's too small to draw one by one, together: specks a quarter of a cell,
   * over the room it takes. Lit when the selection is one of them.
   */
  const dust = (r: Rect, lit: boolean) => {
    const fg = lit ? options.focused ? '#5b8fd9' : '#d0d0d0' : '#3a3a3a';
    each(r, (x, y) => { grid[y][x] = { ch: SPECKS[(x * 5 + y * 3) % SPECKS.length], fg, bg: grid[y][x].bg }; });
  };
  /** A tile too small for a box or a name, lit as the selection. */
  const lit = (r: Rect) => each(r, (x, y) => { grid[y][x] = { ch: ' ', fg: TEXT, bg: options.focused ? FOCUS : '#d0d0d0' }; });
  // An accession's own folder leads with its number, which says more than a glyph and can't be taken for a mark.
  const glyph = (chosen: Effective, own = false) => chosen.source === 'accessioned' ? `${chosen.number} ` : chosen.number ? (own ? '' : `${TAKEN} `)
    : chosen.choice && (!own || chosen.source === 'own') ? `${GLYPH[chosen.choice]} ` : '';

  const area = d.edge === 'shared' ? { x: 0, y: 0, w: width - 1, h: height - 1 } : { x: 0, y: 0, w: width, h: height };
  // Every item with room for a cell gets a tile, smaller and smaller. What's smaller still is specks.
  const top = place(items.map(item => measured(item, measure)), area, 1);
  for (const tile of top.tiles) {
    if (tile.index === -1) { dust(tile.rect, top.hidden.includes(selected)); continue; }
    const item = items[tile.index], isSelected = tile.index === selected, seen = look(item, choices, options);
    if (gapped(d.edge) && thin(tile.rect)) { sliver(tile.rect, seen, isSelected); continue; }
    const at = frame(tile.rect, seen, isSelected, false, '');
    // Fog of war: a tile you haven't looked at shows only its shape.
    if (!at || seen.hidden && !isSelected) continue;
    // Too small for a box: a block with no name.
    if (!at.region.w || !at.region.h) { if (isSelected) lit({ ...tile.rect, w: Math.max(1, tile.rect.w - 1), h: Math.max(1, tile.rect.h - 1) }); continue; }
    const size = sizeLabel(measured(item, measure), measure) + (seen.extra ? `  ${seen.extra}` : '');
    const head = `${isSelected && options.focused ? `${glyphs.pointer} ` : ''}${glyph(seen.chosen)}${itemName(item)}`;
    const opensHere = opens(item) && at.region.h >= (d.edge === 'shared' ? 4 : 3) && at.region.w >= 7;
    texts.push(() => {
      const fits = title(at.label, head, size, seen, isSelected, false);
      if (!fits && at.inside.h >= 1 && !opensHere) { clear(at.inside.x, at.inside.y, at.inside.w); write(at.inside.x, at.inside.y, at.inside.w, size, at.label.fill === 'solid' || at.label.fill === 'gradient' || at.label.fill === 'hatch' ? seen.dim : DIM); }
    });
    if (!opensHere) continue;

    // One level down, inside the tile: what it holds, smaller and smaller.
    const inside = itemsOf(item.folder, measure);
    // Between what's inside: a darker shade of the tile, or for filled cards, the card's own color.
    const between = d.fill === 'shade' || d.fill === 'none' || d.fill === 'tint' ? '' : seen.bands?.length ? COLORS.closed
      : d.inside === 'blocks' && d.fill === 'solid' ? seen.bg : shade(seen.bg, 0.55);
    if (d.edge !== 'shared' && at.region.w > 0) fill(at.region, between);
    const level = place(inside.map(i => measured(i, measure)), at.region, 1);
    const blocks = d.inside === 'blocks' || d.edge === 'gap', right = at.region.x + at.region.w, bottom = at.region.y + at.region.h;
    for (const sub of level.tiles) {
      if (sub.index === -1) { dust(sub.rect, false); continue; }
      const child = inside[sub.index], there = look(child, choices, options);
      if (gapped(blocks ? 'gap' : d.edge) && thin(sub.rect)) { sliver(sub.rect, there, false); continue; }
      // Blocks keep a gap after each, to the right and below. Along the card's right and bottom they reach a
      // cell further, so the gap falls on its edge and they sit as close to it there as on the left and top.
      const rect = blocks ? { ...sub.rect, w: sub.rect.w + (sub.rect.x + sub.rect.w === right ? 1 : 0), h: sub.rect.h + (sub.rect.y + sub.rect.h === bottom ? 1 : 0) } : sub.rect;
      const box = frame(rect, there, false, true, between);
      if (!box || there.hidden) continue;
      // A name where there's room to read some of it. Only a choice made right there gets a glyph; one passed down shows in the color.
      if (box.label.w >= 4) texts.push(() => title(box.label, `${glyph(there.chosen, true)}${itemName(child)}`, undefined, there, false, true));
    }
  }

  // Lines, joined, then names and lists over everything.
  for (let i = 0; i < joins.length; i++) if (joins[i]) {
    const x = i % width, y = Math.floor(i / width);
    const heavy = linePriority[i] === 3 && d.selected !== 'bright';
    const ch = d.ascii ? PLAIN[joins[i]] : d.round && !heavy && TURNS[joins[i]] ? TURNS[joins[i]] : (heavy ? HEAVY : LIGHT)[joins[i]];
    grid[y][x] = { ch, fg: lineColor[i], bg: grid[y][x].bg };
  }
  for (const text of texts) text();
  if (d.ascii) for (const row of grid) for (const cell of row) cell.ch = [...cell.ch].map(c => TO_ASCII[c] ?? c).join('');

  const rows = grid.map(row => {
    const runs: Run[] = [];
    for (const cell of row) {
      const last = runs.at(-1);
      if (last && last.fg === cell.fg && last.bg === cell.bg && !!last.bold === !!cell.bold) last.text += cell.ch;
      else runs.push({ text: cell.ch, fg: cell.fg, bg: cell.bg, ...(cell.bold && { bold: true }) });
    }
    return runs;
  });
  return { rows, tiles: top.tiles, hidden: top.hidden };
}
