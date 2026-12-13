import { Text, useInput, type Key } from 'ink';
import { memo, useLayoutEffect, useRef, useState } from 'react';
import type { Span } from './screen.js';

/**
 * One line of a full-screen view. It renders again only when what it shows
 * changes, which `look` says, so a keypress redraws a few lines, not all.
 */
export const ScreenRow = memo(function ScreenRow({ pieces }: { pieces: Span[]; look: string }) {
  return <Text wrap="truncate">{pieces.length ? pieces.map((p, i) => <Text key={i} color={p.fg} backgroundColor={p.bg || undefined} bold={p.bold}>{p.text}</Text>) : ' '}</Text>;
}, (a, b) => a.look === b.look);
/** What a line shows, as one string to compare. */
export const lookOf = (pieces: Span[]) => pieces.map(p => `${p.fg ?? ''}\u0001${p.bg ?? ''}\u0001${p.bold ? 1 : 0}\u0001${p.text}`).join('\u0002');

/**
 * Keys, one at a time. A held key can send several before the screen redraws,
 * and they arrive together. The first is handled at once; each after it waits
 * for the render that follows the one before, so it acts on what's on screen.
 */
export function useKeys(handler: (input: string, key: Key) => void) {
  const latest = useRef(handler), queue = useRef<[string, Key][]>([]), waiting = useRef(false);
  // A key that changes nothing still renders, so the next one isn't left waiting.
  const [, wake] = useState(0);
  const next = () => {
    if (waiting.current) return;
    const keys = queue.current.shift();
    if (!keys) return;
    waiting.current = true;
    wake(n => n + 1);
    latest.current(...keys);
  };
  useLayoutEffect(() => {
    latest.current = handler;
    // On the next turn, not here: a render started inside this one would nest.
    if (waiting.current) { waiting.current = false; if (queue.current.length) setImmediate(next); }
  });
  useInput((input, key) => { queue.current.push([input, key]); next(); });
}
