/** Determinate loading progress: fills once, monotonically, never oscillates or goes backwards.
 *  Fast at first, then eases toward a cap while real work finishes; unmounting completes it. */
export const LOADING_CAP = 92;

export function nextLoadingProgress(previous: number, elapsedMs: number): number {
  const target = LOADING_CAP * (1 - Math.exp(-Math.max(0, elapsedMs) / 900));
  return Math.min(LOADING_CAP, Math.max(previous, target));
}

let sharedProgress = 4; let sharedStarted = Date.now();
export function currentLoadingProgress(): number { sharedProgress = nextLoadingProgress(sharedProgress, Date.now() - sharedStarted); return sharedProgress; }
