import RAPIER from '@dimforge/rapier3d-compat';

export interface StaticColliderHandle {
  id: number;
  minX: number;
  minY: number;
  minZ: number;
  maxX: number;
  maxY: number;
  maxZ: number;
  enabled: boolean;
  collider: RAPIER.Collider;
}

export interface BottleBody {
  id: number;
  body: RAPIER.RigidBody;
  collider: RAPIER.Collider;
  active: boolean;
  age: number;
  x: number;
  y: number;
  z: number;
  prevSpeed: number;
}

export interface WorldHit {
  distance: number;
  x: number;
  y: number;
  z: number;
  nx: number;
  ny: number;
  nz: number;
  colliderId: number;
}

export interface PlayerMoveOut {
  x: number;
  y: number;
  z: number;
  grounded: boolean;
  speed: number;
  crouchBlend: number;
}

const STAND_HALF_H = 0.54; // Total height = 2*0.32 + 2*0.54 = 1.72m, eye at y + 1.54
const CROUCH_HALF_H = 0.24; // Total height = 2*0.32 + 2*0.24 = 1.12m, eye at y + 0.96
const PLAYER_RADIUS = 0.32;
const GRAVITY = -22.0;

/**
 * Wraps @dimforge/rapier3d-compat for deterministic FPS capsule collision,
 * wall sliding, step-up climbing, world raycasts (bullets & AI LOS), and
 * thrown distraction bottle rigid-body physics.
 */
export class RapierPhysicsWorld {
  readonly world: RAPIER.World;
  private readonly controller: RAPIER.KinematicCharacterController;
  private readonly playerBody: RAPIER.RigidBody;
  private playerCollider: RAPIER.Collider;
  private readonly staticColliders: StaticColliderHandle[] = [];
  private readonly colliderToId = new Map<number, number>();
  private readonly bottles: BottleBody[] = [];
  private bottleCursor = 0;

  private vy = 0;
  private vx = 0;
  private vz = 0;
  private grounded = true;
  private crouchBlend = 0;
  private isCrouched = false;

  private constructor(world: RAPIER.World) {
    this.world = world;
    this.controller = world.createCharacterController(0.02);
    this.controller.enableAutostep(0.36, 0.28, true);
    this.controller.enableSnapToGround(0.28);
    this.controller.setMaxSlopeClimbAngle((48 * Math.PI) / 180);
    this.controller.setMinSlopeSlideAngle((30 * Math.PI) / 180);
    this.controller.setApplyImpulsesToDynamicBodies(true);

    // Ground plane slab (y <= 0)
    const floorBody = world.createRigidBody(RAPIER.RigidBodyDesc.fixed().setTranslation(0, -0.5, 0));
    world.createCollider(RAPIER.ColliderDesc.cuboid(110, 0.5, 110), floorBody);

    // Kinematic player capsule
    const pDesc = RAPIER.RigidBodyDesc.kinematicPositionBased().setTranslation(0, STAND_HALF_H + PLAYER_RADIUS, 62);
    this.playerBody = world.createRigidBody(pDesc);
    this.playerCollider = world.createCollider(
      RAPIER.ColliderDesc.capsule(STAND_HALF_H, PLAYER_RADIUS),
      this.playerBody
    );

    // Pool of 6 dynamic rigid-body glass bottles (zero runtime allocation)
    for (let i = 0; i < 6; i++) {
      const bBody = world.createRigidBody(
        RAPIER.RigidBodyDesc.dynamic()
          .setTranslation(0, -40, 0)
          .setLinearDamping(0.25)
          .setAngularDamping(0.35)
      );
      bBody.setEnabled(false);
      const col = world.createCollider(
        RAPIER.ColliderDesc.ball(0.09).setRestitution(0.32).setFriction(0.6),
        bBody
      );
      this.bottles.push({
        id: i,
        body: bBody,
        collider: col,
        active: false,
        age: 0,
        x: 0,
        y: -40,
        z: 0,
        prevSpeed: 0,
      });
    }
  }

  static async create(): Promise<RapierPhysicsWorld> {
    await RAPIER.init();
    const world = new RAPIER.World(new RAPIER.Vector3(0, -18.5, 0));
    return new RapierPhysicsWorld(world);
  }

  addBoxCollider(
    minX: number,
    minY: number,
    minZ: number,
    maxX: number,
    maxY: number,
    maxZ: number
  ): number {
    const cx = (minX + maxX) * 0.5;
    const cy = (minY + maxY) * 0.5;
    const cz = (minZ + maxZ) * 0.5;
    const hx = Math.max(0.02, (maxX - minX) * 0.5);
    const hy = Math.max(0.02, (maxY - minY) * 0.5);
    const hz = Math.max(0.02, (maxZ - minZ) * 0.5);
    const rb = this.world.createRigidBody(RAPIER.RigidBodyDesc.fixed().setTranslation(cx, cy, cz));
    const col = this.world.createCollider(RAPIER.ColliderDesc.cuboid(hx, hy, hz), rb);
    const id = this.staticColliders.length;
    this.staticColliders.push({
      id,
      minX,
      minY,
      minZ,
      maxX,
      maxY,
      maxZ,
      enabled: true,
      collider: col,
    });
    this.colliderToId.set(col.handle, id);
    return id;
  }

  setColliderEnabled(id: number, enabled: boolean): void {
    const rec = this.staticColliders[id];
    if (!rec || rec.enabled === enabled) return;
    rec.enabled = enabled;
    rec.collider.setEnabled(enabled);
  }

  setPlayerPose(x: number, y: number, z: number): void {
    const half = this.isCrouched ? CROUCH_HALF_H : STAND_HALF_H;
    this.playerBody.setTranslation({ x, y: y + half + PLAYER_RADIUS, z }, true);
    this.vx = 0;
    this.vy = 0;
    this.vz = 0;
    this.grounded = true;
  }

  getPlayerFootPosition(): { x: number; y: number; z: number } {
    const t = this.playerBody.translation();
    const curHalf = STAND_HALF_H + (CROUCH_HALF_H - STAND_HALF_H) * this.crouchBlend;
    return {
      x: t.x,
      y: Math.max(0, t.y - curHalf - PLAYER_RADIUS),
      z: t.z,
    };
  }

  getEyeHeight(): number {
    return 1.54 - this.crouchBlend * 0.56;
  }

  stepPlayer(
    inputForward: number,
    inputStrafe: number,
    yaw: number,
    sprint: boolean,
    crouch: boolean,
    jump: boolean,
    dt: number
  ): PlayerMoveOut {
    const clampedDt = Math.min(0.05, Math.max(0.001, dt));

    // Smooth crouch collider transition when ceiling allows
    const wantCrouch = crouch;
    if (wantCrouch !== this.isCrouched) {
      this.isCrouched = wantCrouch;
    }
    const targetCrouch = this.isCrouched ? 1 : 0;
    this.crouchBlend += (targetCrouch - this.crouchBlend) * Math.min(1, clampedDt * 12);

    const maxSpeed = this.isCrouched ? 2.15 : sprint && inputForward > 0.2 ? 5.65 : 3.75;
    const fwdX = -Math.sin(yaw);
    const fwdZ = -Math.cos(yaw);
    const rightX = Math.cos(yaw);
    const rightZ = -Math.sin(yaw);

    let wishX = fwdX * inputForward + rightX * inputStrafe;
    let wishZ = fwdZ * inputForward + rightZ * inputStrafe;
    const len = Math.hypot(wishX, wishZ);
    if (len > 1) {
      wishX /= len;
      wishZ /= len;
    }

    const targetVx = wishX * maxSpeed;
    const targetVz = wishZ * maxSpeed;
    const accel = len > 0.05 ? (this.grounded ? 14.0 : 4.5) : this.grounded ? 16.0 : 2.0;
    const alpha = Math.min(1, accel * clampedDt);
    this.vx += (targetVx - this.vx) * alpha;
    this.vz += (targetVz - this.vz) * alpha;

    if (this.grounded) {
      if (jump && !this.isCrouched) {
        this.vy = 6.2;
        this.grounded = false;
      } else {
        this.vy = -0.35;
      }
    } else {
      this.vy = Math.max(-24, this.vy + GRAVITY * clampedDt);
    }

    const desired = {
      x: this.vx * clampedDt,
      y: this.vy * clampedDt,
      z: this.vz * clampedDt,
    };
    this.controller.computeColliderMovement(this.playerCollider, desired);
    const corrected = this.controller.computedMovement();
    const cur = this.playerBody.translation();
    this.playerBody.setNextKinematicTranslation({
      x: cur.x + corrected.x,
      y: cur.y + corrected.y,
      z: cur.z + corrected.z,
    });
    this.world.step();

    this.grounded = this.controller.computedGrounded();
    if (this.grounded && this.vy < 0) this.vy = 0;

    const after = this.playerBody.translation();
    const curHalf = STAND_HALF_H + (CROUCH_HALF_H - STAND_HALF_H) * this.crouchBlend;
    const footY = Math.max(0, after.y - curHalf - PLAYER_RADIUS);
    return {
      x: after.x,
      y: footY,
      z: after.z,
      grounded: this.grounded,
      speed: Math.hypot(this.vx, this.vz),
      crouchBlend: this.crouchBlend,
    };
  }

  throwBottle(
    ox: number,
    oy: number,
    oz: number,
    dx: number,
    dy: number,
    dz: number
  ): void {
    const slot = this.bottles[this.bottleCursor];
    this.bottleCursor = (this.bottleCursor + 1) % this.bottles.length;
    slot.active = true;
    slot.age = 0;
    slot.prevSpeed = 14;
    slot.x = ox + dx * 0.55;
    slot.y = oy + dy * 0.55;
    slot.z = oz + dz * 0.55;
    slot.body.setEnabled(true);
    slot.body.setTranslation({ x: slot.x, y: slot.y, z: slot.z }, true);
    slot.body.setLinvel({ x: dx * 13.5, y: dy * 11.0 + 3.4, z: dz * 13.5 }, true);
    slot.body.setAngvel({ x: 8, y: 5, z: -6 }, true);
  }

  stepBottles(dt: number): { shattered: Array<{ x: number; y: number; z: number }>; activePos: Array<{ id: number; x: number; y: number; z: number }> } {
    const shattered: Array<{ x: number; y: number; z: number }> = [];
    const activePos: Array<{ id: number; x: number; y: number; z: number }> = [];
    for (const b of this.bottles) {
      if (!b.active) continue;
      b.age += dt;
      const p = b.body.translation();
      const v = b.body.linvel();
      const speed = Math.hypot(v.x, v.y, v.z);
      b.x = p.x;
      b.y = p.y;
      b.z = p.z;

      // Glass bottle shatters on first crisp impact after leaving the hand (or ground touch)
      const hitSurface = b.age > 0.12 && (p.y <= 0.14 || b.prevSpeed - speed > 4.2 || b.age > 3.2);
      b.prevSpeed = speed;
      if (hitSurface) {
        b.active = false;
        b.body.setEnabled(false);
        shattered.push({ x: p.x, y: Math.max(0.12, p.y), z: p.z });
      } else {
        activePos.push({ id: b.id, x: p.x, y: p.y, z: p.z });
      }
    }
    return { shattered, activePos };
  }

  raycastWorld(
    ox: number,
    oy: number,
    oz: number,
    dx: number,
    dy: number,
    dz: number,
    maxDist: number
  ): WorldHit | null {
    const ray = new RAPIER.Ray({ x: ox, y: oy, z: oz }, { x: dx, y: dy, z: dz });
    const hit = this.world.castRayAndGetNormal(
      ray,
      maxDist,
      true,
      undefined,
      undefined,
      this.playerCollider
    );
    if (!hit) return null;
    const toi = hit.timeOfImpact;
    return {
      distance: toi,
      x: ox + dx * toi,
      y: oy + dy * toi,
      z: oz + dz * toi,
      nx: hit.normal.x,
      ny: hit.normal.y,
      nz: hit.normal.z,
      colliderId: this.colliderToId.get(hit.collider.handle) ?? -1,
    };
  }

  /** Fast wall-occlusion check for Hide-and-Seek AI (ignores player capsule). */
  hasLineOfSight(ax: number, ay: number, az: number, bx: number, by: number, bz: number): boolean {
    const vx = bx - ax;
    const vy = by - ay;
    const vz = bz - az;
    const dist = Math.hypot(vx, vy, vz);
    if (dist < 0.15) return true;
    const ray = new RAPIER.Ray(
      { x: ax, y: ay, z: az },
      { x: vx / dist, y: vy / dist, z: vz / dist }
    );
    const hit = this.world.castRay(
      ray,
      dist - 0.18,
      true,
      undefined,
      undefined,
      this.playerCollider
    );
    return hit === null;
  }

  /** Simple circle-vs-enabled-AABB resolution for NPC zombies & AI separation. */
  resolveNpcCollision(x: number, z: number, radius: number, height = 1.75): { x: number; z: number } {
    let rx = x;
    let rz = z;
    for (let i = 0; i < this.staticColliders.length; i++) {
      const c = this.staticColliders[i];
      if (!c.enabled || c.minY >= height || c.maxY <= 0.05) continue;
      const cx = Math.max(c.minX, Math.min(c.maxX, rx));
      const cz = Math.max(c.minZ, Math.min(c.maxZ, rz));
      const dx = rx - cx;
      const dz = rz - cz;
      const d2 = dx * dx + dz * dz;
      if (d2 >= radius * radius) continue;
      if (d2 > 1e-6) {
        const d = Math.sqrt(d2);
        const push = radius - d;
        rx += (dx / d) * push;
        rz += (dz / d) * push;
      } else {
        const left = Math.abs(rx - c.minX);
        const right = Math.abs(c.maxX - rx);
        const top = Math.abs(rz - c.minZ);
        const bot = Math.abs(c.maxZ - rz);
        const m = Math.min(left, right, top, bot);
        if (m === left) rx = c.minX - radius;
        else if (m === right) rx = c.maxX + radius;
        else if (m === top) rz = c.minZ - radius;
        else rz = c.maxZ + radius;
      }
    }
    return { x: rx, z: rz };
  }
}
