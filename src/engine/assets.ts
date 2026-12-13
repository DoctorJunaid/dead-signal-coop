import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { HDRLoader } from 'three/examples/jsm/loaders/HDRLoader.js';
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js';

export interface LoadedGlb {
  scene: THREE.Group;
  animations: THREE.AnimationClip[];
}

export class AssetStore {
  private readonly texLoader = new THREE.TextureLoader();
  private readonly hdrLoader = new HDRLoader();
  private readonly gltfLoader = new GLTFLoader();
  private readonly texCache = new Map<string, Promise<THREE.Texture>>();
  private decoderReady: Promise<void> | null = null;

  constructor(private readonly maxAnisotropy: number) {}

  private async ensureDecoder(): Promise<void> {
    if (!this.decoderReady) {
      this.decoderReady = MeshoptDecoder.ready.then(() => {
        this.gltfLoader.setMeshoptDecoder(MeshoptDecoder);
      });
    }
    return this.decoderReady;
  }

  private loadSharedTex(url: string, srgb: boolean): Promise<THREE.Texture> {
    let p = this.texCache.get(url);
    if (!p) {
      p = this.texLoader.loadAsync(url).then((tex) => {
        tex.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
        tex.wrapS = THREE.RepeatWrapping;
        tex.wrapT = THREE.RepeatWrapping;
        tex.anisotropy = this.maxAnisotropy;
        tex.needsUpdate = true;
        return tex;
      });
      this.texCache.set(url, p);
    }
    return p;
  }

  async loadHdri(url: string): Promise<THREE.DataTexture> {
    const tex = await this.hdrLoader.loadAsync(url);
    tex.mapping = THREE.EquirectangularReflectionMapping;
    tex.needsUpdate = true;
    return tex;
  }

  async loadTexture(url: string, srgb = true): Promise<THREE.Texture> {
    const tex = await this.texLoader.loadAsync(url);
    tex.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
    tex.anisotropy = this.maxAnisotropy;
    tex.needsUpdate = true;
    return tex;
  }

  async loadPbrMaterial(
    textureId: string,
    repeatX: number,
    repeatY: number,
    opts?: {
      wet?: boolean;
      color?: number;
      roughness?: number;
      metalness?: number;
      normalScale?: number;
      aoIntensity?: number;
    }
  ): Promise<THREE.MeshStandardMaterial> {
    const base = `/assets/textures/${textureId}`;
    const diffName = opts?.wet ? 'wet_diff.webp' : 'diff.webp';
    const armName = opts?.wet ? 'wet_arm.webp' : 'arm.webp';
    const [bDiff, bArm, bNor] = await Promise.all([
      this.loadSharedTex(`${base}/${diffName}`, true),
      this.loadSharedTex(`${base}/${armName}`, false),
      this.loadSharedTex(`${base}/nor_gl.webp`, false),
    ]);

    const rep = (src: THREE.Texture): THREE.Texture => {
      if (repeatX === 1 && repeatY === 1) return src;
      const c = src.clone();
      c.repeat.set(repeatX, repeatY);
      c.needsUpdate = true;
      return c;
    };

    const ns = opts?.normalScale ?? 1.25;
    return new THREE.MeshStandardMaterial({
      color: opts?.color ?? 0xffffff,
      map: rep(bDiff),
      aoMap: rep(bArm),
      aoMapIntensity: opts?.aoIntensity ?? 1.05,
      roughnessMap: rep(bArm),
      metalnessMap: rep(bArm),
      roughness: opts?.roughness ?? 1.0,
      metalness: opts?.metalness ?? 0.0,
      normalMap: rep(bNor),
      normalScale: new THREE.Vector2(ns, ns),
    });
  }

  async loadProp(filename: string): Promise<THREE.Group> {
    await this.ensureDecoder();
    const gltf = await this.gltfLoader.loadAsync(`/assets/props/${filename}`);
    gltf.scene.traverse((o) => {
      if (o instanceof THREE.Mesh) {
        o.castShadow = true;
        o.receiveShadow = true;
        if (o.geometry?.attributes.uv && !o.geometry.attributes.uv1) {
          o.geometry.setAttribute('uv1', o.geometry.attributes.uv);
        }
      }
    });
    return gltf.scene;
  }

  async loadGlb(url: string): Promise<LoadedGlb> {
    await this.ensureDecoder();
    const gltf = await this.gltfLoader.loadAsync(url);
    return {
      scene: gltf.scene,
      animations: gltf.animations,
    };
  }
}
