export type ExitCode = 1 | 2 | 3 | 4 | 5 | 6 | 130;
/**
 * A failure a person can act on: what happened, in a few words and no
 * period, and as `hint` what to do about it, in a sentence or two with
 * commands in backticks.
 */
export class ArcaError extends Error {
  constructor(public code: string, message: string, public exitCode: ExitCode, public details: Record<string, unknown> = {}, public hint?: string) { super(message); }
}
export const usage = (message: string, hint?: string) => new ArcaError('INVALID_ARGUMENT', message, 2, {}, hint);
export const integrity = (message: string, hint?: string) => new ArcaError('INTEGRITY_MISMATCH', message, 3, {}, hint);
export const conflict = (message: string, hint?: string) => new ArcaError('STATE_CONFLICT', message, 5, {}, hint);
export function diagnostic(error: unknown): ArcaError {
  if (error instanceof ArcaError) return error;
  const e = error as NodeJS.ErrnoException;
  if (e?.name === 'AbortError') return new ArcaError('INTERRUPTED', 'Interrupted', 130, {}, 'Fingerprints read so far are kept. Run it again to pick up where it stopped.');
  if (['EEXIST', 'ENOTEMPTY'].includes(e?.code ?? '')) return conflict(e.message);
  if (['ENOENT', 'ENODEV', 'EACCES', 'EPERM'].includes(e?.code ?? '')) return new ArcaError('RESOURCE_UNAVAILABLE', e.message, 4);
  return new ArcaError('EXECUTION_FAILED', e?.message ?? String(error), 1);
}
