export const enum ZombieKind {
  Shambler = 0,
  Stalker = 1,
  Brute = 2,
  WardenBoss = 3,
}

export const enum AiState {
  Patrol = 0,
  Suspicious = 1,
  Chase = 2,
  Search = 3,
  Dead = 4,
}

export type HitZone = 'head' | 'body' | 'legs';

export interface PlayerTarget {
  peerId: string;
  x: number;
  y: number;
  z: number;
  yaw: number;
  speed: number;
  crouchBlend: number;
  flashlightOn: boolean;
  alive: boolean;
  downed: boolean;
}

export interface ZombieActor {
  id: number;
  kind: ZombieKind;
  x: number;
  y: number;
  z: number;
  yaw: number;
  speed: number;
  hp: number;
  maxHp: number;
  crippled: boolean;
  state: AiState;
  suspicion: number; // 0..1
  lkpX: number; // Last Known Position X (never cheating live player coords when out of LOS!)
  lkpZ: number;
  searchTimer: number;
  losLostTimer: number;
  homeX: number;
  homeZ: number;
  patrolPhase: number;
  attackWindup: number;
  attackCooldown: number;
  flinchTimer: number;
  deathProg: number;
  targetPeerId: string | null;
}

export interface ZombieStatsSpec {
  name: string;
  maxHp: number;
  walkSpeed: number;
  chaseSpeed: number;
  damage: number;
  reach: number;
  windupSec: number;
  cooldownSec: number;
  scale: number;
  radius: number;
  stealthOneShot: boolean;
}

export const ZOMBIE_SPECS: Record<ZombieKind, ZombieStatsSpec> = {
  [ZombieKind.Shambler]: {
    name: 'INFECTED',
    maxHp: 115,
    walkSpeed: 1.05,
    chaseSpeed: 2.85,
    damage: 22,
    reach: 1.68,
    windupSec: 0.44,
    cooldownSec: 1.15,
    scale: 1.0,
    radius: 0.36,
    stealthOneShot: true,
  },
  [ZombieKind.Stalker]: {
    name: 'STALKER',
    maxHp: 105,
    walkSpeed: 1.4,
    chaseSpeed: 4.35,
    damage: 24,
    reach: 1.72,
    windupSec: 0.36,
    cooldownSec: 0.95,
    scale: 0.94,
    radius: 0.34,
    stealthOneShot: true,
  },
  [ZombieKind.Brute]: {
    name: 'BRUTE',
    maxHp: 340,
    walkSpeed: 0.9,
    chaseSpeed: 2.35,
    damage: 38,
    reach: 2.05,
    windupSec: 0.62,
    cooldownSec: 1.45,
    scale: 1.24,
    radius: 0.46,
    stealthOneShot: false,
  },
  [ZombieKind.WardenBoss]: {
    name: 'THE WARDEN',
    maxHp: 980,
    walkSpeed: 1.1,
    chaseSpeed: 3.15,
    damage: 44,
    reach: 2.35,
    windupSec: 0.58,
    cooldownSec: 1.3,
    scale: 1.42,
    radius: 0.54,
    stealthOneShot: false,
  },
};

export interface NoiseEvent {
  x: number;
  y: number;
  z: number;
  radius: number;
  instantAggro?: boolean;
  sourcePeerId?: string;
}

export interface StealthTickEvents {
  attacksStarted: Array<{ botId: number; x: number; y: number; z: number; dx: number; dz: number }>;
  playerHits: Array<{ peerId: string; botId: number; damage: number; fromX: number; fromZ: number }>;
  spottedNow: Array<{ botId: number; kind: ZombieKind; x: number; z: number }>;
  maxSuspicionNearPlayer: number;
  anyChasingNearPlayer: boolean;
}

export function createZombie(
  id: number,
  kind: ZombieKind,
  x: number,
  z: number,
  yaw = 0
): ZombieActor {
  const spec = ZOMBIE_SPECS[kind];
  return {
    id,
    kind,
    x,
    y: 0,
    z,
    yaw,
    speed: 0,
    hp: spec.maxHp,
    maxHp: spec.maxHp,
    crippled: false,
    state: AiState.Patrol,
    suspicion: 0,
    lkpX: x,
    lkpZ: z,
    searchTimer: 0,
    losLostTimer: 0,
    homeX: x,
    homeZ: z,
    patrolPhase: id * 1.17,
    attackWindup: 0,
    attackCooldown: 0,
    flinchTimer: 0,
    deathProg: 0,
    targetPeerId: null,
  };
}

/**
 * Computes player acoustic footstep radius (wall occlusion multiplies this by 0.45x).
 */
export function computeFootstepNoiseRadius(speed: number, crouchBlend: number): number {
  if (crouchBlend > 0.5) return speed > 0.2 ? 1.6 : 0.9;
  if (speed > 4.4) return 15.5;
  if (speed > 1.2) return 7.5;
  return 1.8;
}

/**
 * Computes forward vision cone distance based on stance and tactical flashlight.
 * Crouching in darkness shrinks sight range from 22m down to 4.8m!
 */
export function computeSightRange(crouchBlend: number, flashlightOn: boolean): number {
  if (crouchBlend > 0.5) {
    return flashlightOn ? 13.0 : 4.8;
  }
  return flashlightOn ? 22.0 : 12.0;
}

export interface StealthWorldCallbacks {
  hasLos(ax: number, ay: number, az: number, bx: number, by: number, bz: number): boolean;
  resolveCollision(x: number, z: number, radius: number, height: number): { x: number; z: number };
}

function wrapAngleDiff(target: number, current: number): number {
  let d = (target - current) % (Math.PI * 2);
  if (d > Math.PI) d -= Math.PI * 2;
  if (d < -Math.PI) d += Math.PI * 2;
  return d;
}

/**
 * Emits an acoustic stimulus (gunfire, shattered glass distraction bottle, barrel blast).
 * Unalerted zombies within occluded range switch to Suspicious & investigate the EXACT
 * sound coordinate — NOT the player's live position!
 */
export function emitAcousticStimulus(
  bots: ZombieActor[],
  noise: NoiseEvent,
  hasLos: StealthWorldCallbacks['hasLos']
): void {
  for (let i = 0; i < bots.length; i++) {
    const b = bots[i];
    if (b.state === AiState.Dead) continue;
    const dx = noise.x - b.x;
    const dz = noise.z - b.z;
    const dist = Math.hypot(dx, dz);
    if (dist > noise.radius) continue;

    const clear = hasLos(b.x, 1.5, b.z, noise.x, Math.max(0.5, noise.y), noise.z);
    const effectiveRadius = clear ? noise.radius : noise.radius * 0.45;
    if (dist > effectiveRadius) continue;

    b.lkpX = noise.x;
    b.lkpZ = noise.z;
    if (noise.instantAggro && dist < effectiveRadius * 0.72) {
      b.state = AiState.Chase;
      b.suspicion = 1;
      b.losLostTimer = 0;
      if (noise.sourcePeerId) b.targetPeerId = noise.sourcePeerId;
    } else if (b.state === AiState.Patrol || b.state === AiState.Search) {
      b.state = AiState.Suspicious;
      b.suspicion = Math.max(b.suspicion, 0.55);
      b.searchTimer = 7.0;
    }
  }
}

export function applyZombieDamage(
  bot: ZombieActor,
  rawDamage: number,
  zone: HitZone,
  attackerPeerId: string | null,
  attackerX: number,
  attackerZ: number
): { killed: boolean; crippledNow: boolean; damageDealt: number } {
  if (bot.state === AiState.Dead) {
    return { killed: false, crippledNow: false, damageDealt: 0 };
  }
  const mult = zone === 'head' ? 1.0 : zone === 'legs' ? 0.9 : 1.0;
  const dmg = Math.max(1, rawDamage * mult);
  bot.hp = Math.max(0, bot.hp - dmg);
  bot.lkpX = attackerX;
  bot.lkpZ = attackerZ;
  if (attackerPeerId) bot.targetPeerId = attackerPeerId;

  let crippledNow = false;
  if (zone === 'legs' && !bot.crippled && bot.kind !== ZombieKind.WardenBoss && bot.hp > 0) {
    bot.crippled = true;
    crippledNow = true;
  }

  if (bot.hp <= 0) {
    bot.state = AiState.Dead;
    bot.speed = 0;
    bot.attackWindup = 0;
    bot.suspicion = 0;
    return { killed: true, crippledNow, damageDealt: dmg };
  }

  bot.state = AiState.Chase;
  bot.suspicion = 1;
  bot.losLostTimer = 0;
  bot.flinchTimer = Math.max(bot.flinchTimer, zone === 'head' ? 0.38 : 0.24);
  bot.attackWindup = 0;
  return { killed: false, crippledNow, damageDealt: dmg };
}

export function findSilentTakedownTarget(
  player: PlayerTarget,
  bots: readonly ZombieActor[],
  hasLos: StealthWorldCallbacks['hasLos']
): ZombieActor | null {
  if (!player.alive || player.downed) return null;
  const pFwdX = -Math.sin(player.yaw);
  const pFwdZ = -Math.cos(player.yaw);
  let best: ZombieActor | null = null;
  let bestDist = 2.35;

  for (let i = 0; i < bots.length; i++) {
    const b = bots[i];
    if (b.state === AiState.Dead || b.state === AiState.Chase) continue;
    const dx = b.x - player.x;
    const dz = b.z - player.z;
    const dist = Math.hypot(dx, dz);
    if (dist < 0.25 || dist > bestDist) continue;

    // Player facing zombie
    if ((dx * pFwdX + dz * pFwdZ) / dist < 0.45) continue;
    // Player behind or flanking rear of zombie
    const bFwdX = Math.sin(b.yaw);
    const bFwdZ = Math.cos(b.yaw);
    const toPlayerDot = (bFwdX * -dx + bFwdZ * -dz) / dist;
    if (toPlayerDot > 0.32) continue;

    if (!hasLos(player.x, 1.3, player.z, b.x, 1.3, b.z)) continue;
    best = b;
    bestDist = dist;
  }
  return best;
}

/**
 * Steps all zombies through the 5-state Hide-and-Seek AI.
 * Fixed: zombies NEVER cheat through walls, NEVER chase blindly forever after LOS is lost,
 * and properly search Last Known Position before giving up back to Patrol.
 */
export function stepZombieStealthAi(
  bots: ZombieActor[],
  players: readonly PlayerTarget[],
  localPeerId: string,
  world: StealthWorldCallbacks,
  dt: number
): StealthTickEvents {
  const out: StealthTickEvents = {
    attacksStarted: [],
    playerHits: [],
    spottedNow: [],
    maxSuspicionNearPlayer: 0,
    anyChasingNearPlayer: false,
  };

  const livingPlayers = players.filter((p) => p.alive && !p.downed);

  for (let i = 0; i < bots.length; i++) {
    const b = bots[i];
    const spec = ZOMBIE_SPECS[b.kind];

    if (b.state === AiState.Dead) {
      b.deathProg = Math.min(1, b.deathProg + dt * 1.15);
      b.speed = 0;
      continue;
    }

    if (b.attackCooldown > 0) b.attackCooldown = Math.max(0, b.attackCooldown - dt);
    if (b.flinchTimer > 0) {
      b.flinchTimer = Math.max(0, b.flinchTimer - dt);
      b.speed = 0;
      continue;
    }

    // 1. Evaluate sensory input across all living co-op players
    let bestSightPlayer: PlayerTarget | null = null;
    let bestSightDist = Infinity;
    let maxGain = 0;
    let bestHeardPlayer: PlayerTarget | null = null;
    let localDist = Infinity;

    const bFwdX = Math.sin(b.yaw);
    const bFwdZ = Math.cos(b.yaw);

    for (let pi = 0; pi < livingPlayers.length; pi++) {
      const p = livingPlayers[pi];
      const dx = p.x - b.x;
      const dz = p.z - b.z;
      const dist = Math.hypot(dx, dz);
      if (p.peerId === localPeerId) localDist = dist;

      // Skip far players cleanly (> 34m)
      if (dist > 34) continue;

      const clearLos = world.hasLos(
        b.x,
        1.48 * spec.scale,
        b.z,
        p.x,
        p.y + (p.crouchBlend > 0.5 ? 0.92 : 1.45),
        p.z
      );

      // Visual check (forward 110 deg cone = dot >= 0.57, or point-blank peripheral < 3.6m)
      const dot = dist > 1e-4 ? (dx * bFwdX + dz * bFwdZ) / dist : 1;
      const sightRange = computeSightRange(p.crouchBlend, p.flashlightOn);
      const inCone = dot >= 0.57 || (dist < 3.6 && dot >= 0.2);

      if (clearLos && dist <= sightRange && inCone) {
        const closeness = 1 - dist / Math.max(1, sightRange);
        const gain =
          dist < 5.5 && dot >= 0.57 && p.crouchBlend <= 0.5
            ? 3.8
            : (0.7 + closeness * 2.1) * (p.flashlightOn ? 1.35 : 0.85);
        if (gain > maxGain) maxGain = gain;
        if (dist < bestSightDist) {
          bestSightDist = dist;
          bestSightPlayer = p;
        }
      }

      // Acoustic footsteps (severely attenuated by walls!)
      const rawNoise = computeFootstepNoiseRadius(p.speed, p.crouchBlend);
      const effNoise = clearLos ? rawNoise : rawNoise * 0.45;
      if (dist <= effNoise) {
        const closeness = 1 - dist / Math.max(0.5, effNoise);
        const gain = dist < 1.1 ? 3.2 : 0.75 + closeness * 1.4;
        if (gain > maxGain) {
          maxGain = gain;
          bestHeardPlayer = p;
        }
      }
    }

    // 2. State transitions
    const prevState = b.state;
    if (bestSightPlayer) {
      b.lkpX = bestSightPlayer.x;
      b.lkpZ = bestSightPlayer.z;
      b.targetPeerId = bestSightPlayer.peerId;
      b.losLostTimer = 0;

      if (b.state === AiState.Chase || b.suspicion >= 1) {
        b.state = AiState.Chase;
        b.suspicion = 1;
      } else {
        b.suspicion = Math.min(1, b.suspicion + maxGain * dt);
        if (b.suspicion >= 1) {
          b.state = AiState.Chase;
          b.searchTimer = 8.5;
        } else if (b.suspicion >= 0.25) {
          b.state = AiState.Suspicious;
          b.searchTimer = 6.5;
        }
      }
    } else if (bestHeardPlayer) {
      b.lkpX = bestHeardPlayer.x;
      b.lkpZ = bestHeardPlayer.z;
      b.suspicion = Math.min(1, b.suspicion + maxGain * dt);
      if (b.suspicion >= 1) {
        b.state = AiState.Chase;
        b.targetPeerId = bestHeardPlayer.peerId;
        b.losLostTimer = 0;
      } else if (b.state === AiState.Patrol || b.state === AiState.Search) {
        b.state = AiState.Suspicious;
        b.searchTimer = 6.5;
      }
    } else if (b.state === AiState.Chase) {
      // Lost sight/sound -> keep tracking old LKP briefly, then transition to Search!
      b.losLostTimer += dt;
      if (b.losLostTimer >= 1.5) {
        b.state = AiState.Search;
        b.searchTimer = 8.5;
      }
    } else if (b.state === AiState.Suspicious || b.state === AiState.Search) {
      b.searchTimer -= dt;
      b.suspicion = Math.max(0, b.suspicion - dt * 0.14);
      if (b.searchTimer <= 0 && b.suspicion <= 0.05) {
        b.state = AiState.Patrol;
        b.suspicion = 0;
        b.targetPeerId = null;
      }
    } else {
      b.suspicion = Math.max(0, b.suspicion - dt * 0.25);
    }

    if (prevState !== AiState.Chase && b.state === AiState.Chase) {
      out.spottedNow.push({ botId: b.id, kind: b.kind, x: b.x, z: b.z });
    }

    if (localDist < 26) {
      if (b.suspicion > out.maxSuspicionNearPlayer) out.maxSuspicionNearPlayer = b.suspicion;
      if (b.state === AiState.Chase) out.anyChasingNearPlayer = true;
    }

    // 3. Locomotion & Combat per state
    const crippleScale = b.crippled ? 0.42 : 1.0;

    if (b.state === AiState.Chase) {
      // Choose live target only while visible/in close chase, otherwise go to LKP
      const target =
        bestSightPlayer ??
        livingPlayers.find((p) => p.peerId === b.targetPeerId) ??
        null;
      const goalX = bestSightPlayer && target ? target.x : b.lkpX;
      const goalZ = bestSightPlayer && target ? target.z : b.lkpZ;
      const gdx = goalX - b.x;
      const gdz = goalZ - b.z;
      const gDist = Math.hypot(gdx, gdz);

      // Turn toward target
      if (gDist > 0.05) {
        const wantYaw = Math.atan2(gdx, gdz);
        b.yaw += Math.max(-6.5 * dt, Math.min(6.5 * dt, wrapAngleDiff(wantYaw, b.yaw)));
      }

      const victimDist =
        target && bestSightPlayer ? Math.hypot(target.x - b.x, target.z - b.z) : gDist;

      if (b.attackWindup > 0) {
        b.attackWindup = Math.max(0, b.attackWindup - dt);
        b.speed = 0;
        if (b.attackWindup === 0 && target && victimDist <= spec.reach + 0.55) {
          b.attackCooldown = spec.cooldownSec;
          out.playerHits.push({
            peerId: target.peerId,
            botId: b.id,
            damage: spec.damage,
            fromX: b.x,
            fromZ: b.z,
          });
        }
      } else if (target && bestSightPlayer && victimDist <= spec.reach && b.attackCooldown <= 0) {
        b.attackWindup = spec.windupSec;
        b.speed = 0;
        out.attacksStarted.push({
          botId: b.id,
          x: b.x,
          y: b.y + 1.4,
          z: b.z,
          dx: gdx / Math.max(0.1, gDist),
          dz: gdz / Math.max(0.1, gDist),
        });
      } else if (gDist > spec.reach * 0.72) {
        const spd = spec.chaseSpeed * crippleScale;
        const dirX = gdx / Math.max(0.01, gDist);
        const dirZ = gdz / Math.max(0.01, gDist);
        let nx = b.x + dirX * spd * dt;
        let nz = b.z + dirZ * spd * dt;
        const res = world.resolveCollision(nx, nz, spec.radius, 1.75 * spec.scale);
        const moved = Math.hypot(res.x - b.x, res.z - b.z);
        if (moved < spd * dt * 0.35 && gDist > 1.2) {
          const sign = b.id % 2 === 0 ? 1 : -1;
          const sideX = -dirZ * sign;
          const sideZ = dirX * sign;
          const alt = world.resolveCollision(
            b.x + sideX * spd * dt * 0.9,
            b.z + sideZ * spd * dt * 0.9,
            spec.radius,
            1.75 * spec.scale
          );
          nx = alt.x;
          nz = alt.z;
        } else {
          nx = res.x;
          nz = res.z;
        }
        b.speed = Math.hypot(nx - b.x, nz - b.z) / Math.max(0.001, dt);
        b.x = nx;
        b.z = nz;
      } else {
        b.speed = 0;
      }
    } else if (b.state === AiState.Suspicious || b.state === AiState.Search) {
      const gdx = b.lkpX - b.x;
      const gdz = b.lkpZ - b.z;
      const gDist = Math.hypot(gdx, gdz);
      if (gDist > 0.65) {
        const spd = spec.walkSpeed * 1.25 * crippleScale;
        const wantYaw = Math.atan2(gdx, gdz);
        b.yaw += Math.max(-4.2 * dt, Math.min(4.2 * dt, wrapAngleDiff(wantYaw, b.yaw)));
        const dirX = gdx / gDist;
        const dirZ = gdz / gDist;
        const res = world.resolveCollision(
          b.x + dirX * spd * dt,
          b.z + dirZ * spd * dt,
          spec.radius,
          1.75 * spec.scale
        );
        b.speed = Math.hypot(res.x - b.x, res.z - b.z) / Math.max(0.001, dt);
        b.x = res.x;
        b.z = res.z;
      } else {
        // Reached Last Known Position -> sweep head left/right searching dark corners
        b.speed = 0;
        b.yaw += Math.sin(b.searchTimer * 2.1 + b.id) * 1.25 * dt;
      }
    } else {
      // Patrol gently near home anchor
      b.patrolPhase += dt * 0.45;
      const tx = b.homeX + Math.sin(b.patrolPhase) * 2.4;
      const tz = b.homeZ + Math.cos(b.patrolPhase * 0.7) * 2.4;
      const pdx = tx - b.x;
      const pdz = tz - b.z;
      const pDist = Math.hypot(pdx, pdz);
      if (pDist > 0.22) {
        const spd = spec.walkSpeed * 0.55 * crippleScale;
        const wantYaw = Math.atan2(pdx, pdz);
        b.yaw += Math.max(-2.4 * dt, Math.min(2.4 * dt, wrapAngleDiff(wantYaw, b.yaw)));
        const step = Math.min(pDist, spd * dt);
        const res = world.resolveCollision(
          b.x + (pdx / pDist) * step,
          b.z + (pdz / pDist) * step,
          spec.radius,
          1.75 * spec.scale
        );
        b.speed = Math.hypot(res.x - b.x, res.z - b.z) / Math.max(0.001, dt);
        b.x = res.x;
        b.z = res.z;
      } else {
        b.speed = 0;
      }
    }
  }

  return out;
}
