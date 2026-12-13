import * as THREE from 'three';
import * as SkeletonUtils from 'three/examples/jsm/utils/SkeletonUtils.js';
import type { AssetStore } from '../engine/assets.ts';
import {
  AiState,
  ZOMBIE_SPECS,
  ZombieKind,
  type ZombieActor,
} from '../ai/zombieStealthAi.ts';

interface ZombieSlot {
  id: number;
  root: THREE.Group;
  model: THREE.Object3D;
  mixer: THREE.AnimationMixer;
  action: THREE.AnimationAction | null;
  spineBone: THREE.Object3D | null;
  headBone: THREE.Object3D | null;
  mats: THREE.MeshStandardMaterial[];
  statusSprite: THREE.Sprite;
  statusMat: THREE.SpriteMaterial;
  lastState: AiState;
  lastHp: number;
  hitFlash: number;
}

function makeAlertIconTexture(char: string, color: string): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 64;
  c.height = 64;
  const ctx = c.getContext('2d')!;
  ctx.fillStyle = 'rgba(7,8,9,0.75)';
  ctx.beginPath();
  ctx.arc(32, 32, 26, 0, Math.PI * 2);
  ctx.fill();
  ctx.strokeStyle = color;
  ctx.lineWidth = 3;
  ctx.stroke();
  ctx.fillStyle = color;
  ctx.font = 'bold 34px sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(char, 32, 34);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

function makeBloodTex(): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 128;
  c.height = 128;
  const ctx = c.getContext('2d')!;
  const g = ctx.createRadialGradient(64, 64, 4, 64, 64, 58);
  g.addColorStop(0, 'rgba(90, 8, 10, 0.92)');
  g.addColorStop(0.55, 'rgba(65, 6, 8, 0.72)');
  g.addColorStop(1, 'rgba(40, 2, 4, 0.0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 128, 128);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.needsUpdate = true;
  return t;
}

export class ZombieRenderer {
  private readonly slots: ZombieSlot[] = [];
  private readonly qTex: THREE.CanvasTexture;
  private readonly alertTex: THREE.CanvasTexture;
  private readonly poolMesh: THREE.InstancedMesh;
  private poolCursor = 0;
  private readonly dummy = new THREE.Object3D();

  private constructor(
    scene: THREE.Scene,
    srcScene: THREE.Group,
    srcClips: THREE.AnimationClip[],
    initialActors: readonly ZombieActor[]
  ) {
    this.qTex = makeAlertIconTexture('?', '#c98a3b');
    this.alertTex = makeAlertIconTexture('!', '#b82424');

    const poolGeo = new THREE.PlaneGeometry(1.7, 1.7);
    poolGeo.rotateX(-Math.PI / 2);
    this.poolMesh = new THREE.InstancedMesh(
      poolGeo,
      new THREE.MeshBasicMaterial({ map: makeBloodTex(), transparent: true, depthWrite: false }),
      48
    );
    this.poolMesh.frustumCulled = false;
    this.dummy.scale.set(0, 0, 0);
    this.dummy.updateMatrix();
    for (let i = 0; i < 48; i++) this.poolMesh.setMatrixAt(i, this.dummy.matrix);
    this.poolMesh.instanceMatrix.needsUpdate = true;
    scene.add(this.poolMesh);

    const armorMat = new THREE.MeshStandardMaterial({ color: 0x26292d, roughness: 0.6, metalness: 0.78 });

    for (const actor of initialActors) {
      const spec = ZOMBIE_SPECS[actor.kind];
      const root = new THREE.Group();
      const model = SkeletonUtils.clone(srcScene);
      model.scale.setScalar(spec.scale);
      root.add(model);

      const mats: THREE.MeshStandardMaterial[] = [];
      let spineBone: THREE.Object3D | null = null;
      let headBone: THREE.Object3D | null = null;

      model.traverse((o) => {
        if (o instanceof THREE.Bone) {
          const n = o.name.toLowerCase();
          if (!spineBone && n.includes('spine')) spineBone = o;
          if (!headBone && n.includes('head')) headBone = o;
        }
        if (o instanceof THREE.Mesh) {
          o.castShadow = true;
          o.receiveShadow = true;
          const m =
            o.material instanceof THREE.MeshStandardMaterial
              ? o.material.clone()
              : new THREE.MeshStandardMaterial({ color: 0x4b423a, roughness: 0.86 });
          // Gritty necrotic tint per zombie kind (darkened so flashlight never washes out)
          if (actor.kind === ZombieKind.WardenBoss) m.color.setHex(0x643030);
          else if (actor.kind === ZombieKind.Brute) m.color.setHex(0x524844);
          else if (actor.kind === ZombieKind.Stalker) m.color.setHex(0x4c4c56);
          else m.color.setHex(0x635b52);
          m.roughness = Math.max(0.75, m.roughness ?? 0.85);
          o.material = m;
          mats.push(m);
        }
      });

      // Heavy iron pauldrons on Brute & Warden Boss
      if (actor.kind === ZombieKind.Brute || actor.kind === ZombieKind.WardenBoss) {
        for (const side of [-1, 1]) {
          const plate = new THREE.Mesh(new THREE.BoxGeometry(0.32, 0.24, 0.26), armorMat);
          plate.position.set(side * 0.3, 1.48 * spec.scale, 0);
          root.add(plate);
        }
      }

      const mixer = new THREE.AnimationMixer(model);
      let action: THREE.AnimationAction | null = null;
      if (srcClips.length > 0) {
        action = mixer.clipAction(srcClips[0]);
        action.play();
      }

      const statusMat = new THREE.SpriteMaterial({ map: this.qTex, transparent: true, opacity: 0, depthTest: false });
      const statusSprite = new THREE.Sprite(statusMat);
      statusSprite.position.set(0, 2.05 * spec.scale, 0);
      statusSprite.scale.set(0.42, 0.42, 1);
      statusSprite.visible = false;
      root.add(statusSprite);

      root.position.set(actor.x, 0, actor.z);
      root.rotation.y = actor.yaw;
      scene.add(root);

      this.slots.push({
        id: actor.id,
        root,
        model,
        mixer,
        action,
        spineBone,
        headBone,
        mats,
        statusSprite,
        statusMat,
        lastState: actor.state,
        lastHp: actor.hp,
        hitFlash: 0,
      });
    }
  }

  static async create(
    scene: THREE.Scene,
    assets: AssetStore,
    initialActors: readonly ZombieActor[]
  ): Promise<ZombieRenderer> {
    const glb = await assets.loadGlb('/assets/characters/zombie.glb');
    return new ZombieRenderer(scene, glb.scene, glb.animations, initialActors);
  }

  spawnBloodPool(x: number, z: number, scale = 1.0): void {
    const idx = this.poolCursor;
    this.poolCursor = (this.poolCursor + 1) % 48;
    this.dummy.position.set(x, 0.032, z);
    this.dummy.rotation.set(0, Math.random() * Math.PI * 2, 0);
    this.dummy.scale.setScalar(scale);
    this.dummy.updateMatrix();
    this.poolMesh.setMatrixAt(idx, this.dummy.matrix);
    this.poolMesh.instanceMatrix.needsUpdate = true;
  }

  update(
    actors: readonly ZombieActor[],
    camPos: THREE.Vector3,
    dt: number,
    elapsed: number,
    mobileFast: boolean
  ): void {
    const maxVisSq = mobileFast ? 36 * 36 : 62 * 62;
    for (let i = 0; i < actors.length && i < this.slots.length; i++) {
      const a = actors[i];
      const s = this.slots[i];

      if (a.hp < s.lastHp) s.hitFlash = 1.0;
      s.lastHp = a.hp;

      if (s.lastState !== AiState.Dead && a.state === AiState.Dead) {
        this.spawnBloodPool(a.x, a.z, a.kind === ZombieKind.WardenBoss ? 1.5 : 1.0);
      }
      s.lastState = a.state;

      const distSq = (a.x - camPos.x) ** 2 + (a.z - camPos.z) ** 2;
      if (distSq > maxVisSq) {
        s.root.visible = false;
        continue;
      }
      s.root.visible = true;
      s.root.position.set(a.x, a.y, a.z);
      s.root.rotation.y = a.yaw;

      if (s.hitFlash > 0) {
        s.hitFlash = Math.max(0, s.hitFlash - dt * 8);
        for (const m of s.mats) {
          m.emissive.setHex(s.hitFlash > 0.02 ? 0x620c0f : 0x000000);
          m.emissiveIntensity = s.hitFlash * 0.55;
        }
      }

      if (a.state === AiState.Dead) {
        const dp = Math.min(1, a.deathProg);
        const ease = dp * (2 - dp);
        s.model.rotation.x = -ease * Math.PI * 0.47;
        s.model.position.y = ease * 0.14;
        s.statusSprite.visible = false;
        continue;
      }

      // Locomotion animation speed sync & procedural crouch/windup layering
      const crippleDip = a.crippled ? -0.35 : 0;
      s.model.position.y = crippleDip;
      s.model.rotation.x = a.flinchTimer > 0 ? -0.22 : a.attackWindup > 0 ? 0.25 : 0;

      if (s.action) {
        s.action.timeScale = Math.max(0.25, a.speed * 0.65);
      }
      s.mixer.update(dt);

      if (s.headBone && (a.state === AiState.Suspicious || a.state === AiState.Search)) {
        s.headBone.rotation.y += Math.sin(elapsed * 2.8 + i) * 0.28;
      }

      // Stealth state icon only for nearby living infected
      const showStatus =
        distSq < 20 * 20 &&
        (a.state === AiState.Suspicious || a.state === AiState.Search || (a.state === AiState.Chase && a.suspicion > 0.8));
      if (showStatus) {
        s.statusSprite.visible = true;
        s.statusMat.map = a.state === AiState.Chase ? this.alertTex : this.qTex;
        s.statusMat.opacity = 0.88;
      } else {
        s.statusSprite.visible = false;
      }
    }
  }
}
