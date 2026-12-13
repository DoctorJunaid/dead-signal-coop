import * as THREE from 'three';

const VERT = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = vec4(position.xy, 0.0, 1.0);
  }
`;

const FRAG = /* glsl */ `
  uniform sampler2D tDiffuse;
  uniform float uTime;
  uniform float uDamageFlash;
  uniform float uLowHp;
  uniform float uStealthDim;
  uniform float uDistortion;
  uniform float uGrain;
  uniform float uAspect;
  uniform vec2 uTexelSize;
  varying vec2 vUv;

  float hash12(vec2 p) {
    vec3 p3 = fract(vec3(p.xyx) * 0.1031);
    p3 += dot(p3, p3.yzx + 33.33);
    return fract((p3.x + p3.y) * p3.z);
  }

  vec3 acesFilm(vec3 x) {
    float a = 2.51;
    float b = 0.03;
    float c = 2.43;
    float d = 0.59;
    float e = 0.14;
    return clamp((x * (a * x + b)) / (x * (c * x + d) + e), 0.0, 1.0);
  }

  void main() {
    vec2 centered = vUv * 2.0 - 1.0;
    vec2 aspectCentered = vec2(centered.x * uAspect, centered.y);
    float r2 = dot(aspectCentered, aspectCentered);

    float barrel = 1.0 + (0.026 * uDistortion) * r2;
    vec2 warpedUv = clamp((centered * barrel) * 0.5 + 0.5, 0.001, 0.999);

    vec3 hdr = texture2D(tDiffuse, warpedUv).rgb;
    vec3 nTap = texture2D(tDiffuse, clamp(warpedUv + vec2(0.0, uTexelSize.y), 0.001, 0.999)).rgb;
    vec3 sTap = texture2D(tDiffuse, clamp(warpedUv - vec2(0.0, uTexelSize.y), 0.001, 0.999)).rgb;
    vec3 eTap = texture2D(tDiffuse, clamp(warpedUv + vec2(uTexelSize.x, 0.0), 0.001, 0.999)).rgb;
    vec3 wTap = texture2D(tDiffuse, clamp(warpedUv - vec2(uTexelSize.x, 0.0), 0.001, 0.999)).rgb;
    vec3 avgNbr = (nTap + sTap + eTap + wTap) * 0.25;
    vec3 detail = clamp(hdr - avgNbr, vec3(-0.2), vec3(0.2));
    hdr = max(vec3(0.0), hdr + detail * 0.44);

    // Subtle bloom from existing CAS neighbor taps
    vec3 lumaW = vec3(0.2126, 0.7152, 0.0722);
    vec3 bloom = hdr * max(0.0, dot(hdr, lumaW) - 0.95)
               + avgNbr * max(0.0, dot(avgNbr, lumaW) - 0.95) * 4.0;
    hdr += bloom * 0.032;

    vec3 mapped = acesFilm(hdr * 1.18);
    mapped = pow(max(mapped, vec3(0.0)), vec3(1.0 / 2.2));
    float luma = dot(mapped, vec3(0.299, 0.587, 0.114));

    // Noir horror color grade (cool midnight shadows + warm tungsten highlights)
    vec3 graded = mix(mapped * vec3(0.91, 0.96, 1.05), mapped * vec3(1.05, 0.98, 0.89), smoothstep(0.16, 0.72, luma));
    mapped = mix(mapped, graded, 0.48);

    float desat = clamp(0.12 + uLowHp * 0.45, 0.0, 0.65);
    mapped = mix(mapped, vec3(luma), desat);

    float vig = smoothstep(1.85 - uStealthDim * 0.35, 0.42, r2);
    mapped *= mix(0.72 - uLowHp * 0.22 - uStealthDim * 0.12, 1.0, vig);

    float pulse = uLowHp * (0.26 + 0.16 * sin(uTime * 8.0));
    float dmgEdge = smoothstep(0.32, 1.32, r2) * max(uDamageFlash, pulse);
    mapped = mix(mapped, vec3(0.64, 0.03, 0.03), clamp(dmgEdge * 0.75, 0.0, 0.82));

    float grain = (hash12(gl_FragCoord.xy + fract(uTime * 19.37) * 512.0) - 0.5) * 0.022 * uGrain;
    gl_FragColor = vec4(clamp(mapped + grain, 0.0, 1.0), 1.0);
  }
`;

export class PostFxPipeline {
  private readonly target: THREE.WebGLRenderTarget;
  private readonly scene = new THREE.Scene();
  private readonly cam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  private readonly mat: THREE.ShaderMaterial;
  private readonly sizeBuf = new THREE.Vector2();

  constructor(private readonly renderer: THREE.WebGLRenderer, isMobileGpu: boolean) {
    renderer.getDrawingBufferSize(this.sizeBuf);
    const pw = Math.max(1, this.sizeBuf.x);
    const ph = Math.max(1, this.sizeBuf.y);

    this.target = new THREE.WebGLRenderTarget(pw, ph, {
      type: THREE.HalfFloatType,
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
      depthBuffer: true,
      samples: isMobileGpu ? 0 : renderer.capabilities.isWebGL2 ? 2 : 0,
    });

    this.mat = new THREE.ShaderMaterial({
      vertexShader: VERT,
      fragmentShader: FRAG,
      depthTest: false,
      depthWrite: false,
      uniforms: {
        tDiffuse: { value: this.target.texture },
        uTime: { value: 0 },
        uDamageFlash: { value: 0 },
        uLowHp: { value: 0 },
        uStealthDim: { value: 0 },
        uDistortion: { value: 0.45 },
        uGrain: { value: isMobileGpu ? 0 : 0.8 },
        uAspect: { value: window.innerWidth / Math.max(1, window.innerHeight) },
        uTexelSize: { value: new THREE.Vector2(1 / pw, 1 / ph) },
      },
    });
    const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), this.mat);
    quad.frustumCulled = false;
    this.scene.add(quad);
  }

  resize(width: number, height: number, dpr: number): void {
    this.renderer.getDrawingBufferSize(this.sizeBuf);
    const pw = Math.max(1, this.sizeBuf.x || Math.floor(width * dpr));
    const ph = Math.max(1, this.sizeBuf.y || Math.floor(height * dpr));
    this.target.setSize(pw, ph);
    this.mat.uniforms.uAspect.value = width / Math.max(1, height);
    (this.mat.uniforms.uTexelSize.value as THREE.Vector2).set(1 / pw, 1 / ph);
  }

  render(
    worldScene: THREE.Scene,
    worldCam: THREE.Camera,
    elapsed: number,
    damageFlash: number,
    lowHp: number,
    stealthDim: number,
    distortion: number
  ): void {
    const prevTm = this.renderer.toneMapping;
    const prevCs = this.renderer.outputColorSpace;

    this.renderer.toneMapping = THREE.NoToneMapping;
    this.renderer.outputColorSpace = THREE.LinearSRGBColorSpace;
    this.renderer.setRenderTarget(this.target);
    this.renderer.clear();
    this.renderer.render(worldScene, worldCam);

    this.mat.uniforms.uTime.value = elapsed;
    this.mat.uniforms.uDamageFlash.value = damageFlash;
    this.mat.uniforms.uLowHp.value = lowHp;
    this.mat.uniforms.uStealthDim.value = stealthDim;
    this.mat.uniforms.uDistortion.value = distortion;

    this.renderer.setRenderTarget(null);
    this.renderer.render(this.scene, this.cam);

    this.renderer.toneMapping = prevTm;
    this.renderer.outputColorSpace = prevCs;
  }
}
