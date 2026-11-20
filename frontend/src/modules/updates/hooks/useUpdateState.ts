import { useSyncExternalStore } from 'react';
import { getUpdateState, subscribeUpdateState, type UpdateState } from '../lib/updates';

/** Live state of the background update download (shared by the popup and the sidebar notice). */
export function useUpdateState(): UpdateState {
  return useSyncExternalStore(subscribeUpdateState, getUpdateState);
}
