import * as THREE from 'three';

/**
 * Single priority-arbitrated transient FX PointLight shared by muzzle flashes,
 * barrel explosions, and flare sparks so PBR fragment shaders evaluate minimal lights.
 */
export class SharedFxLight {
  readonly light: THREE.PointLight;
  private bestPriority = -Infinity;
  private bestIntensity = 0;
  private bestX = 0;
  private bestY = -50;
  private bestZ = 0;
  private bestColor = 0xff9b3a;
  private bestDistance = 24;
  private bestDecay = 1.6;

  constructor(scene: THREE.Scene) {
    this.light = new THREE.PointLight(0xff9b3a, 0, 24, 1.6);
    this.light.position.set(0, -50, 0);
    scene.add(this.light);
  }

  beginFrame(): void {
    this.bestPriority = -Infinity;
    this.bestIntensity = 0;
  }

  submit(
    priority: number,
    x: number,
    y: number,
    z: number,
    colorHex: number,
    intensity: number,
    distance: number,
    decay = 1.6
  ): void {
    if (intensity <= 0.01) return;
    if (
      priority > this.bestPriority ||
      (priority === this.bestPriority && intensity > this.bestIntensity)
    ) {
      this.bestPriority = priority;
      this.bestIntensity = intensity;
      this.bestX = x;
      this.bestY = y;
      this.bestZ = z;
      this.bestColor = colorHex;
      this.bestDistance = distance;
      this.bestDecay = decay;
    }
  }

  commit(): void {
    if (this.bestIntensity <= 0.01) {
      this.light.intensity = 0;
      return;
    }
    this.light.color.setHex(this.bestColor);
    this.light.distance = this.bestDistance;
    this.light.decay = this.bestDecay;
    this.light.position.set(this.bestX, this.bestY, this.bestZ);
    this.light.intensity = this.bestIntensity;
  }

  reset(): void {
    this.beginFrame();
    this.light.intensity = 0;
    this.light.position.set(0, -50, 0);
  }
}
