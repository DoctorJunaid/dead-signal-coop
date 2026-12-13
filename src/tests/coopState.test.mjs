import test from 'node:test';
import assert from 'node:assert/strict';
import { createZombie, ZombieKind } from '../ai/zombieStealthAi.ts';
import { electAuthoritativeHost } from '../net/coopNet.ts';
import { deserializeCheckpoint, serializeCheckpoint } from '../core/checkpointStore.ts';
import { createInitialArsenal } from '../core/weapons.ts';
import {
  evaluateSquadWipe,
  shouldAutoFireAtTarget,
  stepDownedBleedout,
} from '../core/coopRules.ts';

test('deterministic host election picks lowest lexicographical peerId consistently across all peers', () => {
  const h1 = electAuthoritativeHost('peer_c', ['peer_a', 'peer_b']);
  const h2 = electAuthoritativeHost('peer_a', ['peer_b', 'peer_c']);
  const h3 = electAuthoritativeHost('peer_b', ['peer_c', 'peer_a']);
  assert.equal(h1, 'peer_a');
  assert.equal(h2, 'peer_a');
  assert.equal(h3, 'peer_a');
});

test('mobile auto-fire fires only when crosshair aligns on an unobstructed living zombie within range', () => {
  const z = createZombie(0, ZombieKind.Shambler, 0, -10, 0);
  const aligned = shouldAutoFireAtTarget({
    camX: 0,
    camY: 1.5,
    camZ: 0,
    fwdX: 0,
    fwdY: 0,
    fwdZ: -1,
    bots: [z],
    maxRange: 24,
    hasLos: () => true,
  });
  assert.equal(aligned, true);

  const occluded = shouldAutoFireAtTarget({
    camX: 0,
    camY: 1.5,
    camZ: 0,
    fwdX: 0,
    fwdY: 0,
    fwdZ: -1,
    bots: [z],
    maxRange: 24,
    hasLos: () => false,
  });
  assert.equal(occluded, false, 'wall occlusion must suppress auto-fire');
});

test('squad downed bleed-out and checkpoint round-trip serialize/deserialize cleanly', () => {
  const wipe = evaluateSquadWipe(true, [{ downed: false, hp: 80 }]);
  assert.equal(wipe.allWiped, false);
  const fullWipe = evaluateSquadWipe(true, [{ downed: true, hp: 0 }]);
  assert.equal(fullWipe.allWiped, true);

  const bleed = stepDownedBleedout(true, 0.5, 0.6);
  assert.equal(bleed.expired, true);

  const raw = serializeCheckpoint({
    version: 1,
    act: 2,
    label: 'ACT II CHECKPOINT',
    playerX: 18,
    playerZ: -12,
    playerYaw: -1.5,
    hp: 85,
    weapon: 1,
    arsenal: createInitialArsenal(),
    breakers: [true, false, false],
    gateOpen: true,
    morgueOpen: false,
    lootedIds: ['loot_shotgun'],
    deadBotIds: [0, 1],
    savedAtIso: '2026-12-13T18:45:00.000Z',
  });
  const parsed = deserializeCheckpoint(raw);
  assert.ok(parsed);
  assert.equal(parsed.act, 2);
  assert.equal(parsed.breakers[0], true);
  assert.deepEqual(parsed.deadBotIds, [0, 1]);
});
