import { AiState, ZOMBIE_SPECS, type ZombieActor } from '../ai/zombieStealthAi.ts';

export interface AutoFireTargetCheck {
  camX: number;
  camY: number;
  camZ: number;
  fwdX: number;
  fwdY: number;
  fwdZ: number;
  bots: readonly ZombieActor[];
  maxRange: number;
  hasLos(ax: number, ay: number, az: number, bx: number, by: number, bz: number): boolean;
}

/**
 * Pure Path-of-Survivor-style Mobile Auto-Fire detector:
 * returns true only when crosshair directly aligns within a tight cone on a visible living zombie inside weapon range.
 */
export function shouldAutoFireAtTarget(input: AutoFireTargetCheck): boolean {
  for (let i = 0; i < input.bots.length; i++) {
    const b = input.bots[i];
    if (b.state === AiState.Dead) continue;
    const spec = ZOMBIE_SPECS[b.kind];
    const targetY = b.y + (b.crippled ? 0.72 : 1.28) * spec.scale;
    const dx = b.x - input.camX;
    const dy = targetY - input.camY;
    const dz = b.z - input.camZ;
    const dist = Math.hypot(dx, dy, dz);
    if (dist < 0.3 || dist > input.maxRange) continue;

    const dot = (dx * input.fwdX + dy * input.fwdY + dz * input.fwdZ) / dist;
    const minCos = Math.cos(Math.atan2(spec.radius * 1.15, dist));
    if (dot < minCos) continue;

    if (input.hasLos(input.camX, input.camY, input.camZ, b.x, targetY, b.z)) {
      return true;
    }
  }
  return false;
}

export interface SquadStatusSummary {
  totalLiving: number;
  totalDowned: number;
  allWiped: boolean;
}

export function evaluateSquadWipe(
  localDowned: boolean,
  remotePeers: readonly { downed: boolean; hp: number }[]
): SquadStatusSummary {
  let living = localDowned ? 0 : 1;
  let downed = localDowned ? 1 : 0;
  for (const r of remotePeers) {
    if (r.downed || r.hp <= 0) downed++;
    else living++;
  }
  return {
    totalLiving: living,
    totalDowned: downed,
    allWiped: living === 0,
  };
}

export function stepDownedBleedout(
  downed: boolean,
  bleedTimer: number,
  dt: number
): { downed: boolean; bleedTimer: number; expired: boolean } {
  if (!downed) return { downed: false, bleedTimer: 0, expired: false };
  const next = Math.max(0, bleedTimer - dt);
  return {
    downed: true,
    bleedTimer: next,
    expired: next <= 0,
  };
}
