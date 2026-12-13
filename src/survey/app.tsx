import { Box, Text, render, useApp, useWindowSize } from 'ink';
import { useEffect, useMemo, useRef, useState } from 'react';
import { ScreenRow, lookOf, useKeys } from '../output/ink.js';
import { ago, bytes, clean, count, date, day, duration, pathArg, plural, screen, tilde, truncatePath, type ScreenLine, type Span } from '../output/index.js';
import { LABEL, tally, touched, type Choice } from './choices.js';
import { Exports, exportLines } from './exports.js';
import { guessByName } from './guess.js';
import { ACCESSIONED_TEXT as ACCESSIONED_INK, DRAW_STYLES, GLYPH, PLAN_TEXT, TAKEN, MAP_STYLES, NOTE, chosenOf, clip, itemKey, markOf, itemName, itemPath, itemCount, itemSize, itemsOf, legend, merge, nearest, paint, widthOf, type Direction, type DrawStyle, type Item, type MapStyle, type Measure, type Run } from './layout.js';
import { created as createdAt, fit, heads, previewLines, span as monthsSpan, type Head, type Line as PaneLine } from './preview.js';
import { profile } from './profile.js';
import { openOutside, search, type Found } from './search.js';
import { paintTable, rowsOf, type Row } from './table.js';
import type { Folder, WalkProgress } from './walk.js';
import type { Session } from './index.js';

/** `searched` is the query `found` answers; while it differs from `query`, a search is running. */
interface Searching { query: string; typing: boolean; found: Found; searched: string; cursor: number }
/** The outline: which of its rows are open, by key, and the row the cursor is on. */
interface Tree { expanded: Set<string>; cursor: string }

const KINDS: Record<string, string> = { folder: 'folder', bundle: 'bundle', mount: 'another drive', unreadable: 'can\'t read', files: 'files', file: 'file' };
/** A file's type from its name: `PDF file`, or just `file`. */
const typeOf = (name: string) => { const dot = name.lastIndexOf('.'); return dot > 0 && name.length - dot <= 9 ? `${clean(name.slice(dot + 1)).toUpperCase()} file` : 'file'; };
const month = (ms: number) => day(new Date(ms)).slice(0, 7);
/** When a folder's files are from: a month, or the first and last. */
const span = (oldest?: number, newest?: number) => oldest === undefined || newest === undefined ? '' : month(oldest) === month(newest) ? month(oldest) : `${month(oldest)} to ${month(newest)}`;
const { fields, ink, selection, spans, title } = screen;
/** A choice's color as text. */
const CHOICE_INK: Record<Choice, string> = { accession: PLAN_TEXT, unsure: ink.warning, ignore: ink.muted, 'dispose-later': ink.danger };
/** The keys and what they do, the ones that move first: in the outline, or on the map when the arrows move there. `map` is whether there's a map to tab to. */
const keys = (wide: boolean, measure: Measure, details: boolean, map: boolean, onMap: boolean, fixed = false): [string, string][] => ([
 
  ...(onMap ? [['←↑→↓', 'move on the map'], ['enter', 'go in'], ['esc', 'up'], ['tab', 'outline']] as [string, string][]
    : [['↑↓', 'move'], ['←→', 'close/open'], ['enter', 'go in'], ['esc', 'up'], ...(map ? [['tab', 'map']] as [string, string][] : [])] as [string, string][]),
  ['1', 'take in'], ['2', 'unsure'], ['3', 'ignore'], ['4', 'dispose later'], ['0', 'clear'], ['n', 'note'], ['z', 'undo'], ['u', 'unsurveyed'], ['t', wide ? 'map' : 'wide table'],
  ['m', 'map colors'], ['v V', 'map drawing'], ['/', 'search'], ['o', 'open'], ['O', 'show in Finder'], ['f', measure === 'bytes' ? 'by files' : 'by size'],
  ['space', details ? 'hide details' : 'details'], ['r', 'walk again'], ['q', 'quit']] as [string, string][]).filter(([key]) => !fixed || !FIXED_OFF.includes(key));
/** The keys that mark, open, or walk, which a fixed map has no use for. */
const FIXED_OFF = ['1', '2', '3', '4', '0', 'n', 'z', 'u', 'o', 'O', 'r'];
/** The keys a fixed map shows: it's the map alone. */
const FIXED_KEYS: [string, string][] = [['←↑→↓', 'move'], ['enter', 'go in'], ['esc', 'up'], ['space', 'details'], ['q', 'quit']];
const SEARCH_KEYS: [string, string][] = [['↑↓', 'move'], ['enter', 'show in the outline'], ['o', 'open'], ['O', 'show in Finder'], ['/', 'change search'], ['esc', 'close']];
const OPPOSITE: Record<Direction, Direction> = { left: 'right', right: 'left', up: 'down', down: 'up' };
/** The outline at first: the folder open, the cursor on the largest thing in it. */
const opened = (root: Folder, measure: Measure): Tree => {
  const first = itemsOf(root, measure)[0];
  return { expanded: new Set([root.path]), cursor: first ? itemKey(first) : root.path };
};
/** The folders from the walk's root down to this one. */
const lineage = (folder: Folder) => { const out: Folder[] = []; for (let at: Folder | undefined = folder; at; at = at.parent) out.unshift(at); return out; };

/** A piece of a line on screen. */
type Piece = Span;

/** Search results as rows: a heading, then size, date, and path, the selected one highlighted. */
function paintFound(searching: Searching, scroll: number, width: number, height: number): Run[][] {
  const { found, cursor, query } = searching, out: Run[][] = [];
  const heading = !query.trim() ? 'Type to search file and folder names' : searching.searched !== query.trim() ? 'Searching…' : !found.total ? `Nothing named like “${clean(query)}”`
    : `${count(found.total)} ${found.total === 1 ? 'match' : 'matches'} for “${clean(query)}”${found.total > found.items.length ? `, the ${count(found.items.length)} largest shown` : ''}`;
  out.push([{ text: fit(heading, width), fg: ink.muted, bg: '' }]);
  for (const [i, item] of found.items.slice(scroll, scroll + height - 1).entries()) {
    const selected = scroll + i === cursor, bg = selected ? selection.focus : '', fg = selected ? selection.text : ink.text;
    const when = item.type === 'file' ? date(new Date(item.minutes * 60000)) : 'folder';
    const where = truncatePath(tilde(clean(itemPath(item))) + (item.type === 'folder' ? '/' : ''), Math.max(10, width - 30));
    const line = `${bytes(itemSize(item)).padStart(8)}  ${when.padEnd(16)}  `;
    out.push([{ text: line, fg: selected ? selection.text : ink.muted, bg }, { text: fit(where, width - line.length).padEnd(width - line.length), fg, bg }]);
  }
  return out;
}

function App({ session }: { session: Session }) {
  const { exit } = useApp();
  const { columns: screenWidth, rows: screenHeight } = useWindowSize();
  const [walk, setWalk] = useState(session.walk);
  const [tree, setTree] = useState<Tree>(() => opened(session.walk.root, 'bytes'));
  const [wide, setWide] = useState(false);
  // A fixed map is the map alone, with the arrow keys on it. Space brings the details.
  const [details, setDetails] = useState(!session.fixed);
  const [searching, setSearching] = useState<Searching>();
  const [version, setVersion] = useState(0);
  const [note, setNote] = useState<string | undefined>();
  const [message, setMessage] = useState<string | undefined>();
  const [walking, setWalking] = useState<WalkProgress | undefined>();
  const [measure, setMeasure] = useState<Measure>('bytes');
  const fixed = session.fixed;
  const [style, setStyle] = useState<MapStyle>(fixed ? 'type' : 'choice');
  const [draw, setDraw] = useState<DrawStyle>('spacedflush');
  // Where the arrow keys move: the outline, or the map while it shows.
  const [focus, setFocus] = useState<'outline' | 'map'>(session.fixed ? 'map' : 'outline');
  // The time, so how long ago the walk was stays right while the survey is open.
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => { const timer = setInterval(() => setNow(Date.now()), 30000); return () => clearInterval(timer); }, []);
  // What Chronicle recognizes below the surveyed folder, and what it counted. A change redraws.
  const [, setChronicle] = useState(0);
  const exports = useMemo(() => new Exports(session.home, walk, () => setChronicle(n => n + 1)), [walk]);
  useEffect(() => { if (fixed) return; void exports.start(); return () => exports.close(); }, [exports]);
  const scanned = exports.scan.state === 'done';
  const guess = useMemo(() => (target: Item) => exports.guess(target) ?? guessByName(target), [exports, scanned]);
  // For the map as fog of war: what you've looked at. Standing on a folder shows what's in it.
  const looked = useRef(new Set<string>()), lookedIn = useRef(new WeakSet<Folder>());
  const [read, setRead] = useState<Head[] | 'reading'>();
  const reads = useRef(new Map<string, Head[]>());
  const scroll = useRef(0), foundScroll = useRef(0);
  // The last move on the map, so the opposite arrow goes back to where it came from.
  const lastMove = useRef<{ from: string; to: string; direction: Direction }>(undefined);
  const undo = useRef<{ path: string; files: boolean; choice: Choice | null; note: string | null; label: string }[]>([]);
  // The rows change only when a row opens or closes, so they're kept by the set of open rows.
  const outlines = useRef(new WeakMap<Set<string>, { root: Folder; measure: Measure; rows: Row[] }>());
  const rowsFor = (t: Tree) => {
    const known = outlines.current.get(t.expanded);
    if (known?.root === walk.root && known.measure === measure) return known.rows;
    const rows = rowsOf(walk.root, t.expanded, measure);
    outlines.current.set(t.expanded, { root: walk.root, measure, rows });
    return rows;
  };

  // Panes, left to right: the outline, the map, and the details. Narrower, the map goes.
  const width = Math.max(0, screenWidth - 1), height = Math.max(0, screenHeight - 3);
  const paneWidth = details ? Math.min(60, Math.max(34, Math.floor(width * 0.3))) : 0;
  const detailWidth = paneWidth && width - paneWidth - 2 >= 40 ? paneWidth : 0;
  const rest = detailWidth ? width - detailWidth - 2 : width;
  let treeWidth = wide ? rest : Math.min(48, Math.max(32, Math.floor(rest * 0.36))), mapWidth = wide || searching ? 0 : rest - treeWidth - 2;
  if (fixed) { treeWidth = 0; mapWidth = rest; }
  else if (mapWidth < 30) { mapWidth = 0; treeWidth = rest; }
  const onMap = focus === 'map' && mapWidth > 0;

  const rows = rowsFor(tree), cursor = Math.max(0, rows.findIndex(row => row.key === tree.cursor)), row = rows[cursor] as Row | undefined;
  const totals = useMemo(() => tally(session.choices, walk.root), [walk, version]);
  const seen = useMemo(() => touched(session.choices, walk.root), [walk, version]);
  const axis = useMemo(() => monthsSpan(profile(walk.root).months), [walk]);

  // Keep the cursor in view as it moves.
  const keep = (at: number, scroll: number, room: number) => at < scroll ? at : at >= scroll + room ? at - room + 1 : scroll;
  scroll.current = keep(cursor, Math.min(scroll.current, Math.max(0, rows.length - (height - 1))), height - 1);
  if (searching) foundScroll.current = keep(searching.cursor, foundScroll.current, height - 1);

  const item: Item | undefined = searching ? searching.found.items[searching.cursor] : row?.item;
  const key = item && itemKey(item);
  if (item) {
    looked.current.add(itemKey(item));
    for (let at: Folder | undefined = item.folder; at; at = at.parent) looked.current.add(at.path);
    if (item.type === 'folder' && !lookedIn.current.has(item.folder)) {
      lookedIn.current.add(item.folder);
      for (const inside of itemsOf(item.folder)) looked.current.add(itemKey(inside));
    }
  }

  // The map shows the folder that holds the cursor's row, that row's tile picked out. On the top row, it shows what's in it.
  const holder = !row || row.depth === 0 ? walk.root : row.item.type === 'folder' ? row.item.folder.parent ?? row.item.folder : row.item.folder;
  const tiles = useMemo(() => itemsOf(holder, measure), [holder, measure]);
  const picked = useMemo(() => !row || row.depth === 0 ? -1 : tiles.findIndex(i => itemKey(i) === row.key), [tiles, row?.key, row?.depth]);
  const painted = useMemo(() => mapWidth ? paint(tiles, picked, mapWidth, height - 1, session.choices,
    { measure, touched: seen, style, draw, inside: totals.inside, axis, seen: looked.current, focused: onMap }) : undefined,
    [tiles, picked, mapWidth, height, version, measure, seen, style, draw, totals, axis, style === 'fog' && key, onMap]);
  // The map's last line says what its colors mean, and how to move the arrow keys on or off it.
  const map = useMemo(() => {
    if (!painted) return [];
    const line = legend(style, mapWidth, axis, draw), used = widthOf(line.map(run => run.text).join('').trimEnd());
    const hint = onMap ? ' moves back' : ' moves here', room = mapWidth - used - 3 - hint.length;
    if (room < 2 || fixed) return [...painted.rows.map(merge), line];
    return [...painted.rows.map(merge), [...clip(line, used), { text: ' '.repeat(room), fg: ink.muted, bg: '' }, { text: 'tab', fg: ink.code, bg: '' }, { text: hint, fg: ink.muted, bg: '' }]];
  }, [painted, style, mapWidth, axis, draw, onMap]);
  const outline = useMemo(() => (searching ? paintFound(searching, foundScroll.current, treeWidth, height)
    : paintTable(rows, cursor, scroll.current, treeWidth, height, { choices: session.choices, guess, measure, touched: seen, axis, active: !onMap })).map(merge),
    [searching, rows, cursor, treeWidth, height, version, measure, seen, axis, guess, onMap]);

  // When a file was made, looked up once the selection rests on it.
  const [made, setMade] = useState<{ key: string; at?: number }>();
  useEffect(() => {
    if (!detailWidth || item?.type !== 'file' || !key || fixed) return;
    let current = true;
    const timer = setTimeout(() => void createdAt(itemPath(item)).then(at => { if (current) setMade({ key, at }); }), 150);
    return () => { current = false; clearTimeout(timer); };
  }, [detailWidth > 0, key]);
  // Text is read once the selection rests, and remembered while the survey is open.
  useEffect(() => {
    if (!detailWidth || !item || !key || fixed) return;
    const known = reads.current.get(key);
    if (known) return setRead(known);
    setRead('reading');
    let current = true;
    const timer = setTimeout(() => void heads(item).then(found => { reads.current.set(key, found); if (current) setRead(found); }), 150);
    return () => { current = false; clearTimeout(timer); };
  }, [detailWidth > 0, key, walk]);
  // Once the selection rests, Chronicle counts what the export it is, or is in, holds, while the details show.
  useEffect(() => {
    if (!detailWidth || !item || !scanned) return;
    const timer = setTimeout(() => exports.select(itemPath(item), item.type === 'files'), 400);
    return () => clearTimeout(timer);
  }, [detailWidth > 0, key, exports, scanned]);
  // While a count runs, the time it's taken ticks in the details.
  useEffect(() => {
    if (!exports.busy) return;
    const timer = setInterval(() => setChronicle(n => n + 1), 1000);
    return () => clearInterval(timer);
  }, [exports, exports.busy]);
  // Search as you type, once the typing pauses. A newer query stops the one before.
  const query = searching?.query;
  useEffect(() => {
    if (query === undefined) return;
    const stop = new AbortController();
    const timer = setTimeout(() => void search(walk.root, query, { signal: stop.signal })
      .then(found => found && setSearching(s => s && s.query === query ? { ...s, found, searched: query.trim(), cursor: 0 } : s)), 150);
    return () => { clearTimeout(timer); stop.abort(); };
  }, [query, walk]);
  useEffect(() => {
    if (!message) return;
    const timer = setTimeout(() => setMessage(undefined), 3000);
    return () => clearTimeout(timer);
  }, [message]);

  const say = (text: string) => setMessage(text);
  const step = (by: number) => setTree(t => {
    const list = rowsFor(t), at = Math.max(0, list.findIndex(r => r.key === t.cursor));
    return { ...t, cursor: list[Math.max(0, Math.min(list.length - 1, at + by))].key };
  });
  function toggle(target = row, open = !target?.expanded) {
    if (!target?.expandable || !open && target.depth === 0) return;
    setTree(t => {
      const next = new Set(t.expanded);
      if (open) next.add(target.key); else next.delete(target.key);
      return { ...t, expanded: next };
    });
  }
  /** The cursor to the row of the folder it's in. */
  function parentRow() {
    if (!row?.depth) return say('This is the top. q quits.');
    for (let i = cursor - 1; i >= 0; i--) if (rows[i].depth < row.depth) return setTree(t => ({ ...t, cursor: rows[i].key }));
  }
  /**
   * Show an item as a row, everything above it open and the cursor on it.
   * When all that's open already, the rows stay as they are.
   */
  function reveal(target: Item) {
    const above = target.type === 'folder' ? target.folder.parent ?? target.folder : target.folder;
    const needed = lineage(above).map(folder => folder.path);
    setTree(t => {
      const closed = needed.filter(key => !t.expanded.has(key));
      return { expanded: closed.length ? new Set([...t.expanded, ...closed]) : t.expanded, cursor: itemKey(target) };
    });
    setSearching(undefined);
  }
  /**
   * On the map, move to the tile beside the selected one. With none selected,
   * pick the largest. The way back goes to the tile you came from.
   */
  function moveOnMap(direction: Direction) {
    if (!painted || !tiles.length) return;
    const from = painted.tiles.find(t => t.index === picked) ?? (picked >= 0 ? painted.tiles.find(t => t.index === -1) : undefined);
    if (!from) return reveal(tiles[0]);
    const last = lastMove.current, here = itemKey(tiles[picked]);
    const back = last && last.to === here && last.direction === OPPOSITE[direction] ? tiles.findIndex(i => itemKey(i) === last.from) : -1;
    // Only tiles big enough to see; the smallest have no room on the map.
    const seen = painted.tiles.filter(t => t.index >= 0 && t.rect.w > 0 && t.rect.h > 0);
    const to = back >= 0 && seen.some(t => t.index === back) ? back : nearest(seen, from.rect, direction)?.index;
    if (to === undefined) return;
    lastMove.current = { from: here, to: itemKey(tiles[to]), direction };
    reveal(tiles[to]);
  }
  /** On the map, up a level: the folder it shows becomes the selected tile in the map of its parent. */
  function upOnMap() {
    if (holder === walk.root) return say('This is the top. q quits.');
    setTree(t => ({ ...t, cursor: holder.path }));
  }
  /** Move the arrow keys between the outline and the map. On the map, a tile is always selected. */
  function switchFocus() {
    // Without the details, the outline and the map share their room.
    const roomWithout = width - Math.min(48, Math.max(32, Math.floor(width * 0.36))) - 2 >= 30;
    if (!mapWidth) return say(wide ? 'The map is hidden. t shows it.' : detailWidth && roomWithout ? 'There\'s no room for the map. Space hides the details to make room.' : 'There\'s no room for the map. Make the terminal wider.');
    if (onMap) { setFocus('outline'); return say('The arrow keys move in the outline'); }
    setFocus('map');
    if (picked < 0 && tiles[0]) reveal(tiles[0]);
    say('The arrow keys move on the map. tab goes back to the outline.');
  }
  /** Go into the row at the cursor: open it, and move to the first thing in it, the largest. */
  function enter() {
    if (!row) return;
    const target = row.item;
    if (target.type === 'file') return fixed ? undefined : say('o opens it with its app. O shows it in Finder.');
    const folder = target.folder;
    if (target.type === 'folder' && folder.kind !== 'folder') {
      return say(folder.kind === 'bundle' ? 'A bundle is one row. o opens it.'
        : folder.kind === 'mount' ? `Another drive. Survey it on its own: vestry survey ${pathArg(folder.path)}` : 'Can\'t read this folder.');
    }
    const first = itemsOf(folder, measure)[0];
    if (!first) return say('This folder is empty');
    setTree(t => ({ expanded: t.expanded.has(row.key) ? t.expanded : new Set([...t.expanded, row.key]), cursor: itemKey(first) }));
  }

  async function change(patch: { choice?: Choice | null; note?: string | null }, what: string) {
    if (!item) return;
    const files = item.type === 'files', path = files ? item.folder.path : itemPath(item), before = markOf(session.choices, item);
    try {
      await session.choices.record({ path, ...(files && { files: true as const }), ...patch });
      undo.current.push({ path, files, choice: before?.choice ?? null, note: before?.note ?? null, label: `${what} on ${itemName(item)}` });
      setVersion(v => v + 1);
    } catch (error) { say(`Couldn't save that: ${(error as Error).message}`); }
  }
  async function undoLast() {
    const last = undo.current.pop();
    if (!last) return say('Nothing to undo');
    try {
      await session.choices.record({ path: last.path, ...(last.files && { files: true as const }), choice: last.choice, note: last.note });
      setVersion(v => v + 1); say(`Undid ${last.label}`);
    } catch (error) { undo.current.push(last); say(`Couldn't undo that: ${(error as Error).message}`); }
  }
  /** Open the selection with its app, as a double-click would, or show it in Finder. */
  function outside(show: boolean) {
    if (!item) return;
    const path = itemPath(item);
    openOutside(path, show).then(() => say(`${show ? 'Showing' : 'Opening'} ${tilde(clean(path))}`), (error: Error) => say(`Couldn't open it: ${error.message}`));
  }
  /**
   * The biggest part nothing covers yet: follow the unmarked bytes down while
   * most of them are in one folder you've already started on, then pick it.
   */
  function jump() {
    if (!totals.unmarked) return say('Everything here is surveyed');
    const left = (i: Item) => i.type === 'folder' ? totals.unmarkedIn.get(i.folder) ?? 0 : chosenOf(session.choices, i).choice ? 0 : itemSize(i);
    for (let at = walk.root; ;) {
      const list = itemsOf(at);
      const pick = list.reduce((b, i) => left(i) > left(b) ? i : b, list[0]), rest = left(pick);
      if (pick.type === 'folder' && pick.folder.kind === 'folder' && itemsOf(pick.folder).length && rest < pick.folder.bytes && rest >= (totals.unmarkedIn.get(at) ?? 0) / 2) { at = pick.folder; continue; }
      reveal(pick);
      return say(`${bytes(rest)} unsurveyed in ${itemName(pick)}`);
    }
  }
  async function walkAgain() {
    reads.current.clear(); setSearching(undefined);
    setWalking({ folders: 0, files: 0, bytes: 0 });
    try {
      // The same rows stay open. If the cursor's row is gone, it goes to the top.
      const fresh = await session.rewalk(progress => setWalking(progress));
      setWalk(fresh);
      say(`Walked again in ${duration(fresh.ms)}`);
    } catch (error) { say(`Couldn't walk it again: ${(error as Error).message}`); }
    finally { setWalking(undefined); }
  }

  useKeys((input, key) => {
    const quit = input === 'q' || key.ctrl && input === 'c';
    if (walking) { if (quit) exit(); return; }
    if (note !== undefined) {
      if (key.return) { const text = note.trim(); setNote(undefined); void change({ note: text || null }, text ? 'note' : 'note cleared'); }
      else if (key.escape) setNote(undefined);
      else if (key.backspace || key.delete) setNote([...note].slice(0, -1).join(''));
      else if (input && !key.ctrl && !key.meta) setNote(note + input.replace(/[\x00-\x1f\x7f-\x9f]/g, ''));
      return;
    }
    if (searching) {
      const move = (by: number) => setSearching({ ...searching, cursor: Math.max(0, Math.min(searching.found.items.length - 1, searching.cursor + by)) });
      if (key.upArrow) return move(-1);
      if (key.downArrow) return move(1);
      if (key.pageUp) return move(-(height - 2));
      if (key.pageDown) return move(height - 2);
      if (searching.typing) {
        if (key.escape) setSearching(undefined);
        else if (key.return) setSearching({ ...searching, typing: false });
        else if (key.backspace || key.delete) setSearching({ ...searching, query: [...searching.query].slice(0, -1).join('') });
        else if (input && !key.ctrl && !key.meta) setSearching({ ...searching, query: searching.query + input.replace(/[\x00-\x1f\x7f-\x9f]/g, '') });
        return;
      }
      if (key.escape) return setSearching(undefined);
      if (input === '/') return setSearching({ ...searching, typing: true });
      if (key.return && item) return reveal(item);
    }
    if (quit) return exit();
    if (input === '/') return setSearching({ query: '', typing: true, found: { items: [], total: 0 }, searched: '', cursor: 0 });
    if (fixed && (FIXED_OFF.includes(input) || input === '/' || input === 't' || key.tab)) return;
    if (input === 'o' || input === 'O') return outside(input === 'O');
    if (input === ' ') return setDetails(!details);
    if (input === '1') return void change({ choice: 'accession' }, 'accession');
    if (input === '2') return void change({ choice: 'unsure' }, 'unsure');
    if (input === '3') return void change({ choice: 'ignore' }, 'ignore');
    if (input === '4') return void change({ choice: 'dispose-later' }, 'dispose later');
    if (input === '0') return void change({ choice: null }, 'clear');
    if (input === 'n' && item) return setNote(markOf(session.choices, item)?.note ?? '');
    if (input === 'z') return void undoLast();
    if (searching) return;
    if (input === 't') return setWide(!wide);
    if (input === 'm') {
      // With nothing to mark, only what the files are and when they're from say anything.
      const styles = fixed ? MAP_STYLES.filter(s => s.style === 'type' || s.style === 'age') : MAP_STYLES;
      const next = styles[(styles.findIndex(s => s.style === style) + 1) % styles.length];
      setStyle(next.style);
      return say(`${next.says}. m changes it.`);
    }
    // v goes on to the next drawing, and V back to the one before.
    if (input === 'v' || input === 'V') {
      const by = input === 'v' ? 1 : -1, n = DRAW_STYLES.length;
      const next = DRAW_STYLES[(DRAW_STYLES.findIndex(s => s.style === draw) + by + n) % n];
      setDraw(next.style);
      return say(`${next.name}: ${next.says.charAt(0).toLowerCase()}${next.says.slice(1)}. v and V change it.`);
    }
    if (input === 'u') return jump();
    if (input === 'r') return void walkAgain();
    if (input === 'f') {
      setMeasure(measure === 'bytes' ? 'files' : 'bytes');
      return say(measure === 'bytes' ? 'Sized by how many files they hold' : 'Sized by bytes');
    }
    if (key.tab) return switchFocus();
    if (onMap) {
      const direction = key.leftArrow ? 'left' : key.rightArrow ? 'right' : key.upArrow ? 'up' : key.downArrow ? 'down' : undefined;
      if (direction) return moveOnMap(direction);
      if (key.return) return picked < 0 ? moveOnMap('down') : enter();
      if (key.escape || key.backspace || key.delete) return upOnMap();
      if (key.pageUp || key.pageDown) return;
    }
    if (key.upArrow) step(-1);
    else if (key.downArrow) step(1);
    else if (key.pageUp) step(-(height - 2));
    else if (key.pageDown) step(height - 2);
    else if (key.rightArrow) row?.expanded ? step(1) : toggle(row, true);
    else if (key.leftArrow) row?.depth && row.expanded ? toggle(row, false) : parentRow();
    else if (key.escape || key.backspace || key.delete) parentRow();
    else if (key.return) enter();
  });

  if (screenWidth < 40 || screenHeight < 14) return <Text>Make the terminal at least 40 columns by 14 rows.</Text>;

  const percent = totals.total ? Math.floor((totals.total - totals.unmarked) / totals.total * 100) : 100;
  // The top: where you are, then the numbers, each bright with what it is muted, how long ago the walk was, and how to walk again while there's room.
  const told: ScreenLine = fixed ? fixed.told.flatMap(([value, label], i) => [{ text: value, fg: i ? ink.text : ACCESSIONED_INK }, { text: ` ${label}${i < fixed.told.length - 1 ? '  ' : ''}`, fg: ink.muted }]) : walking ? [{ text: `Walking: ${count(walking.files)} ${plural('files', walking.files)}, ${bytes(walking.bytes)}`, fg: ink.muted }] : [
    ...(measure === 'files' ? [{ text: 'by files  ', fg: ink.muted }] : []),
    { text: `${percent}%`, fg: ink.text }, { text: ' surveyed  ', fg: ink.muted }, { text: bytes(totals.unmarked), fg: ink.text }, { text: ' unsurveyed  ', fg: ink.muted },
    ...(totals.accessioned || totals.accession ? [{ text: bytes(totals.accessioned), fg: ACCESSIONED_INK }, { text: ' accessioned  ', fg: ink.muted }, { text: bytes(totals.accession), fg: ink.text }, { text: ' waiting  ', fg: ink.muted }] : []),
    { text: 'walked ', fg: ink.muted }, { text: ago(new Date(walk.walkedAt), new Date(now)), fg: ink.text }];
  const refresh: ScreenLine = [{ text: '  ' }, { text: 'r', fg: ink.code }, { text: ' to refresh', fg: ink.muted }];
  const stats = !walking && !fixed && width - screen.lineCells(told) >= 50 ? [...told, ...refresh] : told, statsWidth = screen.lineCells(stats);
  const where = truncatePath(tilde(clean(searching ? walk.root.path : holder.path)), Math.max(10, width - statsWidth - 2));
  const top: Piece[] = [{ text: where, fg: ink.strong, bold: true }, { text: ' '.repeat(Math.max(1, width - widthOf(where) - statsWidth)) }, ...stats];

  // The details: what's selected, its choice, its numbers and note, then when its files are from, their types, and some text.
  const file = item?.type === 'file', files = item?.type === 'files', folder = item?.folder;
  const chosen = !item ? {} : chosenOf(session.choices, item);
  const mark = item ? markOf(session.choices, item) : undefined;
  const taken = chosen.source === 'accessioned' && folder ? session.choices.taken(folder.path) : undefined;
  const choiceText = chosen.source === 'accessioned' ? `${TAKEN} accessioned as ${chosen.number}` : chosen.number ? `${TAKEN} part of ${chosen.number}` : chosen.choice ? `${GLYPH[chosen.choice]} ${LABEL[chosen.choice]}`
    : fixed ? 'from files no accession has now' : mark?.note ? 'unsurveyed, with a note' : item?.type === 'folder' && seen.has(folder!.path) ? 'unsurveyed, some marked inside' : 'unsurveyed';
  const from = chosen.source === 'inherited' ? `from ${tilde(clean(chosen.from ?? ''))}` : '';
  // What the catalog has on an accession: how many copies, how far they've got, and whether this folder is behind the others.
  const catalogued = !taken ? '' : [`${count(taken.copies)} ${taken.copies === 1 ? 'copy' : 'copies'}`, taken.preserved === 'yes' ? 'preserved' : taken.preserved === 'local' ? 'in Porter' : 'not in Porter',
    ...(taken.behind ? ['this copy is behind'] : [])].join(', ');
  // A file's share of its folder, when it's at least a percent of it.
  const share = item?.type === 'file' && item.folder.bytes ? Math.floor(item.size / item.folder.bytes * 100) : 0;
  const born = item?.type === 'file' && made?.key === key ? made?.at : undefined;
  const d = detailWidth, column = 10;
  const facts: [string, string | ScreenLine][] = !item ? [] : item.type === 'file' ? [
    ['type', typeOf(item.name)],
    ['size', [{ text: bytes(item.size), fg: ink.text }, ...(share ? [{ text: `  ${share}% of ${clean(item.folder.name)}`, fg: ink.muted }] : [])]],
    ['modified', date(new Date(item.minutes * 60000))],
    ...(born ? [['created', date(new Date(born))] as [string, string]] : []),
  ] : files ? [['size', bytes(itemSize(item))], ['holds', `${count(folder!.ownFiles)} ${plural('files', folder!.ownFiles)}`]] : [
    ...(folder!.kind !== 'folder' ? [['kind', KINDS[folder!.kind]] as [string, string]] : []),
    ['size', bytes(folder!.bytes)],
    ['holds', `${count(folder!.files)} ${plural('files', folder!.files)}, ${count(folder!.folders)} ${plural('folders', folder!.folders)}`],
    ...(span(folder!.oldest, folder!.newest) ? [['modified', span(folder!.oldest, folder!.newest)] as [string, string]] : []),
  ];
  const head: PaneLine[] = !item || !d ? [] : [
    title(itemName(item), d),
    // Its choice in its color, bold when it's made right here, and where one passed down comes from.
    [{ text: choiceText, fg: chosen.number ? ACCESSIONED_INK : chosen.choice ? CHOICE_INK[chosen.choice] : ink.muted, bold: chosen.source === 'own' || chosen.source === 'accessioned' },
      ...(from && widthOf(choiceText) + 2 + Math.min(widthOf(from), 16) <= d ? [{ text: `  ${truncatePath(from, d - widthOf(choiceText) - 2)}`, fg: ink.muted }] : [])],
    ...(from && widthOf(choiceText) + 2 + Math.min(widthOf(from), 16) > d ? [[{ text: truncatePath(from, d), fg: ink.muted }]] : []),
    ...(catalogued ? [[{ text: catalogued, fg: ink.muted }]] : []),
    [],
    ...fields([...facts,
      ['path', [{ text: truncatePath(`${tilde(clean(itemPath(item)))}${files ? '/' : ''}`, d - column), fg: ink.text }]],
      ...(fixed ? [] : [['note', mark?.note ? `${NOTE} ${clean(mark.note)}` : spans('none. `n` adds one')] as [string, string | ScreenLine]])], d),
  ];
  // What Chronicle says about it goes under the facts. A note about Chronicle itself goes at the bottom, when there's room.
  const chronicle = item && d && !fixed ? exportLines(exports, item, d) : { lines: [], foot: [] };
  head.push(...chronicle.lines);
  const pane = d ? (fixed && item?.type === 'file' ? head : previewLines(item, read, d, height, head, !fixed)) : [];
  if (chronicle.foot.length && pane.length + chronicle.foot.length + 1 <= height) pane.push([], ...chronicle.foot);
  const caret: Piece = { text: ' ', bg: ink.text };
  const bottom: Piece[] = walking ? [{ text: 'Walking the folder again. q quits.', fg: ink.muted }]
    : note !== undefined ? [{ text: `${NOTE} `, fg: ink.muted }, { text: note, fg: ink.text }, caret, { text: '   ' }, ...screen.keys([['enter', 'saves'], ['esc', 'cancels']], width)]
    : searching?.typing ? [{ text: '/ ', fg: ink.code }, { text: searching.query, fg: ink.text }, caret, { text: '   ' }, ...screen.keys([['enter', 'to pick'], ['esc', 'closes']], width)]
    : message ? [{ text: message, fg: ink.text }]
    : fixed ? [...(item ? [{ text: `${chosen.source === 'accessioned' ? `${chosen.number} ` : ''}${itemName(item)}`, fg: ink.strong, bold: true }, { text: `  ${bytes(itemSize(item))}${item.type === 'file' ? '' : `, ${count(itemCount(item))} ${plural('files', itemCount(item))}`}   `, fg: ink.muted }] : []), ...screen.keys(FIXED_KEYS, width)]
    : screen.keys(searching ? SEARCH_KEYS : keys(wide, measure, details, mapWidth > 0, onMap, !!fixed), width);

  return (
    <Box flexDirection="column">
      <ScreenRow pieces={top} look={lookOf(top)} />
      {Array.from({ length: height }, (_, y) => {
        const pieces: Piece[] = [];
        if (treeWidth) pieces.push(...clip(outline[y] ?? [], treeWidth));
        if (mapWidth) pieces.push(...(treeWidth ? [{ text: '  ' }] : []), ...clip(map[y] ?? [], mapWidth));
        // A rule down the left of the details sets them apart from the map.
        if (d) pieces.push({ text: '│', fg: ink.rule }, { text: ' ' }, ...(pane[y] ?? []));
        return <ScreenRow key={y} pieces={pieces} look={lookOf(pieces)} />;
      })}
      <ScreenRow pieces={bottom} look={lookOf(bottom)} />
    </Box>
  );
}

/** Show the survey on stderr's terminal until q, on the alternate screen, so the shell comes back as it was. */
export async function explore(session: Session): Promise<void> {
  // Only the lines that changed are written, so a keypress sends a few lines to the terminal, not the whole screen.
  // Up to 60 frames a second, so a held arrow key keeps up.
  const app = render(<App session={session} />, { stdout: process.stderr, stdin: process.stdin, exitOnCtrlC: false, patchConsole: false, alternateScreen: true, incrementalRendering: true, maxFps: 60 });
  await app.waitUntilExit();
}
