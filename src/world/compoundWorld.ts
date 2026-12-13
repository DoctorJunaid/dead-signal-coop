import * as THREE from 'three';
import type { AssetStore } from '../engine/assets.ts';
import type { SharedFxLight } from '../engine/fxLightPool.ts';
import type { RapierPhysicsWorld } from '../physics/rapierWorld.ts';
import { createZombie, ZombieKind, type ZombieActor } from '../ai/zombieStealthAi.ts';

export interface LootNode {
  id: string;
  label: string;
  kind: 'shotgun' | 'm4' | 'medkit' | 'bottle' | 'ammo';
  x: number;
  y: number;
  z: number;
  collected: boolean;
  mesh: THREE.Object3D;
}

export interface BarrelNode {
  id: number;
  x: number;
  y: number;
  z: number;
  exploded: boolean;
  mesh: THREE.Group;
}

export interface BreakerNode {
  id: string;
  key: 'A' | 'B' | 'C';
  label: string;
  x: number;
  z: number;
  activated: boolean;
  ledMat: THREE.MeshBasicMaterial;
}

export interface ObjectiveWaypoint {
  label: string;
  x: number;
  z: number;
}

export interface BottleVisual {
  mesh: THREE.Mesh;
}

function fitProp(
  src: THREE.Group,
  targetH: number,
  x: number,
  z: number,
  rotY: number,
  baseY = 0,
  castShadow = true
): THREE.Group {
  const c = src.clone();
  const box = new THREE.Box3().setFromObject(c);
  const sz = new THREE.Vector3();
  box.getSize(sz);
  const s = targetH / Math.max(0.01, sz.y);
  c.scale.multiplyScalar(s);
  c.rotation.y = rotY;
  c.position.set(x, baseY - box.min.y * s, z);
  c.traverse((o) => {
    if (o instanceof THREE.Mesh) {
      o.castShadow = castShadow;
      o.receiveShadow = true;
    }
  });
  return c;
}

function addInstancedProp(
  group: THREE.Group,
  src: THREE.Group,
  placements: Array<{ x: number; z: number; h: number; rotY: number; baseY?: number }>,
  castShadow = true
): void {
  if (placements.length === 0) return;
  src.updateMatrixWorld(true);
  const invRoot = src.matrixWorld.clone().invert();
  const box = new THREE.Box3().setFromObject(src);
  const sz = new THREE.Vector3();
  box.getSize(sz);
  const srcH = Math.max(0.01, sz.y);
  const minY = box.min.y;
  const dummy = new THREE.Matrix4();
  const pMat = new THREE.Matrix4();
  const pos = new THREE.Vector3();
  const quat = new THREE.Quaternion();
  const scl = new THREE.Vector3();
  const yAxis = new THREE.Vector3(0, 1, 0);

  src.traverse((o) => {
    if (!(o instanceof THREE.Mesh)) return;
    const localMat = invRoot.clone().multiply(o.matrixWorld);
    const inst = new THREE.InstancedMesh(o.geometry, o.material, placements.length);
    inst.castShadow = castShadow;
    inst.receiveShadow = true;
    for (let i = 0; i < placements.length; i++) {
      const p = placements[i];
      const s = p.h / srcH;
      pos.set(p.x, (p.baseY ?? 0) - minY * s, p.z);
      quat.setFromAxisAngle(yAxis, p.rotY);
      scl.set(s, s, s);
      pMat.compose(pos, quat, scl);
      dummy.multiplyMatrices(pMat, localMat);
      inst.setMatrixAt(i, dummy);
    }
    inst.instanceMatrix.needsUpdate = true;
    inst.computeBoundingSphere();
    inst.matrixAutoUpdate = false;
    group.add(inst);
  });
}

export class CompoundWorld {
  readonly zones: THREE.Group[] = [];
  readonly lootNodes: LootNode[] = [];
  readonly barrels: BarrelNode[] = [];
  readonly breakers: BreakerNode[] = [];
  readonly bottleVisuals: BottleVisual[] = [];

  private readonly moonLight: THREE.DirectionalLight;
  private readonly poolLights: THREE.PointLight[] = [];
  private readonly lightAnchors: Array<{ x: number; y: number; z: number; color: number; intensity: number; dist: number }> = [];
  private readonly nightFog: THREE.FogExp2;
  private readonly morgueDoorGroup = new THREE.Group();
  private readonly intakeGateGroup = new THREE.Group();
  private readonly gateColliderId: number;
  private readonly morgueColliderId: number;

  gateOpen = false;
  morgueOpen = false;
  extracted = false;

  private blastLightTimer = 0;
  private blastLightX = 0;
  private blastLightZ = 0;
  private shadowTick = 0;

  private constructor(
    private readonly physics: RapierPhysicsWorld,
    moonLight: THREE.DirectionalLight,
    nightFog: THREE.FogExp2,
    gateColliderId: number,
    morgueColliderId: number
  ) {
    this.moonLight = moonLight;
    this.nightFog = nightFog;
    this.gateColliderId = gateColliderId;
    this.morgueColliderId = morgueColliderId;
  }

  static async build(
    scene: THREE.Scene,
    assets: AssetStore,
    physics: RapierPhysicsWorld,
    isMobileGpu: boolean
  ): Promise<CompoundWorld> {
    const hdr = await assets.loadHdri('/assets/hdri/courtyard_night_1k.hdr');
    scene.environment = hdr;
    scene.environmentIntensity = 0.14;
    scene.background = new THREE.Color(0x040608);
    const nightFog = new THREE.FogExp2(0x05070a, 0.024);
    scene.fog = nightFog;

    const moonLight = new THREE.DirectionalLight(0x5b7699, 0.34);
    moonLight.position.set(-28, 42, 34);
    moonLight.castShadow = true;
    moonLight.shadow.mapSize.set(isMobileGpu ? 512 : 1024, isMobileGpu ? 512 : 1024);
    moonLight.shadow.camera.near = 4;
    moonLight.shadow.camera.far = 140;
    const dCam = 34;
    moonLight.shadow.camera.left = -dCam;
    moonLight.shadow.camera.right = dCam;
    moonLight.shadow.camera.top = dCam;
    moonLight.shadow.camera.bottom = -dCam;
    moonLight.shadow.autoUpdate = false;
    moonLight.shadow.needsUpdate = true;
    scene.add(moonLight, moonLight.target);

    scene.add(new THREE.HemisphereLight(0x3a526e, 0x101318, 0.32));

    const [
      cobbleMat,
      linoleumMat,
      wallMat,
      tileMat,
      brickMat,
      ironMat,
      cobbleGroundGeo,
    ] = await Promise.all([
      assets.loadPbrMaterial('mossy_cobblestone', 28, 28, { wet: true, normalScale: 1.45 }),
      assets.loadPbrMaterial('old_linoleum_flooring_01', 16, 10, { wet: true, color: 0x9c968d }),
      assets.loadPbrMaterial('peeling_painted_wall', 3, 2, { color: 0x9e9a92 }),
      assets.loadPbrMaterial('dirty_tiles', 3, 2, { color: 0x9aa2a4 }),
      assets.loadPbrMaterial('dark_brick_wall', 4, 2, { color: 0x8e8884 }),
      Promise.resolve(
        new THREE.MeshStandardMaterial({ color: 0x1c1f24, roughness: 0.58, metalness: 0.72 })
      ),
      Promise.resolve(new THREE.PlaneGeometry(160, 160)),
    ]);

    const [
      firTreeSrc,
      barrierSrc,
      carSrc,
      statueSrc,
      bedSrc,
      cabinetSrc,
      shockChairSrc,
      barrelSrc,
      crateSrc,
      ammoSrc,
      castleDoorSrc,
      ironGateSrc,
      generatorSrc,
      pipesSrc,
      lanternSrc,
    ] = await Promise.all([
      assets.loadProp('fir_tree.glb'),
      assets.loadProp('concrete_road_barrier.glb'),
      assets.loadProp('covered_car.glb'),
      assets.loadProp('gothic_statue.glb'),
      assets.loadProp('gothic_bed.glb'),
      assets.loadProp('gothic_cabinet.glb'),
      assets.loadProp('shock_chair.glb'),
      assets.loadProp('barrel_01.glb'),
      assets.loadProp('old_military_crate.glb'),
      assets.loadProp('ammo_box.glb'),
      assets.loadProp('large_castle_door.glb'),
      assets.loadProp('large_iron_gate.glb'),
      assets.loadProp('generator.glb'),
      assets.loadProp('industrial_pipes.glb'),
      assets.loadProp('lantern.glb'),
    ]);

    const ground = new THREE.Mesh(cobbleGroundGeo, cobbleMat);
    ground.rotation.x = -Math.PI / 2;
    ground.receiveShadow = true;
    scene.add(ground);

    const zArrival = new THREE.Group();
    const zCourtyard = new THREE.Group();
    const zFoyer = new THREE.Group();
    const zWardB = new THREE.Group();
    const zSurgery = new THREE.Group();
    const zMorgue = new THREE.Group();
    [zArrival, zCourtyard, zFoyer, zWardB, zSurgery, zMorgue].forEach((g) => scene.add(g));

    const addWall = (
      g: THREE.Group,
      mat: THREE.Material,
      minX: number,
      minY: number,
      minZ: number,
      maxX: number,
      maxY: number,
      maxZ: number,
      solid = true,
      castShadow = true
    ) => {
      const sx = maxX - minX;
      const sy = maxY - minY;
      const sz = maxZ - minZ;
      const geo = new THREE.BoxGeometry(sx, sy, sz);
      if (geo.attributes.uv && !geo.attributes.uv1) geo.setAttribute('uv1', geo.attributes.uv);
      const m = new THREE.Mesh(geo, mat);
      m.position.set((minX + maxX) * 0.5, (minY + maxY) * 0.5, (minZ + maxZ) * 0.5);
      m.castShadow = castShadow;
      m.receiveShadow = true;
      m.matrixAutoUpdate = false;
      m.updateMatrix();
      g.add(m);
      if (solid) physics.addBoxCollider(minX, minY, minZ, maxX, maxY, maxZ);
    };

    // Exterior Perimeter Walls
    addWall(zArrival, brickMat, -60, 0, 74, 60, 4.5, 76, true, false);
    addWall(zArrival, brickMat, -60, 0, -76, -58, 4.5, 76, true, false);
    addWall(zArrival, brickMat, 58, 0, -76, 60, 4.5, 76, true, false);
    addWall(zMorgue, brickMat, -60, 0, -76, 60, 4.5, -74, true, false);

    // Gatehouse divider at z = 46 (has unlockable Intake Gate at x in [-2.6, 2.6])
    addWall(zArrival, brickMat, -58, 0, 45.4, -2.6, 4.4, 46.6);
    addWall(zArrival, brickMat, 2.6, 0, 45.4, 58, 4.4, 46.6);
    const gateColId = physics.addBoxCollider(-2.6, 0, 45.5, 2.6, 4.0, 46.5);

    const world = new CompoundWorld(physics, moonLight, nightFog, gateColId, -1);
    world.zones.push(zArrival, zCourtyard, zFoyer, zWardB, zSurgery, zMorgue);

    // Pooled room PointLights (only 2 total so shader stays featherweight!)
    const poolCount = isMobileGpu ? 1 : 2;
    for (let i = 0; i < poolCount; i++) {
      const l = new THREE.PointLight(0xd47d32, 0, 14, 1.85);
      l.position.set(0, -40, 0);
      scene.add(l);
      world.poolLights.push(l);
    }

    // Intake Gate mesh (Act I objective)
    world.intakeGateGroup.position.set(-2.6, 0, 46.0);
    const intakeMesh = fitProp(ironGateSrc, 3.8, 2.6, 0, 0);
    world.intakeGateGroup.add(intakeMesh);
    zArrival.add(world.intakeGateGroup);

    // Arrival courtyard vehicles, hiding cover, trees, lanterns
    zArrival.add(fitProp(carSrc, 1.55, -5.8, 56.0, 0.42));
    physics.addBoxCollider(-7.3, 0, 53.8, -4.3, 1.6, 58.3);

    const arrivalBarriers: [number, number, number][] = [
      [-2.2, 51.2, 0.2],
      [4.2, 52.8, -0.35],
      [3.8, 60.0, 0.15],
    ];
    addInstancedProp(
      zArrival,
      barrierSrc,
      arrivalBarriers.map(([x, z, rotY]) => ({ x, z, h: 1.05, rotY }))
    );
    arrivalBarriers.forEach(([x, z]) => physics.addBoxCollider(x - 1.0, 0, z - 0.5, x + 1.0, 1.1, z + 0.5));

    addInstancedProp(
      zArrival,
      firTreeSrc,
      [
        { x: -12, z: 64, h: 7.4, rotY: 0.4 },
        { x: 12, z: 62, h: 7.2, rotY: -0.6 },
        { x: -14, z: 52, h: 8.0, rotY: 1.1 },
        { x: 14, z: 51, h: 7.6, rotY: -1.1 },
      ],
      false
    );
    addInstancedProp(
      zArrival,
      lanternSrc,
      [
        { x: -3.4, z: 46.2, h: 0.65, rotY: 0, baseY: 4.45 },
        { x: 3.4, z: 46.2, h: 0.65, rotY: 0, baseY: 4.45 },
      ],
      false
    );

    // Courtyard (z = 2 .. 45)
    zCourtyard.add(fitProp(statueSrc, 3.6, 0, 22, 0, 0.02));
    physics.addBoxCollider(-1.8, 0, 20.2, 1.8, 3.6, 23.8);
    addInstancedProp(
      zCourtyard,
      crateSrc,
      [
        { x: -7.0, z: 16.0, h: 1.15, rotY: 0.3 },
        { x: 7.2, z: 28.0, h: 1.15, rotY: -0.4 },
      ]
    );
    physics.addBoxCollider(-7.9, 0, 15.1, -6.1, 1.2, 16.9);
    physics.addBoxCollider(6.3, 0, 27.1, 8.1, 1.2, 28.9);

    // Main Asylum Facade (z = 2) with 4.8m Entrance
    addWall(zFoyer, brickMat, -56, 0, 1.4, -2.4, 4.6, 2.6);
    addWall(zFoyer, brickMat, 2.4, 0, 1.4, 56, 4.6, 2.6);

    // Interior floors
    const addFloor = (g: THREE.Group, mat: THREE.Material, cx: number, cz: number, w: number, d: number) => {
      const geo = new THREE.PlaneGeometry(w, d);
      if (geo.attributes.uv && !geo.attributes.uv1) geo.setAttribute('uv1', geo.attributes.uv);
      const m = new THREE.Mesh(geo, mat);
      m.rotation.x = -Math.PI / 2;
      m.position.set(cx, 0.02, cz);
      m.receiveShadow = true;
      m.matrixAutoUpdate = false;
      m.updateMatrix();
      g.add(m);
    };
    addFloor(zFoyer, linoleumMat, 20, -13, 72, 30);
    addFloor(zSurgery, tileMat, -36, -13, 40, 30);
    addFloor(zMorgue, tileMat, 0, -40, 34, 24);

    // Interior Ceilings
    addWall(zFoyer, ironMat, -16, 4.2, -27.5, 16, 4.5, 1.5, false, false);
    addWall(zWardB, ironMat, 16, 4.2, -27.5, 55.5, 4.5, 1.5, false, false);
    addWall(zSurgery, ironMat, -55.5, 4.2, -27.5, -16, 4.5, 1.5, false, false);
    addWall(zMorgue, ironMat, -16.5, 4.2, -51.5, 16.5, 4.5, -28.5, false, false);

    // Foyer East/West Wing Dividers (x = +/-16, doorway z in [-14, -9.8])
    addWall(zFoyer, wallMat, 15.6, 0, -27.5, 16.4, 4.2, -14.0);
    addWall(zFoyer, wallMat, 15.6, 0, -9.8, 16.4, 4.2, 1.5);
    addWall(zFoyer, wallMat, -16.4, 0, -27.5, -15.6, 4.2, -14.0);
    addWall(zFoyer, wallMat, -16.4, 0, -9.8, -15.6, 4.2, 1.5);

    // Foyer North Wall + Locked Morgue Door (z = -28, opening x in [-2.2, 2.2])
    addWall(zFoyer, brickMat, -56, 0, -28.6, -2.2, 4.6, -27.4);
    addWall(zFoyer, brickMat, 2.2, 0, -28.6, 56, 4.6, -27.4);
    const morgueColId = physics.addBoxCollider(-2.2, 0, -28.5, 2.2, 3.8, -27.5);
    (world as unknown as { morgueColliderId: number }).morgueColliderId = morgueColId;

    world.morgueDoorGroup.position.set(-2.2, 0, -28.0);
    world.morgueDoorGroup.add(fitProp(castleDoorSrc, 3.8, 2.2, 0, 0));
    zFoyer.add(world.morgueDoorGroup);

    // Foyer reception desk + cabinets (cover to crouch behind during hide-and-seek!)
    addWall(zFoyer, wallMat, -6.2, 0, -15.5, -1.6, 1.1, -13.8);
    addInstancedProp(
      zFoyer,
      cabinetSrc,
      [
        { x: -10.5, z: -3.5, h: 2.2, rotY: 0.2 },
        { x: 10.5, z: -3.5, h: 2.2, rotY: -0.3 },
      ],
      false
    );
    physics.addBoxCollider(-11.4, 0, -4.3, -9.6, 2.2, -2.7);
    physics.addBoxCollider(9.6, 0, -4.3, 11.4, 2.2, -2.7);

    // East Wing — Isolation Ward B (stealth cells & hiding beds)
    addWall(zWardB, brickMat, 55.2, 0, -27.5, 56.5, 4.5, 1.5);
    addWall(zWardB, wallMat, 22, 0, -18.5, 36, 4.2, -17.8);
    addWall(zWardB, wallMat, 40, 0, -18.5, 48.5, 4.2, -17.8);
    addWall(zWardB, wallMat, 22, 0, -5.2, 34, 4.2, -4.5);
    addWall(zWardB, wallMat, 38.5, 0, -5.2, 55, 4.2, -4.5);
    const wardBeds: [number, number, number][] = [
      [25.5, -24.0, 0],
      [37.0, -24.0, 0.1],
      [49.5, -23.5, -0.2],
      [27.0, -1.5, Math.PI],
    ];
    addInstancedProp(
      zWardB,
      bedSrc,
      wardBeds.map(([x, z, rotY]) => ({ x, z, h: 1.25, rotY, baseY: 0.02 }))
    );
    wardBeds.forEach(([x, z]) => physics.addBoxCollider(x - 1.1, 0, z - 0.85, x + 1.1, 1.25, z + 0.85));

    // West Wing — Surgery
    addWall(zSurgery, brickMat, -56.5, 0, -27.5, -55.2, 4.5, 1.5);
    addWall(zSurgery, tileMat, -55, 0, -18.5, -40, 4.2, -17.8);
    addWall(zSurgery, tileMat, -35.8, 0, -18.5, -22, 4.2, -17.8);
    addWall(zSurgery, tileMat, -38, 0, -5.2, -22, 4.2, -4.5);
    addWall(zSurgery, tileMat, -55, 0, -5.2, -42.5, 4.2, -4.5);
    zSurgery.add(fitProp(shockChairSrc, 1.38, -32.0, -23.5, 0.4, 0.02, false));
    physics.addBoxCollider(-32.8, 0, -24.3, -31.2, 1.4, -22.7);
    zSurgery.add(fitProp(bedSrc, 1.22, -47.5, -23.5, -0.15, 0.02, false));
    physics.addBoxCollider(-48.6, 0, -24.3, -46.4, 1.25, -22.7);

    // North Morgue & Generator Yard (z in [-72, -28])
    addWall(zMorgue, brickMat, -17.5, 0, -52, -16.5, 4.5, -28.6);
    addWall(zMorgue, brickMat, 16.5, 0, -52, 17.5, 4.5, -28.6);
    addWall(zMorgue, brickMat, -17.5, 0, -52.6, -2.6, 4.5, -51.4);
    addWall(zMorgue, brickMat, 2.6, 0, -52.6, 17.5, 4.5, -51.4);
    zMorgue.add(fitProp(generatorSrc, 1.75, -4.5, -66.0, 0.3));
    physics.addBoxCollider(-5.8, 0, -67.3, -3.2, 1.8, -64.7);
    zMorgue.add(fitProp(pipesSrc, 2.2, 7.5, -66.5, 0));
    physics.addBoxCollider(5.5, 0, -67.8, 9.5, 2.2, -65.2);

    // Breakers A (Ward B SE), B (Surgery SW), C (Gen Yard)
    const breakerSpecs: Array<{ id: string; key: 'A' | 'B' | 'C'; label: string; x: number; z: number; group: THREE.Group }> = [
      { id: 'brk_a', key: 'A', label: 'BREAKER A (WARD B)', x: 49.0, z: -2.0, group: zWardB },
      { id: 'brk_b', key: 'B', label: 'BREAKER B (SURGERY)', x: -49.0, z: -2.0, group: zSurgery },
      { id: 'brk_c', key: 'C', label: 'BREAKER C (GEN YARD)', x: 0.0, z: -67.5, group: zMorgue },
    ];
    for (const bs of breakerSpecs) {
      addWall(bs.group, ironMat, bs.x - 0.5, 0, bs.z - 0.4, bs.x + 0.5, 1.65, bs.z + 0.4);
      const ledMat = new THREE.MeshBasicMaterial({ color: 0xb82424 });
      const led = new THREE.Mesh(new THREE.BoxGeometry(0.18, 0.18, 0.08), ledMat);
      led.position.set(bs.x, 1.38, bs.z - 0.44);
      bs.group.add(led);
      world.breakers.push({
        id: bs.id,
        key: bs.key,
        label: bs.label,
        x: bs.x,
        z: bs.z,
        activated: false,
        ledMat,
      });
    }

    // Light Anchors (warm tungsten accents)
    world.lightAnchors.push(
      { x: -3.5, y: 2.2, z: 57.0, color: 0xc83224, intensity: 6.5, dist: 11 },
      { x: 0, y: 4.0, z: 45.2, color: 0xc98a3b, intensity: 7.5, dist: 12 },
      { x: 0, y: 3.3, z: -11.0, color: 0xc97d32, intensity: 7.0, dist: 12 },
      { x: 34.0, y: 3.3, z: -12.0, color: 0xb87638, intensity: 7.0, dist: 12 },
      { x: -32.0, y: 3.3, z: -20.0, color: 0x6f96b0, intensity: 7.5, dist: 12 },
      { x: 0, y: 3.3, z: -41.0, color: 0xa82820, intensity: 7.5, dist: 12 },
      { x: 0, y: 2.6, z: -67.0, color: 0xc98a3b, intensity: 8.0, dist: 13 }
    );

    // Explosive Fuel Barrels
    const barrelCoords: [number, number][] = [
      [0.0, 14.5],
      [-5.2, -10.5],
      [29.5, -12.5],
      [-34.0, -12.5],
      [4.2, -35.0],
      [-1.2, -61.5],
    ];
    barrelCoords.forEach(([bx, bz], idx) => {
      const m = fitProp(barrelSrc, 1.15, bx, bz, idx * 0.7);
      scene.add(m);
      physics.addBoxCollider(bx - 0.45, 0, bz - 0.45, bx + 0.45, 1.18, bz + 0.45);
      world.barrels.push({ id: idx, x: bx, y: 0, z: bz, exploded: false, mesh: m });
    });

    // Loot Caches (guided weapon & resource pickups!)
    const medMat = new THREE.MeshStandardMaterial({ color: 0x8c1419, emissive: 0x45080b, roughness: 0.35 });
    const botMat = new THREE.MeshStandardMaterial({ color: 0x56a35e, emissive: 0x1d4222, roughness: 0.2, transparent: true, opacity: 0.85 });
    const lootDefs: Array<Omit<LootNode, 'collected' | 'mesh'>> = [
      { id: 'loot_bottles_1', label: 'GLASS BOTTLES (+2 [Q])', kind: 'bottle', x: 3.2, y: 0.35, z: 54.0 },
      { id: 'loot_ammo_1', label: '9x18MM AMMO (+16)', kind: 'ammo', x: -3.2, y: 0.35, z: -13.0 },
      { id: 'loot_shotgun', label: 'MODEL 12 SHOTGUN [2]', kind: 'shotgun', x: 26.0, y: 0.45, z: -21.5 },
      { id: 'loot_med_ward', label: 'MEDKIT (+1 [H]) & BOTTLES (+2)', kind: 'medkit', x: 48.0, y: 0.35, z: -21.0 },
      { id: 'loot_m4', label: 'M4A1 CARBINE [3]', kind: 'm4', x: -32.0, y: 0.45, z: -21.0 },
      { id: 'loot_med_surg', label: 'MEDKIT (+1 [H]) & AMMO', kind: 'medkit', x: -46.5, y: 0.35, z: -12.0 },
      { id: 'loot_ammo_morgue', label: '5.56MM + 12G AMMO CACHE', kind: 'ammo', x: -8.5, y: 0.35, z: -40.0 },
    ];
    for (const ld of lootDefs) {
      let mesh: THREE.Object3D;
      if (ld.kind === 'medkit') {
        mesh = new THREE.Mesh(new THREE.BoxGeometry(0.32, 0.16, 0.24), medMat);
      } else if (ld.kind === 'bottle') {
        mesh = new THREE.Mesh(new THREE.CylinderGeometry(0.055, 0.065, 0.28, 10), botMat);
      } else {
        mesh = fitProp(ammoSrc, 0.36, 0, 0, 0, -0.18, false);
      }
      mesh.position.set(ld.x, ld.y, ld.z);
      scene.add(mesh);
      world.lootNodes.push({ ...ld, collected: false, mesh });
    }

    // Visual pool for 6 thrown distraction bottles
    const bGeo = new THREE.CylinderGeometry(0.05, 0.06, 0.24, 8);
    for (let i = 0; i < 6; i++) {
      const bm = new THREE.Mesh(bGeo, botMat);
      bm.visible = false;
      scene.add(bm);
      world.bottleVisuals.push({ mesh: bm });
    }

    return world;
  }

  createInitialZombies(): ZombieActor[] {
    const roster: Array<[number, ZombieKind, number, number, number]> = [
      // Act I — Courtyard (easy stealth intro + bottle lure opportunity)
      [0, ZombieKind.Shambler, -2.5, 36.0, 0.2],
      [1, ZombieKind.Shambler, 4.2, 27.0, -0.5],
      [2, ZombieKind.Stalker, -6.5, 18.0, 0.7],
      // Foyer Atrium
      [3, ZombieKind.Shambler, 0.0, -7.0, 0.0],
      [4, ZombieKind.Shambler, 7.5, -14.0, -1.2],
      [5, ZombieKind.Stalker, -7.5, -14.0, 1.2],
      // Act II — East Isolation Ward B
      [6, ZombieKind.Shambler, 23.0, -12.0, -1.5],
      [7, ZombieKind.Stalker, 35.0, -21.0, 0.4],
      [8, ZombieKind.Shambler, 45.0, -11.5, -1.2],
      [9, ZombieKind.Brute, 45.0, -3.5, -0.8],
      // Act III — West Surgery Wing
      [10, ZombieKind.Shambler, -23.0, -12.0, 1.5],
      [11, ZombieKind.Stalker, -34.0, -20.5, -0.3],
      [12, ZombieKind.Shambler, -45.0, -12.0, 1.5],
      [13, ZombieKind.Brute, -45.0, -3.5, 0.8],
      // Act IV — North Morgue & The Warden Boss
      [14, ZombieKind.Shambler, -8.5, -35.0, 0.2],
      [15, ZombieKind.Shambler, 8.5, -35.0, -0.2],
      [16, ZombieKind.WardenBoss, 0.0, -45.5, 0.0],
      [17, ZombieKind.Stalker, 0.0, -61.0, 0.0],
    ];
    return roster.map(([id, kind, x, z, yaw]) => createZombie(id, kind, x, z, yaw));
  }

  getCurrentAct(): number {
    if (!this.gateOpen) return 1;
    if (!this.breakers[0].activated || !this.breakers[1].activated || !this.morgueOpen) return 2;
    if (!this.breakers[2].activated) return 3;
    return 4;
  }

  getActiveObjective(): ObjectiveWaypoint {
    if (!this.gateOpen) {
      return { label: 'ACT I · BREACH INTAKE GATE [E]', x: 0, z: 46.0 };
    }
    if (!this.breakers[0].activated) {
      return { label: 'ACT II · SNEAK EAST WARD — FLIP BREAKER A', x: 49.0, z: -2.0 };
    }
    if (!this.breakers[1].activated) {
      return { label: 'ACT III · WEST SURGERY — FLIP BREAKER B', x: -49.0, z: -2.0 };
    }
    if (!this.morgueOpen) {
      return { label: 'ACT IV · UNSEAL NORTH MORGUE DOOR [E]', x: 0, z: -28.0 };
    }
    if (!this.breakers[2].activated) {
      return { label: 'ACT IV · ELIMINATE WARDEN & FLIP BREAKER C', x: 0, z: -67.5 };
    }
    return { label: 'ESCAPE · EXTRACT THROUGH SOUTH GATE [E]', x: 0, z: 68.0 };
  }

  getZoneName(x: number, z: number): string {
    if (z > 46) return 'ARRIVAL ROAD';
    if (z > 2) return 'COURTYARD';
    if (z < -28) return 'NORTH MORGUE';
    if (x > 16) return 'ISOLATION WARD B';
    if (x < -16) return 'SURGERY WING';
    return 'ST. JUDE ATRIUM';
  }

  setGateOpen(open: boolean): void {
    this.gateOpen = open;
    this.physics.setColliderEnabled(this.gateColliderId, !open);
  }

  setMorgueOpen(open: boolean): void {
    this.morgueOpen = open;
    this.physics.setColliderEnabled(this.morgueColliderId, !open);
  }

  triggerBlastLight(x: number, z: number): void {
    this.blastLightTimer = 0.4;
    this.blastLightX = x;
    this.blastLightZ = z;
  }

  syncStateFromHost(
    breakers: [boolean, boolean, boolean],
    gateOpen: boolean,
    morgueOpen: boolean,
    lootedIds: string[]
  ): void {
    for (let i = 0; i < 3; i++) {
      this.breakers[i].activated = breakers[i];
      this.breakers[i].ledMat.color.setHex(breakers[i] ? 0x56a35e : 0xb82424);
    }
    if (gateOpen !== this.gateOpen) this.setGateOpen(gateOpen);
    if (morgueOpen !== this.morgueOpen) this.setMorgueOpen(morgueOpen);
    const lootSet = new Set(lootedIds);
    for (const l of this.lootNodes) {
      const hit = lootSet.has(l.id);
      if (hit !== l.collected) {
        l.collected = hit;
        l.mesh.visible = !hit;
      }
    }
  }

  resetBarrelsAndLoot(): void {
    for (const b of this.barrels) {
      b.exploded = false;
      b.mesh.visible = true;
    }
    for (const l of this.lootNodes) {
      l.collected = false;
      l.mesh.visible = true;
    }
    for (const br of this.breakers) {
      br.activated = false;
      br.ledMat.color.setHex(0xb82424);
    }
    this.setGateOpen(false);
    this.setMorgueOpen(false);
    this.extracted = false;
  }

  update(
    dt: number,
    elapsed: number,
    camPos: THREE.Vector3,
    fxLight: SharedFxLight,
    activeBottles: Array<{ id: number; x: number; y: number; z: number }>,
    allowShadows: boolean
  ): void {
    // Animate doors smoothly
    const gTarget = this.gateOpen ? -1.45 : 0;
    this.intakeGateGroup.rotation.y += (gTarget - this.intakeGateGroup.rotation.y) * Math.min(1, dt * 4);
    const mTarget = this.morgueOpen ? -1.45 : 0;
    this.morgueDoorGroup.rotation.y += (mTarget - this.morgueDoorGroup.rotation.y) * Math.min(1, dt * 4);

    // Zone visibility culling
    const z = camPos.z;
    const x = camPos.x;
    this.zones[0].visible = z > -6; // Arrival
    this.zones[1].visible = z > -20; // Courtyard
    this.zones[2].visible = true; // Foyer always nearby
    this.zones[3].visible = x > -20 && z < 10; // Ward B
    this.zones[4].visible = x < 20 && z < 10; // Surgery
    this.zones[5].visible = z < -12; // Morgue

    // Indoors vs Outdoors shadows & fog
    const indoors =
      (Math.abs(x) < 56 && z <= 2 && z >= -28) ||
      (Math.abs(x) < 17 && z < -28 && z >= -52);
    this.moonLight.castShadow = allowShadows && !indoors;
    if (this.moonLight.castShadow) {
      const sx = Math.round(x * 0.5) * 2;
      const sz = Math.round(z * 0.5) * 2;
      this.moonLight.target.position.set(sx, 0, sz);
      this.moonLight.position.set(sx - 28, 42, sz + 34);
      if ((this.shadowTick++ & 1) === 0) this.moonLight.shadow.needsUpdate = true;
    }
    this.nightFog.density = THREE.MathUtils.lerp(this.nightFog.density, indoors ? 0.028 : 0.022, Math.min(1, dt * 4));

    // Rotate uncollected loot gently
    for (let i = 0; i < this.lootNodes.length; i++) {
      const l = this.lootNodes[i];
      if (!l.collected) l.mesh.rotation.y = elapsed * 1.1 + i;
    }

    // Update thrown bottle meshes
    for (let i = 0; i < this.bottleVisuals.length; i++) {
      this.bottleVisuals[i].mesh.visible = false;
    }
    for (const ab of activeBottles) {
      const bv = this.bottleVisuals[ab.id % this.bottleVisuals.length];
      bv.mesh.visible = true;
      bv.mesh.position.set(ab.x, ab.y, ab.z);
      bv.mesh.rotation.x += dt * 10;
      bv.mesh.rotation.z += dt * 7;
    }

    // Nearest pooled practical room light(s)
    this.lightAnchors.sort(
      (a, b) =>
        (a.x - x) ** 2 + (a.z - z) ** 2 - ((b.x - x) ** 2 + (b.z - z) ** 2)
    );
    for (let i = 0; i < this.poolLights.length; i++) {
      const pl = this.poolLights[i];
      const anchor = this.lightAnchors[i];
      if (!anchor || (anchor.x - x) ** 2 + (anchor.z - z) ** 2 > 34 * 34) {
        pl.intensity = 0;
        continue;
      }
      pl.position.set(anchor.x, anchor.y, anchor.z);
      pl.color.setHex(anchor.color);
      pl.distance = anchor.dist;
      pl.intensity = anchor.intensity;
    }

    // Transient blast burst light
    if (this.blastLightTimer > 0) {
      this.blastLightTimer = Math.max(0, this.blastLightTimer - dt);
      const u = this.blastLightTimer / 0.4;
      fxLight.submit(30, this.blastLightX, 1.4, this.blastLightZ, 0xff9b3a, 95 * u * u, 28, 1.5);
    }
  }
}
