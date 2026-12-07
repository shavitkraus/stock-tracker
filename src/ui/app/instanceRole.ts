// This tab's part in the multi-tab setup (src/db/tabs.ts): the leader owns the database and runs
// the background jobs (price polling, option expiry, catalogue sync, OS notifications); followers
// only show and edit. `changes` counts writes made in other tabs, for hooks that re-read on them.
import { create } from 'zustand';
import type { TabRole } from '../../db/tabs';

interface InstanceRoleState {
  role: TabRole;
  /** Incremented whenever another tab wrote to the database. */
  changes: number;
}

export const useInstanceRole = create<InstanceRoleState>(() => ({ role: 'follower', changes: 0 }));

export const useIsLeader = (): boolean => useInstanceRole((s) => s.role === 'leader');

export function noteRemoteChange(): void {
  useInstanceRole.setState((s) => ({ changes: s.changes + 1 }));
}
