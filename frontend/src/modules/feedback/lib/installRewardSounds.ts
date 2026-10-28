import { onWriteSuccess, type WriteListener } from '@/api/client';
import { classify, REWARD_PRIORITY, type Reward } from './classify';
import { playReward } from './rewardSound';

const WINDOW_MS = 250;   // saves that land together (payment + delivery) become one sound: the best one

/** Plays a reward sound after every successful add / receive / ready / delivery / payment. Returns the cleanup. */
export function installRewardSounds(play: (r: Reward) => void = playReward, subscribe: (fn: WriteListener) => () => void = onWriteSuccess): () => void {
  let pending: Reward | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const off = subscribe((method, url, body) => {
    const r = classify(method, url, body);
    if (!r) return;
    if (!pending || REWARD_PRIORITY[r] > REWARD_PRIORITY[pending]) pending = r;
    clearTimeout(timer);
    timer = setTimeout(() => { const p = pending; pending = null; if (p) play(p); }, WINDOW_MS);
  });
  return () => { off(); clearTimeout(timer); pending = null; };
}
