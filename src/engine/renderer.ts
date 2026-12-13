import * as THREE from 'three';

export type GraphicsPreset = 'High' | 'Fast';

export interface PresetConfig {
  id: GraphicsPreset;
  dprCap: number;
  shadowMapSize: number;
  flashlightShadows: boolean;
  overheadShadows: boolean;
  postFx: boolean;
}

export const PRESET_CONFIGS: Record<GraphicsPreset, PresetConfig> = {
  High: {
    id: 'High',
    dprCap: 1.75,
    shadowMapSize: 1024,
    flashlightShadows: true,
    overheadShadows: true,
    postFx: true,
  },
  Fast: {
    id: 'Fast',
    dprCap: 1.25,
    shadowMapSize: 512,
    flashlightShadows: false,
    overheadShadows: false,
    postFx: false,
  },
};

export function detectMobileHardware(): boolean {
  if (typeof window === 'undefined') return false;
  const coarse = window.matchMedia?.('(pointer: coarse)')?.matches ?? false;
  const ua = navigator.userAgent || '';
  const mobileUa = /Android|iPhone|iPad|iPod|Mobile|HarmonyOS/i.test(ua);
  return mobileUa || (coarse && (navigator.maxTouchPoints ?? 0) > 0);
}

export class AdaptiveResolutionGovernor {
  private scale = 1.0;
  private emaMs = 16.67;
  private slowAccum = 0;
  private fastAccum = 0;

  constructor(private readonly minScale: number) {}

  getScale(): number {
    return this.scale;
  }

  reset(): void {
    this.scale = 1.0;
    this.emaMs = 16.67;
    this.slowAccum = 0;
    this.fastAccum = 0;
  }

  sample(frameMs: number): boolean {
    if (!Number.isFinite(frameMs) || frameMs <= 0 || frameMs > 250) return false;
    this.emaMs = this.emaMs * 0.9 + frameMs * 0.1;
    const sec = frameMs / 1000;
    if (this.emaMs > 25.0 && this.scale > this.minScale + 0.01) {
      this.slowAccum += sec;
      this.fastAccum = 0;
      if (this.slowAccum >= 1.4) {
        this.slowAccum = 0;
        this.scale = Math.max(this.minScale, Number((this.scale - 0.08).toFixed(2)));
        return true;
      }
    } else if (this.emaMs < 17.5 && this.scale < 0.99) {
      this.fastAccum += sec;
      this.slowAccum = 0;
      if (this.fastAccum >= 2.5) {
        this.fastAccum = 0;
        this.scale = Math.min(1.0, Number((this.scale + 0.06).toFixed(2)));
        return true;
      }
    } else {
      this.slowAccum = Math.max(0, this.slowAccum - sec * 0.5);
      this.fastAccum = Math.max(0, this.fastAccum - sec * 0.5);
    }
    return false;
  }
}

export interface GameRenderer {
  renderer: THREE.WebGLRenderer;
  isMobileGpu: boolean;
  maxAnisotropy: number;
  getPixelRatio(): number;
  setResolutionScale(scale: number): void;
  resize(width: number, height: number): void;
  applyPreset(preset: GraphicsPreset): PresetConfig;
  render(scene: THREE.Scene, camera: THREE.Camera): void;
}

export function createGameRenderer(
  canvas: HTMLCanvasElement,
  initialPreset: GraphicsPreset
): GameRenderer {
  const isMobileGpu = detectMobileHardware();
  let activeCfg = PRESET_CONFIGS[initialPreset];

  const renderer = new THREE.WebGLRenderer({
    canvas,
    antialias: !isMobileGpu && !activeCfg.postFx,
    powerPreference: 'high-performance',
    stencil: false,
    depth: true,
    alpha: false,
    preserveDrawingBuffer: false,
  });
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.0;
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.shadowMap.enabled = activeCfg.flashlightShadows || activeCfg.overheadShadows;
  renderer.shadowMap.type = isMobileGpu ? THREE.BasicShadowMap : THREE.PCFShadowMap;

  let resScale = 1.0;
  let currentDpr = 1;
  let lastW = canvas.clientWidth || window.innerWidth;
  let lastH = canvas.clientHeight || window.innerHeight;

  const syncSize = (w: number, h: number) => {
    lastW = Math.max(1, Math.round(w));
    lastH = Math.max(1, Math.round(h));
    const nativeDpr = Math.min(window.devicePixelRatio || 1, activeCfg.dprCap);
    let eff = nativeDpr;
    if (isMobileGpu && activeCfg.id === 'Fast') {
      const rawPx = lastW * lastH * eff * eff;
      if (rawPx > 760_000) {
        eff = Math.sqrt(760_000 / Math.max(1, lastW * lastH));
      }
    }
    const minFloor = resScale >= 0.99 ? Math.min(nativeDpr, 1.0) : isMobileGpu ? 0.68 : 0.72;
    currentDpr = Math.max(minFloor, Number((eff * resScale).toFixed(3)));
    renderer.setPixelRatio(currentDpr);
    renderer.setSize(lastW, lastH, false);
  };

  syncSize(lastW, lastH);

  return {
    renderer,
    isMobileGpu,
    maxAnisotropy: isMobileGpu
      ? Math.min(4, renderer.capabilities.getMaxAnisotropy())
      : Math.min(8, renderer.capabilities.getMaxAnisotropy()),
    getPixelRatio: () => currentDpr,
    setResolutionScale(scale: number) {
      const minClamp = isMobileGpu ? 0.68 : 0.72;
      const clamped = Math.max(minClamp, Math.min(1.0, scale));
      if (Math.abs(clamped - resScale) < 0.01) return;
      resScale = clamped;
      syncSize(lastW, lastH);
    },
    resize: syncSize,
    applyPreset(preset: GraphicsPreset): PresetConfig {
      activeCfg = PRESET_CONFIGS[preset];
      renderer.shadowMap.enabled = activeCfg.flashlightShadows || activeCfg.overheadShadows;
      syncSize(canvas.clientWidth || window.innerWidth, canvas.clientHeight || window.innerHeight);
      return activeCfg;
    },
    render(scene: THREE.Scene, camera: THREE.Camera) {
      renderer.render(scene, camera);
    },
  };
}
