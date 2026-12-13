import test from 'node:test';
import assert from 'node:assert/strict';
import {
  AiState,
  ZombieKind,
  applyZombieDamage,
  computeSightRange,
  createZombie,
  emitAcousticStimulus,
  findSilentTakedownTarget,
  stepZombieStealthAi,
} from '../ai/zombieStealthAi.ts';

const flatWorld = (losValue = true) => ({
  hasLos: () => losValue,
  resolveCollision: (x, z) => ({ x, z }),
});

test('dark crouch hides from zombie at 6m while standing with flashlight alerts', () => {
  const bot = createZombie(0, ZombieKind.Shambler, 0, 0, 0); // facing +Z
  assert.equal(computeSightRange(1, false), 4.8);
  assert.equal(computeSightRange(0, true), 22.0);

  const crouchedHiddenPlayer = {
    peerId: 'p1',
    x: 0,
    y: 0,
    z: 6.0,
    yaw: Math.PI,
    speed: 0,
    crouchBlend: 1,
    flashlightOn: false,
    alive: true,
    downed: false,
  };

  for (let i = 0; i < 20; i++) {
    stepZombieStealthAi([bot], [crouchedHiddenPlayer], 'p1', flatWorld(true), 0.1);
  }
  assert.equal(bot.state, AiState.Patrol, 'zombie must stay unaware when player crouches in darkness outside 4.8m');

  const facingBot = createZombie(10, ZombieKind.Shambler, 0, 0, 0); // facing +Z directly at player
  const litStandingPlayer = { ...crouchedHiddenPlayer, crouchBlend: 0, flashlightOn: true };
  for (let i = 0; i < 15; i++) {
    stepZombieStealthAi([facingBot], [litStandingPlayer], 'p1', flatWorld(true), 0.1);
  }
  assert.equal(facingBot.state, AiState.Chase, 'standing with flashlight directly in front must trigger Chase');
});

test('wall occlusion blocks sight AND chasing zombie transitions to Search LKP then de-aggros back to Patrol', () => {
  const bot = createZombie(1, ZombieKind.Shambler, 0, 0, 0);
  bot.state = AiState.Chase;
  bot.suspicion = 1;
  bot.lkpX = 0;
  bot.lkpZ = 8;

  const hiddenBehindWall = {
    peerId: 'p1',
    x: 12,
    y: 0,
    z: 18,
    yaw: 0,
    speed: 0,
    crouchBlend: 1,
    flashlightOn: false,
    alive: true,
    downed: false,
  };

  // Step 2s without LOS -> must switch Chase -> Search (walking toward LKP (0,8), NOT (12,18))
  for (let i = 0; i < 20; i++) {
    stepZombieStealthAi([bot], [hiddenBehindWall], 'p1', flatWorld(false), 0.1);
  }
  assert.equal(bot.state, AiState.Search, 'losing LOS > 1.5s must switch Chase -> Search');
  assert.equal(bot.lkpX, 0, 'LKP must NOT cheat toward hidden player behind wall');

  // Wait out search timer while staying hidden -> zombie gives up & returns to Patrol!
  for (let i = 0; i < 95; i++) {
    stepZombieStealthAi([bot], [hiddenBehindWall], 'p1', flatWorld(false), 0.1);
  }
  assert.equal(bot.state, AiState.Patrol, 'expired search without LOS must de-aggro back to Patrol');
  assert.equal(bot.suspicion, 0);
});

test('shattered distraction bottle lures Patrol zombie toward shatter origin and silent backstab works from behind', () => {
  const bot = createZombie(2, ZombieKind.Shambler, 0, 0, 0); // facing +Z
  emitAcousticStimulus([bot], { x: 8, y: 0.2, z: -2, radius: 15 }, () => true);
  assert.equal(bot.state, AiState.Suspicious);
  assert.equal(bot.lkpX, 8);
  assert.equal(bot.lkpZ, -2);

  // Silent rear takedown eligibility behind unaware Shambler
  const stealthPlayer = {
    peerId: 'p1',
    x: 0,
    y: 0,
    z: -1.4,
    yaw: Math.PI, // looking +Z at zombie back
    speed: 0,
    crouchBlend: 1,
    flashlightOn: false,
    alive: true,
    downed: false,
  };
  const target = findSilentTakedownTarget(stealthPlayer, [bot], () => true);
  assert.ok(target, 'rear crouched player must be able to silent-takedown Suspicious/Patrol Shambler');

  // Shooting leg cripples without one-hit kill
  const hitRes = applyZombieDamage(bot, 35, 'legs', 'p1', 0, -3);
  assert.equal(hitRes.killed, false);
  assert.equal(hitRes.crippledNow, true);
  assert.equal(bot.crippled, true);
});
