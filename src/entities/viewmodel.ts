import * as THREE from 'three';
import type { AssetStore } from '../engine/assets.ts';
import type { SharedFxLight } from '../engine/fxLightPool.ts';
import type { WeaponId } from '../core/weapons.ts';

function normalizeGun(src: THREE.Group, targetLen: number, rx = 0, ry = 0): THREE.Group {
  const clone = src.clone();
  const pivot = new THREE.Group();
  const pre = new THREE.Group();
  pre.add(clone);
  pre.rotation.set(rx, ry, 0);
  pre.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(pre);
  const sz = new THREE.Vector3();
  const ctr = new THREE.Vector3();
  box.getSize(sz);
  box.getCenter(ctr);
  const s = targetLen / Math.max(0.01, sz.z, sz.x, sz.y);
  pre.scale.setScalar(s);
  pre.position.set(-ctr.x * s, -ctr.y * s, -ctr.z * s);
  pivot.add(pre);
  pivot.traverse((o) => {
    if (o instanceof THREE.Mesh) {
      o.castShadow = false;
      o.receiveShadow = true;
    }
  });
  return pivot;
}

/**
 * First-person Viewmodel + Calibrated Zero-Blowout Flashlight.
 * Automatically softens near-field halogen intensity when within 2.5m of surfaces/zombies
 * so close-range horror combat never turns characters into pure white silhouettes.
 */
export class PlayerViewmodel {
  readonly root = new THREE.Group();
  readonly weaponGroup = new THREE.Group();
  readonly flashlight: THREE.SpotLight;
  readonly flashlightTarget = new THREE.Object3D();

  private readonly m4Group: THREE.Group;
  private readonly pmGroup: THREE.Group;
  private readonly shotgunGroup: THREE.Group;
  private readonly crowbarGroup: THREE.Group;
  private readonly muzzleMesh: THREE.Mesh;

  private activeKind: WeaponId = 0;
  private flashlightOn = true;
  private nearFieldScale = 1.0;

  private recZ = 0;
  private recZVel = 0;
  private recPitch = 0;
  private recPitchVel = 0;
  private meleeTimer = 0;
  private muzzleTimer = 0;
  private muzzleWorldPos = new THREE.Vector3();

  private constructor(
    m4: THREE.Group,
    pm: THREE.Group,
    shotgun: THREE.Group
  ) {
    this.root.add(this.weaponGroup);
    this.m4Group = m4;
    this.pmGroup = pm;
    this.shotgunGroup = shotgun;

    // Sleek steel crowbar for silent takedowns / melee
    this.crowbarGroup = new THREE.Group();
    const steelMat = new THREE.MeshStandardMaterial({ color: 0x2c3036, roughness: 0.42, metalness: 0.82 });
    const tipMat = new THREE.MeshStandardMaterial({ color: 0x7e1418, roughness: 0.45, metalness: 0.45 });
    const shaft = new THREE.Mesh(new THREE.CylinderGeometry(0.013, 0.014, 0.58, 10), steelMat);
    shaft.rotation.x = Math.PI * 0.42;
    const hook = new THREE.Mesh(new THREE.BoxGeometry(0.025, 0.08, 0.03), tipMat);
    hook.position.set(0, 0.06, -0.26);
    hook.rotation.x = 0.65;
    this.crowbarGroup.add(shaft, hook);

    this.weaponGroup.add(this.m4Group, this.pmGroup, this.shotgunGroup, this.crowbarGroup);

    // Calibrated horror flashlight (9.5 cd warm tungsten — rich shadow contrast, zero white washout)
    this.flashlight = new THREE.SpotLight(0xffe9c8, 9.5, 34, Math.PI * 0.25, 0.74, 1.85);
    this.flashlight.position.set(0.08, -0.04, -0.32);
    this.flashlight.castShadow = true;
    this.flashlight.shadow.camera.near = 0.25;
    this.flashlight.shadow.camera.far = 32;
    this.flashlight.shadow.bias = -0.0005;
    this.flashlight.shadow.normalBias = 0.03;
    this.flashlightTarget.position.set(0, -0.04, -10);
    this.root.add(this.flashlight, this.flashlightTarget);
    this.flashlight.target = this.flashlightTarget;

    // Subtle Muzzle Flash Mesh
    this.muzzleMesh = new THREE.Mesh(
      new THREE.PlaneGeometry(0.18, 0.18),
      new THREE.MeshBasicMaterial({
        color: 0xffc472,
        transparent: true,
        opacity: 0.85,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        side: THREE.DoubleSide,
      })
    );
    this.muzzleMesh.visible = false;
    this.weaponGroup.add(this.muzzleMesh);

    this.setWeapon(0);
  }

  static async create(assets: AssetStore): Promise<PlayerViewmodel> {
    const [m4Raw, pmRaw, sgRaw] = await Promise.all([
      assets.loadGlb('/assets/weapons/m4_animations.glb'),
      assets.loadGlb('/assets/weapons/makarov_pistol.glb'),
      assets.loadGlb('/assets/weapons/shotgun_model12.glb'),
    ]);

    const m4 = normalizeGun(m4Raw.scene, 0.62, 0, Math.PI);
    const pm = normalizeGun(pmRaw.scene, 0.24, 0, 0);
    const sg = normalizeGun(sgRaw.scene, 0.82, 0, Math.PI);

    return new PlayerViewmodel(m4, pm, sg);
  }

  setFlashlightQuality(castShadow: boolean, shadowMapSize: number): void {
    this.flashlight.castShadow = castShadow;
    if (this.flashlight.shadow.mapSize.x !== shadowMapSize) {
      this.flashlight.shadow.mapSize.set(shadowMapSize, shadowMapSize);
      this.flashlight.shadow.map?.dispose();
      this.flashlight.shadow.map = null;
    }
  }

  toggleFlashlight(force?: boolean): boolean {
    this.flashlightOn = force !== undefined ? force : !this.flashlightOn;
    this.flashlight.visible = this.flashlightOn;
    return this.flashlightOn;
  }

  isFlashlightOn(): boolean {
    return this.flashlightOn;
  }

  setWeapon(kind: WeaponId): void {
    this.activeKind = kind;
    this.pmGroup.visible = kind === 0;
    this.shotgunGroup.visible = kind === 1;
    this.m4Group.visible = kind === 2;
    this.crowbarGroup.visible = kind === 3;
    const mzZ = kind === 0 ? -0.34 : kind === 1 ? -0.68 : -0.58;
    this.muzzleMesh.position.set(0.06, -0.04, mzZ);
  }

  triggerShot(kind: WeaponId): void {
    if (kind === 3) {
      this.meleeTimer = 0.28;
      return;
    }
    this.recZVel += kind === 1 ? 0.55 : 0.26;
    this.recPitchVel += kind === 1 ? 1.85 : 0.95;
    this.muzzleTimer = 0.045;
  }

  getMuzzleWorldPos(): THREE.Vector3 {
    this.muzzleMesh.getWorldPosition(this.muzzleWorldPos);
    return this.muzzleWorldPos;
  }

  update(
    camera: THREE.PerspectiveCamera,
    dt: number,
    elapsed: number,
    speed: number,
    adsBlend: number,
    crouchBlend: number,
    nearWallDist: number,
    fxLight: SharedFxLight
  ): void {
    this.root.position.copy(camera.position);
    this.root.quaternion.copy(camera.quaternion);

    // Near-field flashlight dimmer so close objects never blow out to blinding white!
    const targetLampScale = nearWallDist < 2.6 ? 0.42 + (nearWallDist / 2.6) * 0.58 : 1.0;
    this.nearFieldScale += (targetLampScale - this.nearFieldScale) * Math.min(1, dt * 12);
    this.flashlight.intensity = this.flashlightOn ? 9.5 * this.nearFieldScale : 0;

    // 2nd-order recoil spring
    this.recZVel += (-this.recZ * 260 - this.recZVel * 22) * dt;
    this.recZ += this.recZVel * dt;
    this.recPitchVel += (-this.recPitch * 240 - this.recPitchVel * 20) * dt;
    this.recPitch += this.recPitchVel * dt;

    if (this.meleeTimer > 0) this.meleeTimer = Math.max(0, this.meleeTimer - dt);
    const meleeSwing = this.meleeTimer > 0 ? Math.sin((this.meleeTimer / 0.28) * Math.PI) : 0;

    // Walk bob & crouch cant
    const moveFactor = Math.min(1, speed / 4.2) * (1 - adsBlend * 0.72);
    const bobX = Math.cos(elapsed * 8.4) * 0.01 * moveFactor;
    const bobY = -Math.abs(Math.sin(elapsed * 8.4)) * 0.012 * moveFactor;

    const hipX = this.activeKind === 3 ? 0.2 : 0.16;
    const hipY = -0.17;
    const hipZ = this.activeKind === 0 ? -0.34 : -0.4;

    const px = THREE.MathUtils.lerp(hipX, 0.0, adsBlend) + bobX - meleeSwing * 0.14;
    const py = THREE.MathUtils.lerp(hipY, -0.125, adsBlend) + bobY - crouchBlend * 0.015;
    const pz = THREE.MathUtils.lerp(hipZ, hipZ + 0.04, adsBlend) + this.recZ - meleeSwing * 0.16;

    this.weaponGroup.position.set(px, py, pz);
    this.weaponGroup.rotation.set(
      this.recPitch - meleeSwing * 0.85,
      meleeSwing * 0.35,
      crouchBlend * 0.06 * (1 - adsBlend)
    );

    if (this.muzzleTimer > 0) {
      this.muzzleTimer = Math.max(0, this.muzzleTimer - dt);
      this.muzzleMesh.visible = true;
      this.muzzleMesh.rotation.z += 1.7;
      const wp = this.getMuzzleWorldPos();
      fxLight.submit(25, wp.x, wp.y, wp.z, 0xffbe66, 12.0, 12.0, 1.8);
    } else {
      this.muzzleMesh.visible = false;
    }
  }
}
