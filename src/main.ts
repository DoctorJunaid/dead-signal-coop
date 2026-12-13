import './style.css';
import * as THREE from 'three';
import {
  AiState,
  ZOMBIE_SPECS,
  applyZombieDamage,
  emitAcousticStimulus,
  findSilentTakedownTarget,
  stepZombieStealthAi,
  type HitZone,
  type PlayerTarget,
  type ZombieActor,
} from './ai/zombieStealthAi.ts';
import { AsmrAudioEngine } from './audio/asmrAudio.ts';
import {
  clearLocalCheckpoint,
  loadLocalCheckpoint,
  saveLocalCheckpoint,
  type CheckpointSnapshot,
} from './core/checkpointStore.ts';
import {
  evaluateSquadWipe,
  shouldAutoFireAtTarget,
  stepDownedBleedout,
} from './core/coopRules.ts';
import {
  WEAPON_SPECS,
  createInitialArsenal,
  type WeaponId,
} from './core/weapons.ts';
import { AssetStore } from './engine/assets.ts';
import { SharedFxLight } from './engine/fxLightPool.ts';
import { PostFxPipeline } from './engine/postFx.ts';
import {
  AdaptiveResolutionGovernor,
  createGameRenderer,
  detectMobileHardware,
  type GraphicsPreset,
} from './engine/renderer.ts';
import { RemotePlayerRenderer } from './entities/remotePlayerRenderer.ts';
import { PlayerViewmodel } from './entities/viewmodel.ts';
import { ZombieRenderer } from './entities/zombieRenderer.ts';
import {
  CoopNetClient,
  generateRoomCode,
  packZombiesForSync,
} from './net/coopNet.ts';
import { RapierPhysicsWorld } from './physics/rapierWorld.ts';
import { InputController } from './ui/inputController.ts';
import { MobileTouchControls } from './ui/mobileControls.ts';
import { CompoundWorld } from './world/compoundWorld.ts';

interface BulletTracer {
  line: THREE.Line;
  pos: Float32Array;
  life: number;
}

function rayIntersectSphere(
  ox: number,
  oy: number,
  oz: number,
  dx: number,
  dy: number,
  dz: number,
  cx: number,
  cy: number,
  cz: number,
  rad: number
): number | null {
  const vx = ox - cx;
  const vy = oy - cy;
  const vz = oz - cz;
  const b = vx * dx + vy * dy + vz * dz;
  const c = vx * vx + vy * vy + vz * vz - rad * rad;
  const disc = b * b - c;
  if (disc < 0) return null;
  const t = -b - Math.sqrt(disc);
  return t > 0.05 ? t : null;
}

async function boot(): Promise<void> {
  const bootScreen = document.getElementById('boot-screen')!;
  const bootBar = document.getElementById('boot-bar')!;
  const bootStatus = document.getElementById('boot-status')!;
  const bootPct = document.getElementById('boot-pct')!;
  const bootTip = document.getElementById('boot-tip')!;

  const tips = [
    'HIDE & SEEK: Crouch [C] and kill your lamp [F] to drop zombie sight range from 22m to 4.8m.',
    'DISTRACTION: Throw glass bottles [Q] to pull infected away from narrow doorways.',
    'CO-OP: Share your 6-char room code or invite link — stay close to revive downed squadmates.',
    'CHECKPOINTS: Progress saves automatically at each unlocked sector.',
  ];
  let tipIdx = 0;
  const setBoot = (pct: number, msg: string) => {
    bootBar.style.width = `${pct}%`;
    bootPct.textContent = `${pct}%`;
    bootStatus.textContent = msg;
    bootTip.textContent = tips[tipIdx++ % tips.length];
  };

  const canvas = document.getElementById('viewport') as HTMLCanvasElement;
  const isMobile = detectMobileHardware();
  let preset: GraphicsPreset = isMobile ? 'Fast' : 'High';

  setBoot(12, 'STARTING RAPIER3D PHYSICS & RENDERER');
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(
    75,
    window.innerWidth / Math.max(1, window.innerHeight),
    0.05,
    isMobile ? 96 : 128
  );
  camera.rotation.order = 'YXZ';
  scene.add(camera);

  const gfx = createGameRenderer(canvas, preset);
  const resGov = new AdaptiveResolutionGovernor(gfx.isMobileGpu ? 0.68 : 0.74);
  const postFx = new PostFxPipeline(gfx.renderer, gfx.isMobileGpu);
  const fxLight = new SharedFxLight(scene);
  const audio = new AsmrAudioEngine();
  audio.setMobileMode(isMobile);

  const [physics, assets] = await Promise.all([
    RapierPhysicsWorld.create(),
    Promise.resolve(new AssetStore(gfx.maxAnisotropy)),
  ]);

  setBoot(48, 'BUILDING ST. JUDE CO-OP COMPOUND');
  const world = await CompoundWorld.build(scene, assets, physics, gfx.isMobileGpu);
  const zombies: ZombieActor[] = world.createInitialZombies();

  setBoot(78, 'LOADING CHARACTERS & WEAPONS');
  const [viewmodel, zombieRenderer, remoteRenderer] = await Promise.all([
    PlayerViewmodel.create(assets),
    ZombieRenderer.create(scene, assets, zombies),
    RemotePlayerRenderer.create(scene, assets),
  ]);
  scene.add(viewmodel.root);
  const presetCfgInit = gfx.applyPreset(preset);
  viewmodel.setFlashlightQuality(presetCfgInit.flashlightShadows, presetCfgInit.shadowMapSize);

  setBoot(100, 'READY');
  bootScreen.classList.add('hidden');

  // Pooled tracers
  const tracers: BulletTracer[] = [];
  for (let i = 0; i < 12; i++) {
    const pos = new Float32Array(6);
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    const line = new THREE.Line(
      geo,
      new THREE.LineBasicMaterial({ color: 0xffd28a, transparent: true, opacity: 0.78 })
    );
    line.visible = false;
    line.frustumCulled = false;
    scene.add(line);
    tracers.push({ line, pos, life: 0 });
  }
  let tracerCursor = 0;
  const spawnTracer = (ax: number, ay: number, az: number, bx: number, by: number, bz: number) => {
    const tr = tracers[tracerCursor];
    tracerCursor = (tracerCursor + 1) % tracers.length;
    tr.pos[0] = ax;
    tr.pos[1] = ay;
    tr.pos[2] = az;
    tr.pos[3] = bx;
    tr.pos[4] = by;
    tr.pos[5] = bz;
    (tr.line.geometry.getAttribute('position') as THREE.BufferAttribute).needsUpdate = true;
    tr.line.visible = true;
    tr.life = 0.085;
  };

  // Game & Net State
  const net = new CoopNetClient();
  let callsign = 'REYES-04';
  let activeWeapon: WeaponId = 0;
  let arsenal = createInitialArsenal();
  let playerHp = 100;
  let downed = false;
  let bleedTimer = 30;
  let yaw = 0;
  let pitch = 0;
  let adsBlend = 0;
  let fireCooldown = 0;
  let reloadTimer = 0;
  let reloadQueued = false;
  let damageFlash = 0;
  let camTrauma = 0;
  let footstepAccum = 0;
  let checkpointActSaved = 0;
  let playing = false;
  let invOpen = false;
  let gameOver = false;
  let won = false;
  let autoFireEnabled = isMobile;
  let touchMode = isMobile;
  let autoFireTick = 0;
  let elapsed = 0;
  let runStartTime = 0;

  // DOM References
  const lobbyScreen = document.getElementById('lobby-screen')!;
  const inpCallsign = document.getElementById('inp-callsign') as HTMLInputElement;
  const inpRoom = document.getElementById('inp-room') as HTMLInputElement;
  const btnSolo = document.getElementById('btn-solo')!;
  const btnContinue = document.getElementById('btn-continue')!;
  const btnHost = document.getElementById('btn-host')!;
  const btnJoin = document.getElementById('btn-join')!;
  const btnCopyLink = document.getElementById('btn-copy-link')!;
  const netStatusEl = document.getElementById('lobby-net-status')!;
  const inpSens = document.getElementById('inp-sens') as HTMLInputElement;
  const inpAutoFire = document.getElementById('inp-autofire') as HTMLInputElement;
  const inpTouch = document.getElementById('inp-touch') as HTMLInputElement;

  const hud = document.getElementById('hud')!;
  const hudHurt = document.getElementById('hud-hurt')!;
  const hudZone = document.getElementById('hud-zone')!;
  const hudObj = document.getElementById('hud-obj')!;
  const hudDist = document.getElementById('hud-dist')!;
  const hudSquad = document.getElementById('hud-squad')!;
  const hudRoomTag = document.getElementById('hud-room-tag')!;
  const hudFps = document.getElementById('hud-fps')!;
  const hudEye = document.getElementById('hud-eye')!;
  const hudEyeState = document.getElementById('hud-eye-state')!;
  const hudPrompt = document.getElementById('hud-prompt')!;
  const hudToast = document.getElementById('hud-toast')!;
  const hudHpNum = document.getElementById('hud-hp-num')!;
  const hudHpBar = document.getElementById('hud-hp-bar')!;
  const hudMeds = document.getElementById('hud-meds')!;
  const hudBottles = document.getElementById('hud-bottles')!;
  const hudLamp = document.getElementById('hud-lamp')!;
  const hudWeapon = document.getElementById('hud-weapon')!;
  const hudAmmoMag = document.getElementById('hud-ammo-mag')!;
  const hudAmmoRes = document.getElementById('hud-ammo-res')!;

  const invModal = document.getElementById('inv-modal')!;
  const invBody = document.getElementById('inv-body')!;
  const deathScreen = document.getElementById('death-screen')!;
  const deathMsg = document.getElementById('death-msg')!;
  const winScreen = document.getElementById('win-screen')!;
  const winStats = document.getElementById('win-stats')!;

  let toastTimer = 0;
  const toast = (msg: string, sec = 2.6) => {
    hudToast.textContent = msg;
    hudToast.classList.remove('hidden');
    toastTimer = sec;
  };

  const resetPlayerPose = (x: number, z: number, newYaw: number) => {
    physics.setPlayerPose(x, 0, z);
    yaw = newYaw;
    pitch = 0;
  };

  const applyCheckpoint = (cp: CheckpointSnapshot) => {
    resetPlayerPose(cp.playerX, cp.playerZ, cp.playerYaw);
    playerHp = Math.max(60, cp.hp);
    downed = false;
    bleedTimer = 30;
    activeWeapon = cp.weapon;
    arsenal = JSON.parse(JSON.stringify(cp.arsenal));
    viewmodel.setWeapon(activeWeapon);
    checkpointActSaved = cp.act;
    world.syncStateFromHost(cp.breakers, cp.gateOpen, cp.morgueOpen, cp.lootedIds);
    const deadSet = new Set(cp.deadBotIds);
    const fresh = world.createInitialZombies();
    for (let i = 0; i < zombies.length; i++) {
      Object.assign(zombies[i], fresh[i]);
      if (deadSet.has(zombies[i].id)) {
        zombies[i].state = AiState.Dead;
        zombies[i].hp = 0;
        zombies[i].deathProg = 1;
      }
    }
  };

  const saveActCheckpoint = (act: number, label: string) => {
    if (act <= checkpointActSaved) return;
    checkpointActSaved = act;
    const fp = physics.getPlayerFootPosition();
    saveLocalCheckpoint({
      version: 1,
      act,
      label,
      playerX: Number(fp.x.toFixed(2)),
      playerZ: Number(fp.z.toFixed(2)),
      playerYaw: Number(yaw.toFixed(2)),
      hp: Math.max(70, Math.round(playerHp)),
      weapon: activeWeapon,
      arsenal: JSON.parse(JSON.stringify(arsenal)),
      breakers: [
        world.breakers[0].activated,
        world.breakers[1].activated,
        world.breakers[2].activated,
      ],
      gateOpen: world.gateOpen,
      morgueOpen: world.morgueOpen,
      lootedIds: world.lootNodes.filter((l) => l.collected).map((l) => l.id),
      deadBotIds: zombies.filter((z) => z.state === AiState.Dead).map((z) => z.id),
      savedAtIso: new Date().toISOString(),
    });
    btnContinue.classList.remove('hidden');
    toast(`CHECKPOINT SAVED · ${label}`, 2.6);
  };

  const resetFullRun = () => {
    clearLocalCheckpoint();
    checkpointActSaved = 0;
    btnContinue.classList.add('hidden');
    world.resetBarrelsAndLoot();
    const fresh = world.createInitialZombies();
    for (let i = 0; i < zombies.length; i++) Object.assign(zombies[i], fresh[i]);
    arsenal = createInitialArsenal();
    activeWeapon = 0;
    viewmodel.setWeapon(0);
    playerHp = 100;
    downed = false;
    bleedTimer = 30;
    gameOver = false;
    won = false;
    runStartTime = elapsed;
    resetPlayerPose(0, 62, 0);
  };

  if (loadLocalCheckpoint()) {
    btnContinue.classList.remove('hidden');
  }

  const updateNetStatusUi = () => {
    if (!net.connected) {
      netStatusEl.textContent = 'OFFLINE · SOLO READY';
      hudRoomTag.textContent = 'SOLO';
      btnCopyLink.classList.add('hidden');
    } else {
      const count = 1 + net.peers.size;
      const role = net.isHost() ? 'HOST' : 'CLIENT';
      netStatusEl.textContent = `ROOM ${net.roomCode} · ${count} PLAYER(S) · ${role}`;
      hudRoomTag.textContent = `${net.roomCode} (${count}/4)`;
      btnCopyLink.classList.remove('hidden');
    }
  };
  net.onPeersChanged = updateNetStatusUi;

  // Apply barrel explosion damage & light burst
  const detonateBarrel = (idx: number) => {
    const br = world.barrels[idx];
    if (!br || br.exploded) return;
    br.exploded = true;
    br.mesh.visible = false;
    world.triggerBlastLight(br.x, br.z);
    audio.playExplosion(br.x, 1.2, br.z);
    camTrauma = Math.min(1, camTrauma + 0.55);

    if (net.isHost()) {
      emitAcousticStimulus(zombies, { x: br.x, y: 1, z: br.z, radius: 28, instantAggro: true }, (ax, ay, az, bx, by, bz) =>
        physics.hasLineOfSight(ax, ay, az, bx, by, bz)
      );
      for (const z of zombies) {
        if (z.state === AiState.Dead) continue;
        const d = Math.hypot(z.x - br.x, z.z - br.z);
        if (d < 6.8) {
          applyZombieDamage(z, 260 * (1 - d / 7.2), 'body', net.localPeerId, br.x, br.z);
        }
      }
    }
  };

  // Core Player Actions
  const doFire = () => {
    if (!playing || downed || reloadTimer > 0 || fireCooldown > 0) return;
    const spec = WEAPON_SPECS[activeWeapon];
    if (!spec.isMelee && arsenal.mag[activeWeapon] <= 0) {
      audio.playDryFire();
      fireCooldown = 0.25;
      if (arsenal.reserve[activeWeapon] > 0) doReload();
      return;
    }

    fireCooldown = spec.fireIntervalSec;
    if (!spec.isMelee) arsenal.mag[activeWeapon]--;

    viewmodel.triggerShot(activeWeapon);
    audio.playShot(activeWeapon);
    camTrauma = Math.min(1, camTrauma + (activeWeapon === 1 ? 0.24 : 0.09));
    pitch = Math.min(1.42, pitch + spec.recoilPitch * (1 - adsBlend * 0.45));
    yaw += (Math.random() - 0.5) * spec.recoilYaw;

    const fwd = new THREE.Vector3(0, 0, -1).applyQuaternion(camera.quaternion).normalize();
    const fp = physics.getPlayerFootPosition();
    const ox = fp.x;
    const oy = fp.y + physics.getEyeHeight();
    const oz = fp.z;

    // Emit firearm noise stimulus to Hide-and-Seek AI
    if (net.isHost()) {
      emitAcousticStimulus(
        zombies,
        {
          x: ox,
          y: oy,
          z: oz,
          radius: spec.alertRadius,
          instantAggro: !spec.isMelee,
          sourcePeerId: net.localPeerId,
        },
        (ax, ay, az, bx, by, bz) => physics.hasLineOfSight(ax, ay, az, bx, by, bz)
      );
    }

    // Cast pellets
    const spread = THREE.MathUtils.lerp(spec.hipSpreadRad, spec.adsSpreadRad, adsBlend);
    const muzzle = viewmodel.getMuzzleWorldPos();

    for (let p = 0; p < spec.pellets; p++) {
      const dx = fwd.x + (Math.random() - 0.5) * 2 * spread;
      const dy = fwd.y + (Math.random() - 0.5) * 2 * spread;
      const dz = fwd.z + (Math.random() - 0.5) * 2 * spread;
      const dl = Math.hypot(dx, dy, dz) || 1;
      const rdx = dx / dl;
      const rdy = dy / dl;
      const rdz = dz / dl;

      const worldHit = physics.raycastWorld(ox, oy, oz, rdx, rdy, rdz, spec.range);
      const maxT = worldHit ? worldHit.distance : spec.range;

      // Check explosive barrels
      for (const br of world.barrels) {
        if (br.exploded) continue;
        const bt = rayIntersectSphere(ox, oy, oz, rdx, rdy, rdz, br.x, 0.58, br.z, 0.52);
        if (bt !== null && bt <= maxT + 0.15) {
          detonateBarrel(br.id);
          net.emitEvent({ kind: 'barrel', index: br.id, x: br.x, z: br.z });
        }
      }

      // Check zombie 3-zone hitboxes (Head / Body / Legs)
      let bestBot: { actor: ZombieActor; zone: HitZone; dist: number } | null = null;
      for (const z of zombies) {
        if (z.state === AiState.Dead) continue;
        const zs = ZOMBIE_SPECS[z.kind];
        const headT = rayIntersectSphere(ox, oy, oz, rdx, rdy, rdz, z.x, 1.56 * zs.scale, z.z, 0.22 * zs.scale);
        const bodyT = rayIntersectSphere(ox, oy, oz, rdx, rdy, rdz, z.x, 1.05 * zs.scale, z.z, 0.34 * zs.scale);
        const legT = rayIntersectSphere(ox, oy, oz, rdx, rdy, rdz, z.x, 0.45 * zs.scale, z.z, 0.32 * zs.scale);

        const pick = (zone: HitZone, t: number | null) => {
          if (t !== null && t <= maxT && (!bestBot || t < bestBot.dist)) {
            bestBot = { actor: z, zone, dist: t };
          }
        };
        pick('head', headT);
        pick('body', bodyT);
        pick('legs', legT);
      }

      if (bestBot) {
        const hitRec = bestBot as { actor: ZombieActor; zone: HitZone; dist: number };
        const dmg =
          hitRec.zone === 'head'
            ? spec.baseDamage * spec.headMult
            : hitRec.zone === 'legs'
              ? spec.baseDamage * spec.legMult
              : spec.baseDamage;
        const hx = ox + rdx * hitRec.dist;
        const hy = oy + rdy * hitRec.dist;
        const hz = oz + rdz * hitRec.dist;
        audio.playZombieHit(hx, hy, hz);
        if (!spec.isMelee && p === 0) {
          spawnTracer(muzzle.x, muzzle.y, muzzle.z, hx, hy, hz);
          net.emitEvent({ kind: 'shot', x: muzzle.x, y: muzzle.y, z: muzzle.z, tx: hx, ty: hy, tz: hz, weapon: activeWeapon });
        }
        if (net.isHost()) {
          applyZombieDamage(hitRec.actor, dmg, hitRec.zone, net.localPeerId, ox, oz);
        } else {
          net.emitEvent({ kind: 'zombieHit', botId: hitRec.actor.id, damage: dmg, zone: hitRec.zone, ax: ox, az: oz });
        }
      } else if (!spec.isMelee && p === 0) {
        const tx = ox + rdx * maxT;
        const ty = oy + rdy * maxT;
        const tz = oz + rdz * maxT;
        spawnTracer(muzzle.x, muzzle.y, muzzle.z, tx, ty, tz);
        net.emitEvent({ kind: 'shot', x: muzzle.x, y: muzzle.y, z: muzzle.z, tx, ty, tz, weapon: activeWeapon });
      }
    }
  };

  const doReload = () => {
    const spec = WEAPON_SPECS[activeWeapon];
    if (spec.isMelee || reloadTimer > 0 || arsenal.mag[activeWeapon] >= spec.magSize || arsenal.reserve[activeWeapon] <= 0) {
      return;
    }
    reloadTimer = spec.reloadSec;
    reloadQueued = true;
    audio.playReload();
  };

  const doBottle = () => {
    if (!playing || downed || arsenal.bottles <= 0) return;
    arsenal.bottles--;
    const fp = physics.getPlayerFootPosition();
    const ox = fp.x;
    const oy = fp.y + physics.getEyeHeight();
    const oz = fp.z;
    const fwd = new THREE.Vector3(0, 0, -1).applyQuaternion(camera.quaternion).normalize();
    physics.throwBottle(ox, oy, oz, fwd.x, fwd.y, fwd.z);
    net.emitEvent({ kind: 'bottle', ox, oy, oz, dx: fwd.x, dy: fwd.y, dz: fwd.z });
    toast('BOTTLE THROWN — LURES INFECTED TO IMPACT', 1.8);
  };

  const doMedkit = () => {
    if (!playing || downed || arsenal.medkits <= 0 || playerHp >= 100) return;
    arsenal.medkits--;
    playerHp = Math.min(100, playerHp + 55);
    audio.playMedkitHiss();
    toast('MEDKIT APPLIED (+55 VITALS)', 1.8);
  };

  const doMeleeOrTakedown = () => {
    if (!playing || downed) return;
    const fp = physics.getPlayerFootPosition();
    const target: PlayerTarget = {
      peerId: net.localPeerId,
      x: fp.x,
      y: fp.y,
      z: fp.z,
      yaw,
      speed: 0,
      crouchBlend: input.isCrouching() ? 1 : 0,
      flashlightOn: viewmodel.isFlashlightOn(),
      alive: true,
      downed: false,
    };
    const stealthVictim = findSilentTakedownTarget(target, zombies, (ax, ay, az, bx, by, bz) =>
      physics.hasLineOfSight(ax, ay, az, bx, by, bz)
    );
    if (stealthVictim && ZOMBIE_SPECS[stealthVictim.kind].stealthOneShot) {
      viewmodel.triggerShot(3);
      audio.playZombieHit(stealthVictim.x, 1.3, stealthVictim.z);
      if (net.isHost()) {
        applyZombieDamage(stealthVictim, 999, 'head', net.localPeerId, fp.x, fp.z);
      } else {
        net.emitEvent({ kind: 'zombieHit', botId: stealthVictim.id, damage: 999, zone: 'head', ax: fp.x, az: fp.z });
      }
      toast('SILENT TAKEDOWN (UNDETECTED)', 2.0);
      return;
    }

    const prev = activeWeapon;
    activeWeapon = 3;
    fireCooldown = 0;
    doFire();
    activeWeapon = prev;
  };

  const getNearestInteract = (): { id: string; prompt: string; fn: () => void } | null => {
    const fp = physics.getPlayerFootPosition();

    // 1. Revive downed co-op teammate
    for (const [peerId, p] of net.peers.entries()) {
      if (p.downed && Math.hypot(p.x - fp.x, p.z - fp.z) < 2.5) {
        return {
          id: `revive:${peerId}`,
          prompt: `[E] REVIVE ${p.name}`,
          fn: () => {
            net.emitEvent({ kind: 'revive', targetPeerId: peerId });
            toast(`REVIVING ${p.name}...`, 1.8);
          },
        };
      }
    }

    // 2. Act I Intake Gate
    if (!world.gateOpen && Math.hypot(fp.x - 0, fp.z - 46) < 3.4) {
      return {
        id: 'gate',
        prompt: '[E] UNLOCK INTAKE GATE',
        fn: () => {
          world.setGateOpen(true);
          saveActCheckpoint(1, 'ACT I · COURTYARD BREACHED');
          net.emitEvent({ kind: 'interact', targetId: 'gate' });
        },
      };
    }

    // 3. Breakers A, B, C
    for (const br of world.breakers) {
      if (!br.activated && Math.hypot(fp.x - br.x, fp.z - br.z) < 2.8) {
        return {
          id: br.id,
          prompt: `[E] FLIP ${br.label}`,
          fn: () => {
            br.activated = true;
            br.ledMat.color.setHex(0x56a35e);
            audio.playSwitch();
            saveActCheckpoint(br.key === 'C' ? 4 : br.key === 'B' ? 3 : 2, `${br.label} ONLINE`);
            net.emitEvent({ kind: 'interact', targetId: br.id });
          },
        };
      }
    }

    // 4. North Morgue Door
    if (!world.morgueOpen && Math.hypot(fp.x - 0, fp.z - -28) < 3.4) {
      const ready = world.breakers[0].activated && world.breakers[1].activated;
      return {
        id: 'morgue',
        prompt: ready ? '[E] UNSEAL NORTH MORGUE' : 'LOCKED · RESTORE BREAKERS A & B FIRST',
        fn: () => {
          if (!ready) return;
          world.setMorgueOpen(true);
          saveActCheckpoint(3, 'NORTH MORGUE UNSEALED');
          net.emitEvent({ kind: 'interact', targetId: 'morgue' });
        },
      };
    }

    // 5. Extraction South Gate (after Breaker C)
    if (world.breakers[2].activated && Math.hypot(fp.x - 0, fp.z - 68) < 4.5) {
      return {
        id: 'extract',
        prompt: '[E] EXTRACT WITH SQUAD',
        fn: () => {
          world.extracted = true;
          won = true;
          playing = false;
          input.releaseLock();
          input.setVirtualLocked(false);
          const secs = Math.round(elapsed - runStartTime);
          winStats.textContent = `Compound cleared in ${secs}s · Squadmates: ${1 + net.peers.size}`;
          winScreen.classList.remove('hidden');
          net.emitEvent({ kind: 'interact', targetId: 'extract' });
        },
      };
    }

    // 6. Loot Caches
    for (const l of world.lootNodes) {
      if (!l.collected && Math.hypot(fp.x - l.x, fp.z - l.z) < 2.4) {
        return {
          id: l.id,
          prompt: `[E] TAKE ${l.label}`,
          fn: () => {
            l.collected = true;
            l.mesh.visible = false;
            audio.playSwitch();
            if (l.kind === 'shotgun') {
              arsenal.unlocked[1] = true;
              arsenal.reserve[1] += 12;
              activeWeapon = 1;
              viewmodel.setWeapon(1);
            } else if (l.kind === 'm4') {
              arsenal.unlocked[2] = true;
              arsenal.reserve[2] += 45;
              activeWeapon = 2;
              viewmodel.setWeapon(2);
            } else if (l.kind === 'medkit') {
              arsenal.medkits++;
              arsenal.bottles++;
              arsenal.reserve[0] += 12;
            } else if (l.kind === 'bottle') {
              arsenal.bottles += 2;
            } else {
              arsenal.reserve[0] += 16;
              arsenal.reserve[1] += 8;
              arsenal.reserve[2] += 30;
            }
            toast(`ACQUIRED ${l.label}`, 2.2);
            net.emitEvent({ kind: 'interact', targetId: l.id });
          },
        };
      }
    }

    return null;
  };

  const switchWeapon = (kind: WeaponId) => {
    if (!arsenal.unlocked[kind]) {
      toast(`${WEAPON_SPECS[kind].name} NOT FOUND YET`, 1.8);
      return;
    }
    if (activeWeapon !== kind) {
      activeWeapon = kind;
      reloadTimer = 0;
      reloadQueued = false;
      viewmodel.setWeapon(kind);
      audio.playSwitch();
    }
  };

  const toggleInventory = () => {
    invOpen = !invOpen;
    invModal.classList.toggle('hidden', !invOpen);
    if (invOpen) {
      input.releaseLock();
      const lines = [
        `<strong>ROOM:</strong> ${net.connected ? net.roomCode : 'OFFLINE SOLO'}`,
        `<strong>WEAPONS:</strong> ${([0, 1, 2, 3] as WeaponId[])
          .filter((k) => arsenal.unlocked[k])
          .map((k) => `${WEAPON_SPECS[k].name} (${k === 3 ? 'INF' : `${arsenal.mag[k]}/${arsenal.reserve[k]}`})`)
          .join(' · ')}`,
        `<strong>SUPPLIES:</strong> Medkits: ${arsenal.medkits} [H] · Distraction Bottles: ${arsenal.bottles} [Q]`,
        `<strong>BREAKERS:</strong> A:${world.breakers[0].activated ? 'ON' : 'OFF'} · B:${world.breakers[1].activated ? 'ON' : 'OFF'} · C:${world.breakers[2].activated ? 'ON' : 'OFF'}`,
      ];
      invBody.innerHTML = lines.map((x) => `<div>${x}</div>`).join('');
    }
  };

  const input = new InputController(canvas, {
    onFire: doFire,
    onReload: doReload,
    onInteract: () => getNearestInteract()?.fn(),
    onBottle: doBottle,
    onMedkit: doMedkit,
    onMelee: doMeleeOrTakedown,
    onPing: () => {
      const fwd = new THREE.Vector3(0, 0, -1).applyQuaternion(camera.quaternion).normalize();
      const fp = physics.getPlayerFootPosition();
      const hit = physics.raycastWorld(fp.x, fp.y + physics.getEyeHeight(), fp.z, fwd.x, fwd.y, fwd.z, 45);
      const px = hit ? hit.x : fp.x + fwd.x * 12;
      const py = hit ? hit.y : fp.y + 0.5;
      const pz = hit ? hit.z : fp.z + fwd.z * 12;
      remoteRenderer.spawnPing(px, py, pz);
      audio.playPing();
      net.emitEvent({ kind: 'ping', x: px, y: py, z: pz, label: callsign });
    },
    onFlashlight: () => {
      viewmodel.toggleFlashlight();
      audio.playFlashlightClick();
    },
    onToggleInventory: toggleInventory,
    onSwitchWeapon: switchWeapon,
    onLockChange: (locked) => {
      if (!touchMode && !invOpen && !gameOver && !won) {
        playing = locked;
        lobbyScreen.classList.toggle('hidden', locked);
        hud.classList.toggle('hidden', !locked);
      }
    },
  });

  const mobileControls = new MobileTouchControls(input, {
    onFire: doFire,
    onReload: doReload,
    onInteract: () => getNearestInteract()?.fn(),
    onBottle: doBottle,
    onMedkit: doMedkit,
    onMelee: doMeleeOrTakedown,
    onFlashlight: () => {
      viewmodel.toggleFlashlight();
      audio.playFlashlightClick();
    },
    onPing: () => {
      const fwd = new THREE.Vector3(0, 0, -1).applyQuaternion(camera.quaternion).normalize();
      const fp = physics.getPlayerFootPosition();
      remoteRenderer.spawnPing(fp.x + fwd.x * 8, 0.2, fp.z + fwd.z * 8);
      audio.playPing();
    },
    onInventory: toggleInventory,
    onSwitchWeapon: switchWeapon,
    onPause: () => {
      playing = false;
      input.setVirtualLocked(false);
      lobbyScreen.classList.remove('hidden');
      hud.classList.add('hidden');
    },
  });

  inpTouch.checked = touchMode;
  inpAutoFire.checked = autoFireEnabled;
  mobileControls.setEnabled(touchMode);

  // Incoming Network World & Event Handlers
  net.onWorldSync = (payload) => {
    world.syncStateFromHost(payload.breakers, payload.gateOpen, payload.morgueOpen, payload.lootedIds);
    if (payload.extracted && !won) {
      won = true;
      playing = false;
      winStats.textContent = 'Squad extracted cleanly!';
      winScreen.classList.remove('hidden');
    }
    for (const row of payload.zombies) {
      const z = zombies[row[0]];
      if (!z) continue;
      z.x = row[1];
      z.z = row[2];
      z.yaw = row[3];
      z.state = row[4] as AiState;
      z.hp = row[5];
      z.crippled = row[6] === 1;
      z.attackWindup = row[7];
      z.flinchTimer = row[8];
    }
  };

  net.onEvent = (ev) => {
    if (ev.kind === 'shot') {
      spawnTracer(ev.x, ev.y, ev.z, ev.tx, ev.ty, ev.tz);
      audio.playShot(ev.weapon, ev.x, ev.y, ev.z);
    } else if (ev.kind === 'bottle') {
      physics.throwBottle(ev.ox, ev.oy, ev.oz, ev.dx, ev.dy, ev.dz);
    } else if (ev.kind === 'ping') {
      remoteRenderer.spawnPing(ev.x, ev.y, ev.z);
      audio.playPing();
    } else if (ev.kind === 'barrel') {
      detonateBarrel(ev.index);
    } else if (ev.kind === 'zombieHit' && net.isHost()) {
      const z = zombies[ev.botId];
      if (z) applyZombieDamage(z, ev.damage, ev.zone, null, ev.ax, ev.az);
    } else if (ev.kind === 'hurt' && ev.targetPeerId === net.localPeerId && !downed) {
      playerHp = Math.max(0, playerHp - ev.damage);
      damageFlash = 1.0;
      camTrauma = Math.min(1, camTrauma + 0.42);
      audio.playPlayerHurt();
      if (playerHp <= 0) {
        downed = true;
        bleedTimer = 30;
        if (net.peers.size === 0) {
          gameOver = true;
          playing = false;
          input.releaseLock();
          input.setVirtualLocked(false);
          deathScreen.classList.remove('hidden');
        } else {
          toast('YOU ARE DOWNED! TEAMMATES CAN REVIVE [E]', 3.5);
        }
      }
    } else if (ev.kind === 'revive' && ev.targetPeerId === net.localPeerId && downed) {
      downed = false;
      playerHp = 65;
      toast('REVIVED BY SQUADMATE!', 2.5);
    } else if (ev.kind === 'interact') {
      if (ev.targetId === 'gate') world.setGateOpen(true);
      else if (ev.targetId === 'morgue') world.setMorgueOpen(true);
      else if (ev.targetId.startsWith('brk_')) {
        const br = world.breakers.find((b) => b.id === ev.targetId);
        if (br) {
          br.activated = true;
          br.ledMat.color.setHex(0x56a35e);
        }
      } else {
        const lt = world.lootNodes.find((l) => l.id === ev.targetId);
        if (lt) {
          lt.collected = true;
          lt.mesh.visible = false;
        }
      }
    } else if (ev.kind === 'restartCheckpoint') {
      const cp = loadLocalCheckpoint();
      if (cp) applyCheckpoint(cp);
      else resetFullRun();
    }
  };

  // Lobby & Settings Wiring
  const enterGameplay = () => {
    audio.ensureRunning();
    callsign = inpCallsign.value.trim().toUpperCase() || 'REYES-04';
    lobbyScreen.classList.add('hidden');
    deathScreen.classList.add('hidden');
    winScreen.classList.add('hidden');
    hud.classList.remove('hidden');
    playing = true;
    gameOver = false;
    won = false;
    if (touchMode) input.setVirtualLocked(true);
    else input.requestLock();
  };

  btnSolo.addEventListener('click', () => {
    net.leave();
    resetFullRun();
    enterGameplay();
  });
  btnContinue.addEventListener('click', () => {
    net.leave();
    const cp = loadLocalCheckpoint();
    if (cp) applyCheckpoint(cp);
    enterGameplay();
  });
  btnHost.addEventListener('click', () => {
    const code = inpRoom.value.trim().toUpperCase() || generateRoomCode();
    inpRoom.value = code;
    net.join(code);
    resetFullRun();
    enterGameplay();
  });
  btnJoin.addEventListener('click', () => {
    const code = inpRoom.value.trim().toUpperCase();
    if (!code) {
      toast('ENTER ROOM CODE FIRST', 2.0);
      return;
    }
    net.join(code);
    resetFullRun();
    enterGameplay();
  });
  btnCopyLink.addEventListener('click', () => {
    const url = `${window.location.origin}${window.location.pathname}?room=${net.roomCode}`;
    void navigator.clipboard?.writeText(url);
    toast(`COPIED INVITE LINK (${net.roomCode})`, 2.2);
  });

  document.getElementById('inv-close')!.addEventListener('click', () => {
    toggleInventory();
    if (!touchMode) input.requestLock();
  });
  document.getElementById('btn-retry-cp')!.addEventListener('click', () => {
    const cp = loadLocalCheckpoint();
    if (cp) applyCheckpoint(cp);
    else resetFullRun();
    enterGameplay();
  });
  document.getElementById('btn-restart-run')!.addEventListener('click', () => {
    resetFullRun();
    enterGameplay();
  });
  document.getElementById('btn-play-again')!.addEventListener('click', () => {
    resetFullRun();
    enterGameplay();
  });

  document.querySelectorAll<HTMLButtonElement>('.preset-btn').forEach((b) => {
    b.addEventListener('click', () => {
      preset = b.dataset.preset as GraphicsPreset;
      document.querySelectorAll('.preset-btn').forEach((x) => x.classList.toggle('active', x === b));
      const cfg = gfx.applyPreset(preset);
      viewmodel.setFlashlightQuality(cfg.flashlightShadows, cfg.shadowMapSize);
      resGov.reset();
    });
  });
  inpSens.addEventListener('input', () => input.setSensitivity(Number(inpSens.value), 0.65));
  inpAutoFire.addEventListener('change', () => (autoFireEnabled = inpAutoFire.checked));
  inpTouch.addEventListener('change', () => {
    touchMode = inpTouch.checked;
    mobileControls.setEnabled(touchMode);
  });

  const urlRoom = new URLSearchParams(window.location.search).get('room');
  if (urlRoom) inpRoom.value = urlRoom.toUpperCase();

  // Auto-resize cleanly
  window.addEventListener('resize', () => {
    const w = window.innerWidth;
    const h = window.innerHeight;
    camera.aspect = w / Math.max(1, h);
    camera.updateProjectionMatrix();
    gfx.resize(w, h);
    postFx.resize(w, h, gfx.getPixelRatio());
  });

  lobbyScreen.classList.remove('hidden');

  // Main Frame Loop
  let prevMs = performance.now();
  let fpsTimer = 0;
  let fpsFrames = 0;

  const tick = (nowMs: number) => {
    if (document.hidden) {
      prevMs = nowMs;
      requestAnimationFrame(tick);
      return;
    }
    const rawMs = nowMs - prevMs;
    prevMs = nowMs;
    const dt = Math.min(0.05, Math.max(0.001, rawMs / 1000));
    elapsed += dt;

    fpsFrames++;
    fpsTimer += dt;
    if (fpsTimer >= 0.4) {
      hudFps.textContent = `${Math.round(fpsFrames / fpsTimer)} FPS`;
      fpsFrames = 0;
      fpsTimer = 0;
    }

    if (playing && resGov.sample(rawMs)) {
      gfx.setResolutionScale(resGov.getScale());
      postFx.resize(window.innerWidth, window.innerHeight, gfx.getPixelRatio());
    }

    let playerSpeed = 0;
    let crouchBlend = input.isCrouching() ? 1 : 0;
    if (playing) {
      if (fireCooldown > 0) fireCooldown = Math.max(0, fireCooldown - dt);
      if (reloadTimer > 0) {
        reloadTimer = Math.max(0, reloadTimer - dt);
        if (reloadTimer === 0 && reloadQueued) {
          reloadQueued = false;
          const spec = WEAPON_SPECS[activeWeapon];
          const need = spec.magSize - arsenal.mag[activeWeapon];
          const take = Math.min(need, arsenal.reserve[activeWeapon]);
          arsenal.mag[activeWeapon] += take;
          arsenal.reserve[activeWeapon] -= take;
        }
      }

      const inp = input.consumeFrame();
      if (!downed) {
        yaw += inp.dyaw;
        pitch = Math.max(-1.42, Math.min(1.42, pitch + inp.dpitch));
        const moved = physics.stepPlayer(inp.forward, inp.strafe, yaw, inp.sprint, inp.crouch, inp.jump, dt);
        playerSpeed = moved.speed;
        crouchBlend = moved.crouchBlend;
      } else {
        const b = stepDownedBleedout(downed, bleedTimer, dt);
        bleedTimer = b.bleedTimer;
        if (b.expired) {
          const wipe = evaluateSquadWipe(true, Array.from(net.peers.values()));
          if (wipe.allWiped) {
            gameOver = true;
            playing = false;
            deathMsg.textContent = 'Whole squad fell. Host can retry from last checkpoint.';
            deathScreen.classList.remove('hidden');
          }
        }
      }

      adsBlend += ((inp.ads && !downed ? 1 : 0) - adsBlend) * Math.min(1, dt * 12);

      // Continuous Auto-Fire for Weapon 2 (M4A1) or Mobile Auto-Fire
      if (input.isTriggerHeld() && WEAPON_SPECS[activeWeapon].auto) {
        doFire();
      } else if (touchMode && autoFireEnabled && !downed && (autoFireTick++ & 2) === 0) {
        const fp = physics.getPlayerFootPosition();
        const fwd = new THREE.Vector3(0, 0, -1).applyQuaternion(camera.quaternion).normalize();
        const aligned = shouldAutoFireAtTarget({
          camX: fp.x,
          camY: fp.y + physics.getEyeHeight(),
          camZ: fp.z,
          fwdX: fwd.x,
          fwdY: fwd.y,
          fwdZ: fwd.z,
          bots: zombies,
          maxRange: WEAPON_SPECS[activeWeapon].range,
          hasLos: (ax, ay, az, bx, by, bz) => physics.hasLineOfSight(ax, ay, az, bx, by, bz),
        });
        if (aligned) doFire();
      }

      // Footsteps
      if (playerSpeed > 0.6 && !downed) {
        footstepAccum += playerSpeed * dt;
        if (footstepAccum > 1.7) {
          footstepAccum = 0;
          const fp = physics.getPlayerFootPosition();
          audio.playFootstep(crouchBlend > 0.5, fp.z > 2);
        }
      }
    }

    // Step Thrown Bottles & Shatter Distraction Acoustics
    const bottleRes = physics.stepBottles(dt);
    for (const sh of bottleRes.shattered) {
      audio.playBottleShatter(sh.x, sh.y, sh.z);
      if (net.isHost()) {
        emitAcousticStimulus(
          zombies,
          { x: sh.x, y: sh.y, z: sh.z, radius: 16.0, instantAggro: false },
          (ax, ay, az, bx, by, bz) => physics.hasLineOfSight(ax, ay, az, bx, by, bz)
        );
      }
    }

    // Update Camera Rig & Viewmodel
    const footPos = physics.getPlayerFootPosition();
    const eyeY = footPos.y + physics.getEyeHeight();
    camTrauma = Math.max(0, camTrauma - dt * 1.8);
    const shake = camTrauma * camTrauma;
    camera.position.set(footPos.x, eyeY - (downed ? 0.65 : 0), footPos.z);
    camera.rotation.set(
      pitch + Math.sin(elapsed * 31) * 0.03 * shake,
      yaw + Math.cos(elapsed * 27) * 0.03 * shake,
      Math.sin(elapsed * 37) * 0.04 * shake
    );
    camera.fov = THREE.MathUtils.lerp(75, 58, adsBlend);
    camera.updateProjectionMatrix();

    audio.updateListener(camera);

    // Near-field raycast prevents blinding white flashlight washout up close
    const fwdRay = new THREE.Vector3(0, 0, -1).applyQuaternion(camera.quaternion).normalize();
    const wallHit = physics.raycastWorld(footPos.x, eyeY, footPos.z, fwdRay.x, fwdRay.y, fwdRay.z, 3.0);
    const nearDist = wallHit ? wallHit.distance : 3.0;

    fxLight.beginFrame();
    viewmodel.update(camera, dt, elapsed, playerSpeed, adsBlend, crouchBlend, nearDist, fxLight);
    world.update(dt, elapsed, camera.position, fxLight, bottleRes.activePos, preset === 'High');
    fxLight.commit();

    // Host Authority: Step 5-State Hide-and-Seek AI across ALL Squad Players!
    let maxSusp = 0;
    let anyChase = false;
    if (playing && net.isHost()) {
      const targets: PlayerTarget[] = [
        {
          peerId: net.localPeerId,
          x: footPos.x,
          y: footPos.y,
          z: footPos.z,
          yaw,
          speed: playerSpeed,
          crouchBlend,
          flashlightOn: viewmodel.isFlashlightOn(),
          alive: true,
          downed,
        },
        ...Array.from(net.peers.values()).map((rp) => ({
          peerId: rp.peerId,
          x: rp.x,
          y: rp.y,
          z: rp.z,
          yaw: rp.yaw,
          speed: rp.speed,
          crouchBlend: rp.crouch,
          flashlightOn: rp.lamp,
          alive: rp.hp > 0,
          downed: rp.downed,
        })),
      ];

      const aiEvents = stepZombieStealthAi(
        zombies,
        targets,
        net.localPeerId,
        {
          hasLos: (ax, ay, az, bx, by, bz) => physics.hasLineOfSight(ax, ay, az, bx, by, bz),
          resolveCollision: (x, z, r, h) => physics.resolveNpcCollision(x, z, r, h),
        },
        dt
      );
      maxSusp = aiEvents.maxSuspicionNearPlayer;
      anyChase = aiEvents.anyChasingNearPlayer;

      for (const sp of aiEvents.spottedNow) {
        audio.playZombieGroan(sp.x, 1.5, sp.z);
      }
      for (const atk of aiEvents.attacksStarted) {
        audio.playZombieAttack(atk.x, atk.y, atk.z);
      }
      for (const hit of aiEvents.playerHits) {
        if (hit.peerId === net.localPeerId && !downed) {
          playerHp = Math.max(0, playerHp - hit.damage);
          damageFlash = 1.0;
          camTrauma = Math.min(1, camTrauma + 0.45);
          audio.playPlayerHurt();
          if (playerHp <= 0) {
            downed = true;
            bleedTimer = 30;
            if (net.peers.size === 0) {
              gameOver = true;
              playing = false;
              input.releaseLock();
              input.setVirtualLocked(false);
              deathScreen.classList.remove('hidden');
            }
          }
        } else if (hit.peerId !== net.localPeerId) {
          net.emitEvent({
            kind: 'hurt',
            targetPeerId: hit.peerId,
            damage: hit.damage,
            fromX: hit.fromX,
            fromZ: hit.fromZ,
          });
        }
      }

      // Broadcast world snapshot at 15 Hz when connected
      net.broadcastWorld(
        {
          act: world.getCurrentAct(),
          breakers: [
            world.breakers[0].activated,
            world.breakers[1].activated,
            world.breakers[2].activated,
          ],
          gateOpen: world.gateOpen,
          morgueOpen: world.morgueOpen,
          extracted: world.extracted,
          checkpointAct: checkpointActSaved,
          lootedIds: world.lootNodes.filter((l) => l.collected).map((l) => l.id),
          zombies: packZombiesForSync(zombies),
        },
        nowMs
      );
    } else if (playing) {
      // Client still gauges local suspicion audio
      for (const z of zombies) {
        if (z.state === AiState.Dead) continue;
        if (Math.hypot(z.x - footPos.x, z.z - footPos.z) < 22) {
          if (z.state === AiState.Chase) anyChase = true;
          maxSusp = Math.max(maxSusp, z.suspicion);
        }
      }
    }

    // Broadcast Local Pose at 20 Hz
    if (playing && net.connected) {
      net.broadcastPose(
        {
          name: callsign,
          x: footPos.x,
          y: footPos.y,
          z: footPos.z,
          yaw,
          pitch,
          speed: playerSpeed,
          crouch: crouchBlend,
          lamp: viewmodel.isFlashlightOn(),
          weapon: activeWeapon,
          hp: playerHp,
          downed,
        },
        nowMs
      );
    }

    audio.updateTension(maxSusp, anyChase, dt);
    zombieRenderer.update(zombies, camera.position, dt, elapsed, preset === 'Fast');
    remoteRenderer.update(net.peers, dt);

    // Update Tracers
    for (const tr of tracers) {
      if (tr.life > 0) {
        tr.life -= dt;
        if (tr.life <= 0) tr.line.visible = false;
      }
    }

    // Update Diegetic HUD
    if (playing) {
      hudZone.textContent = world.getZoneName(footPos.x, footPos.z);
      const obj = world.getActiveObjective();
      hudObj.textContent = obj.label;
      hudDist.textContent = `${Math.round(Math.hypot(obj.x - footPos.x, obj.z - footPos.z))}M`;
      hudSquad.textContent = Array.from(net.peers.values())
        .map((p) => `${p.name}:${p.downed ? 'DOWN' : `${Math.round(p.hp)}HP`}`)
        .join(' · ');

      const stealthDim = crouchBlend > 0.5 && !viewmodel.isFlashlightOn();
      hudEye.classList.toggle('hidden', !stealthDim && !anyChase && maxSusp < 0.2);
      hudEye.classList.toggle('caution', !anyChase && maxSusp >= 0.2);
      hudEye.classList.toggle('spotted', anyChase);
      hudEyeState.textContent = anyChase ? 'SPOTTED' : maxSusp >= 0.2 ? 'SEARCHING' : 'HIDDEN';

      hudHpNum.textContent = downed ? `DOWNED ${Math.ceil(bleedTimer)}s` : String(Math.round(playerHp));
      hudHpBar.style.width = `${Math.max(0, playerHp)}%`;
      hudMeds.textContent = `[H] MEDKIT x${arsenal.medkits}`;
      hudBottles.textContent = `[Q] BOTTLE x${arsenal.bottles}`;
      hudLamp.textContent = viewmodel.isFlashlightOn() ? '[F] LAMP ON' : '[F] LAMP OFF';

      const wSpec = WEAPON_SPECS[activeWeapon];
      hudWeapon.textContent = wSpec.name;
      hudAmmoMag.textContent = wSpec.isMelee ? '∞' : String(arsenal.mag[activeWeapon]);
      hudAmmoRes.textContent = wSpec.isMelee ? '' : `/ ${arsenal.reserve[activeWeapon]}`;
      ([0, 1, 2, 3] as WeaponId[]).forEach((k) => {
        const el = document.getElementById(`slot-${k}`)!;
        el.classList.toggle('on', k === activeWeapon);
        el.classList.toggle('locked', !arsenal.unlocked[k]);
      });

      const inter = getNearestInteract();
      hudPrompt.classList.toggle('hidden', !inter || touchMode);
      if (inter) hudPrompt.textContent = inter.prompt;

      if (touchMode) {
        mobileControls.sync({
          weapon: activeWeapon,
          unlocked: arsenal.unlocked,
          medkits: arsenal.medkits,
          bottles: arsenal.bottles,
          interactPrompt: inter?.prompt ?? '',
          crouching: input.isCrouching(),
        });
      }
    }

    if (toastTimer > 0) {
      toastTimer -= dt;
      if (toastTimer <= 0) hudToast.classList.add('hidden');
    }

    damageFlash = Math.max(0, damageFlash - dt * 2.5);
    hudHurt.style.opacity = String(Math.min(0.9, damageFlash * 0.8 + (playerHp < 40 ? 0.35 : 0)));

    const lowHp = Math.max(0, 1 - playerHp / 42);
    const stealthDimPost = crouchBlend > 0.5 && !viewmodel.isFlashlightOn() ? 1.0 : 0.0;
    if (preset === 'High') {
      postFx.render(scene, camera, elapsed, damageFlash, lowHp, stealthDimPost, 0.45);
    } else {
      gfx.render(scene, camera);
    }

    requestAnimationFrame(tick);
  };

  requestAnimationFrame(tick);
}

boot().catch((err) => {
  console.error('DEAD SIGNAL boot error:', err);
  const el = document.getElementById('boot-status');
  if (el) el.textContent = `ERROR: ${err instanceof Error ? err.message : String(err)}`;
});
