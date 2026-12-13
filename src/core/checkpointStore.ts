import type { PlayerArsenalState, WeaponId } from './weapons.ts';

export interface CheckpointSnapshot {
  version: 1;
  act: number;
  label: string;
  playerX: number;
  playerZ: number;
  playerYaw: number;
  hp: number;
  weapon: WeaponId;
  arsenal: PlayerArsenalState;
  breakers: [boolean, boolean, boolean];
  gateOpen: boolean;
  morgueOpen: boolean;
  lootedIds: string[];
  deadBotIds: number[];
  savedAtIso: string;
}

const STORAGE_KEY = 'dead_signal_coop_checkpoint_v1';

export function serializeCheckpoint(snap: CheckpointSnapshot): string {
  return JSON.stringify(snap);
}

export function deserializeCheckpoint(raw: string | null): CheckpointSnapshot | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<CheckpointSnapshot>;
    if (
      parsed.version !== 1 ||
      typeof parsed.act !== 'number' ||
      typeof parsed.playerX !== 'number' ||
      typeof parsed.playerZ !== 'number' ||
      !Array.isArray(parsed.breakers) ||
      parsed.breakers.length !== 3 ||
      !parsed.arsenal
    ) {
      return null;
    }
    return parsed as CheckpointSnapshot;
  } catch {
    return null;
  }
}

export function loadLocalCheckpoint(): CheckpointSnapshot | null {
  if (typeof window === 'undefined' || !window.localStorage) return null;
  try {
    return deserializeCheckpoint(window.localStorage.getItem(STORAGE_KEY));
  } catch {
    return null;
  }
}

export function saveLocalCheckpoint(snap: CheckpointSnapshot): void {
  if (typeof window === 'undefined' || !window.localStorage) return;
  try {
    window.localStorage.setItem(STORAGE_KEY, serializeCheckpoint(snap));
  } catch {
    // Ignore storage quota issues
  }
}

export function clearLocalCheckpoint(): void {
  if (typeof window === 'undefined' || !window.localStorage) return;
  try {
    window.localStorage.removeItem(STORAGE_KEY);
  } catch {
    // Ignore
  }
}
