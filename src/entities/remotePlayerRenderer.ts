import * as THREE from 'three';
import * as SkeletonUtils from 'three/examples/jsm/utils/SkeletonUtils.js';
import type { AssetStore } from '../engine/assets.ts';
import type { RemotePeerState } from '../net/coopNet.ts';

interface RemoteRig {
  peerId: string;
  root: THREE.Group;
  model: THREE.Object3D;
  mixer: THREE.AnimationMixer;
  idleAct: THREE.AnimationAction | null;
  walkAct: THREE.AnimationAction | null;
  runAct: THREE.AnimationAction | null;
  currentClip: 'Idle' | 'Walk' | 'Run';
  lamp: THREE.SpotLight;
  lampTarget: THREE.Object3D;
  labelCanvas: HTMLCanvasElement;
  labelCtx: CanvasRenderingContext2D;
  labelTex: THREE.CanvasTexture;
  lastLabelStr: string;
}

interface PingMarker {
  mesh: THREE.Group;
  life: number;
}

export class RemotePlayerRenderer {
  private readonly rigs = new Map<string, RemoteRig>();
  private readonly pings: PingMarker[] = [];
  private srcScene: THREE.Group | null = null;
  private srcClips: THREE.AnimationClip[] = [];

  private constructor(
    private readonly scene: THREE.Scene,
    srcScene: THREE.Group,
    srcClips: THREE.AnimationClip[]
  ) {
    this.srcScene = srcScene;
    this.srcClips = srcClips;
  }

  static async create(scene: THREE.Scene, assets: AssetStore): Promise<RemotePlayerRenderer> {
    const glb = await assets.loadGlb('/assets/characters/soldier.glb');
    return new RemotePlayerRenderer(scene, glb.scene, glb.animations);
  }

  private getOrCreateRig(peerId: string): RemoteRig | null {
    const existing = this.rigs.get(peerId);
    if (existing) return existing;
    if (!this.srcScene) return null;

    const root = new THREE.Group();
    const model = SkeletonUtils.clone(this.srcScene);
    model.traverse((o) => {
      if (o instanceof THREE.Mesh) {
        o.castShadow = true;
        o.receiveShadow = true;
      }
    });
    // Soldier.glb faces +Z; rotate model PI so root yaw aligns with (-sin yaw, -cos yaw) forward
    model.rotation.y = Math.PI;
    root.add(model);

    const mixer = new THREE.AnimationMixer(model);
    const findClip = (name: string) =>
      this.srcClips.find((c) => c.name.toLowerCase() === name.toLowerCase()) ?? null;
    const idleC = findClip('Idle');
    const walkC = findClip('Walk');
    const runC = findClip('Run');

    const idleAct = idleC ? mixer.clipAction(idleC) : null;
    const walkAct = walkC ? mixer.clipAction(walkC) : null;
    const runAct = runC ? mixer.clipAction(runC) : null;
    idleAct?.play();

    // Teammate flashlight cone (no shadow casting to preserve mobile/desktop FPS!)
    const lamp = new THREE.SpotLight(0xffe9c8, 5.5, 24, Math.PI * 0.24, 0.75, 1.8);
    lamp.castShadow = false;
    lamp.position.set(0.18, 1.38, -0.2);
    const lampTarget = new THREE.Object3D();
    lampTarget.position.set(0.18, 1.32, -8);
    root.add(lamp, lampTarget);
    lamp.target = lampTarget;

    const labelCanvas = document.createElement('canvas');
    labelCanvas.width = 256;
    labelCanvas.height = 64;
    const labelCtx = labelCanvas.getContext('2d')!;
    const labelTex = new THREE.CanvasTexture(labelCanvas);
    labelTex.colorSpace = THREE.SRGBColorSpace;
    const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: labelTex, transparent: true, depthTest: false }));
    sprite.position.set(0, 2.08, 0);
    sprite.scale.set(1.3, 0.34, 1);
    root.add(sprite);

    this.scene.add(root);
    const rig: RemoteRig = {
      peerId,
      root,
      model,
      mixer,
      idleAct,
      walkAct,
      runAct,
      currentClip: 'Idle',
      lamp,
      lampTarget,
      labelCanvas,
      labelCtx,
      labelTex,
      lastLabelStr: '',
    };
    this.rigs.set(peerId, rig);
    return rig;
  }

  spawnPing(x: number, y: number, z: number): void {
    const g = new THREE.Group();
    const ring = new THREE.Mesh(
      new THREE.RingGeometry(0.16, 0.28, 20),
      new THREE.MeshBasicMaterial({ color: 0xc98a3b, side: THREE.DoubleSide, transparent: true, opacity: 0.9 })
    );
    ring.rotation.x = -Math.PI / 2;
    const beam = new THREE.Mesh(
      new THREE.CylinderGeometry(0.025, 0.025, 2.2, 8),
      new THREE.MeshBasicMaterial({ color: 0xc98a3b, transparent: true, opacity: 0.72 })
    );
    beam.position.y = 1.1;
    g.add(ring, beam);
    g.position.set(x, Math.max(0.06, y), z);
    this.scene.add(g);
    this.pings.push({ mesh: g, life: 6.0 });
  }

  update(peers: Map<string, RemotePeerState>, dt: number): void {
    // Prune disconnected peers
    for (const [id, rig] of this.rigs.entries()) {
      if (!peers.has(id)) {
        this.scene.remove(rig.root);
        rig.labelTex.dispose();
        this.rigs.delete(id);
      }
    }

    for (const [peerId, p] of peers.entries()) {
      const rig = this.getOrCreateRig(peerId);
      if (!rig) continue;

      rig.root.position.lerp(new THREE.Vector3(p.x, p.y, p.z), Math.min(1, dt * 16));
      rig.root.rotation.y = p.yaw;

      // Downed pose or crouch compression
      rig.model.rotation.x = p.downed ? -0.95 : 0;
      rig.model.position.y = p.downed ? 0.38 : -p.crouch * 0.35;
      rig.lamp.visible = p.lamp && !p.downed;
      rig.lampTarget.position.set(0.18, 1.32 + Math.sin(p.pitch) * 6, -8);

      const wantClip: 'Idle' | 'Walk' | 'Run' =
        p.speed > 4.2 ? 'Run' : p.speed > 0.35 ? 'Walk' : 'Idle';
      if (wantClip !== rig.currentClip) {
        const next = wantClip === 'Run' ? rig.runAct : wantClip === 'Walk' ? rig.walkAct : rig.idleAct;
        const prev = rig.currentClip === 'Run' ? rig.runAct : rig.currentClip === 'Walk' ? rig.walkAct : rig.idleAct;
        if (next && prev && next !== prev) {
          next.reset().play();
          prev.crossFadeTo(next, 0.2, false);
        } else {
          next?.play();
        }
        rig.currentClip = wantClip;
      }
      rig.mixer.update(dt);

      const labelKey = `${p.name}|${Math.round(p.hp)}|${p.downed ? 1 : 0}`;
      if (labelKey !== rig.lastLabelStr) {
        rig.lastLabelStr = labelKey;
        const ctx = rig.labelCtx;
        ctx.clearRect(0, 0, 256, 64);
        ctx.fillStyle = 'rgba(7,8,9,0.72)';
        ctx.fillRect(16, 10, 224, 44);
        ctx.strokeStyle = p.downed ? '#b82424' : 'rgba(207,200,186,0.35)';
        ctx.lineWidth = 2;
        ctx.strokeRect(16, 10, 224, 44);
        ctx.fillStyle = p.downed ? '#ff6a6a' : '#cfc8ba';
        ctx.font = 'bold 20px monospace';
        ctx.textAlign = 'center';
        ctx.fillText(p.downed ? `${p.name} [DOWNED - REVIVE E]` : `${p.name} · ${Math.round(p.hp)} HP`, 128, 39);
        rig.labelTex.needsUpdate = true;
      }
    }

    for (let i = this.pings.length - 1; i >= 0; i--) {
      this.pings[i].life -= dt;
      if (this.pings[i].life <= 0) {
        this.scene.remove(this.pings[i].mesh);
        this.pings.splice(i, 1);
      } else {
        this.pings[i].mesh.rotation.y += dt * 1.8;
      }
    }
  }
}
