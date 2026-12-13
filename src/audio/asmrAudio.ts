import * as THREE from 'three';

/**
 * ASMR Tactical Horror Audio Engine (Web Audio HRTF / equalpower mobile fallback).
 * Real recorded samples for gunfire, footsteps, zombie rasps, bottle shatters,
 * reloads, rain & thunder + synthesized tactile foley + 3-stem dynamic tension drone.
 * Zero robotic Web Speech TTS.
 */
export class AsmrAudioEngine {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private sfxGain: GainNode | null = null;
  private ambienceGain: GainNode | null = null;

  private tensionSubOsc: OscillatorNode | null = null;
  private tensionPulseOsc: OscillatorNode | null = null;
  private tensionSubGain: GainNode | null = null;
  private tensionPulseGain: GainNode | null = null;
  private currentTension = 0;

  private readonly buffers = new Map<string, AudioBuffer>();
  private readonly pools = new Map<string, AudioBuffer[]>();
  private readonly lastPoolIdx = new Map<string, number>();

  private rainStarted = false;
  private samplesLoaded = false;
  private masterVol = 0.88;
  private sfxVol = 1.0;
  private ambVol = 0.9;
  private isMobile = false;

  private lastListenerMs = 0;
  private readonly tmpFwd = new THREE.Vector3();
  private readonly tmpUp = new THREE.Vector3();
  private readonly lastPos = new THREE.Vector3(1e6, 1e6, 1e6);
  private readonly lastFwd = new THREE.Vector3(0, 0, -1);

  setMobileMode(mobile: boolean): void {
    this.isMobile = mobile;
  }

  setVolumes(master: number, sfx: number, ambience: number): void {
    this.masterVol = master;
    this.sfxVol = sfx;
    this.ambVol = ambience;
    if (this.masterGain) this.masterGain.gain.value = master;
    if (this.sfxGain) this.sfxGain.gain.value = sfx;
    if (this.ambienceGain) this.ambienceGain.gain.value = ambience;
  }

  ensureRunning(): void {
    if (!this.ctx) {
      const Ctor = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      this.ctx = new Ctor();
      this.masterGain = this.ctx.createGain();
      this.masterGain.gain.value = this.masterVol;

      const comp = this.ctx.createDynamicsCompressor();
      comp.threshold.value = -14;
      comp.ratio.value = 4;

      this.sfxGain = this.ctx.createGain();
      this.sfxGain.gain.value = this.sfxVol;
      this.ambienceGain = this.ctx.createGain();
      this.ambienceGain.gain.value = this.ambVol;

      this.sfxGain.connect(comp);
      this.ambienceGain.connect(comp);
      comp.connect(this.masterGain);
      this.masterGain.connect(this.ctx.destination);

      // 3-stem procedural ASMR dread bed (low sub + tense pulse)
      const now = this.ctx.currentTime;
      this.tensionSubOsc = this.ctx.createOscillator();
      this.tensionSubOsc.type = 'sine';
      this.tensionSubOsc.frequency.setValueAtTime(44, now);
      this.tensionSubGain = this.ctx.createGain();
      this.tensionSubGain.gain.setValueAtTime(0.035, now);
      this.tensionSubOsc.connect(this.tensionSubGain).connect(this.ambienceGain);
      this.tensionSubOsc.start(now);

      this.tensionPulseOsc = this.ctx.createOscillator();
      this.tensionPulseOsc.type = 'triangle';
      this.tensionPulseOsc.frequency.setValueAtTime(88, now);
      const filter = this.ctx.createBiquadFilter();
      filter.type = 'lowpass';
      filter.frequency.setValueAtTime(220, now);
      this.tensionPulseGain = this.ctx.createGain();
      this.tensionPulseGain.gain.setValueAtTime(0.0, now);
      this.tensionPulseOsc.connect(filter).connect(this.tensionPulseGain).connect(this.ambienceGain);
      this.tensionPulseOsc.start(now);
    }

    if (this.ctx.state === 'suspended') {
      void this.ctx.resume();
    }
    if (!this.samplesLoaded) {
      this.samplesLoaded = true;
      void this.loadAllSamples();
    }
  }

  private async loadOne(key: string, url: string): Promise<void> {
    if (!this.ctx) return;
    try {
      const res = await fetch(url);
      if (!res.ok) return;
      const buf = await res.arrayBuffer();
      const dec = await this.ctx.decodeAudioData(buf);
      this.buffers.set(key, dec);
    } catch {
      // Missing optional clip degrades gracefully
    }
  }

  private async loadPool(poolKey: string, urls: string[]): Promise<void> {
    if (!this.ctx) return;
    const loaded: AudioBuffer[] = [];
    await Promise.all(
      urls.map(async (u) => {
        try {
          const res = await fetch(u);
          if (!res.ok) return;
          const ab = await res.arrayBuffer();
          loaded.push(await this.ctx!.decodeAudioData(ab));
        } catch {
          // Ignore single failed decode
        }
      })
    );
    if (loaded.length > 0) this.pools.set(poolKey, loaded);
  }

  private async loadAllSamples(): Promise<void> {
    await Promise.all([
      this.loadPool('m4', [
        '/assets/audio/modern/m4a1_shot_1.ogg',
        '/assets/audio/modern/m4a1_shot_2.ogg',
        '/assets/audio/modern/m4a1_shot_3.ogg',
      ]),
      this.loadPool('pm', [
        '/assets/audio/modern/makarov_shot_1.ogg',
        '/assets/audio/modern/makarov_shot_2.ogg',
        '/assets/audio/modern/makarov_shot_3.ogg',
      ]),
      this.loadPool('shotgun', [
        '/assets/audio/modern/shotgun_shot_1.ogg',
        '/assets/audio/modern/shotgun_shot_2.ogg',
        '/assets/audio/modern/shotgun_shot_3.ogg',
      ]),
      this.loadPool('exp', [
        '/assets/audio/modern/explosion_1.ogg',
        '/assets/audio/modern/explosion_2.ogg',
        '/assets/audio/modern/explosion_3.ogg',
      ]),
      this.loadPool('stone', [
        '/assets/audio/sfx/Fantozzi-StoneR1.ogg',
        '/assets/audio/sfx/Fantozzi-StoneR2.ogg',
        '/assets/audio/sfx/Fantozzi-StoneR3.ogg',
        '/assets/audio/sfx/Fantozzi-StoneL1.ogg',
      ]),
      this.loadPool('sand', [
        '/assets/audio/sfx/Fantozzi-SandR1.ogg',
        '/assets/audio/sfx/Fantozzi-SandR2.ogg',
        '/assets/audio/sfx/Fantozzi-SandL1.ogg',
      ]),
      this.loadPool('groan', [
        '/assets/audio/sfx/zombie_groan_1.ogg',
        '/assets/audio/sfx/zombie_groan_2.ogg',
        '/assets/audio/sfx/zombie_groan_3.ogg',
        '/assets/audio/sfx/zombie_groan_4.ogg',
      ]),
      this.loadPool('zAtk', [
        '/assets/audio/sfx/zombie_attack_1.ogg',
        '/assets/audio/sfx/zombie_attack_2.ogg',
        '/assets/audio/sfx/zombie_attack_3.ogg',
      ]),
      this.loadPool('zPain', [
        '/assets/audio/sfx/zombie_pain_1.ogg',
        '/assets/audio/sfx/zombie_pain_2.ogg',
      ]),
      this.loadPool('flesh', [
        '/assets/audio/sfx/flesh_hit_1.ogg',
        '/assets/audio/sfx/flesh_hit_2.ogg',
      ]),
      this.loadPool('hurt', [
        '/assets/audio/sfx/player_hurt_1.ogg',
        '/assets/audio/sfx/player_hurt_2.ogg',
      ]),
      this.loadPool('reload', [
        '/assets/audio/modern/reload_mag_1.ogg',
        '/assets/audio/modern/reload_mag_2.ogg',
      ]),
      this.loadOne('dryfire', '/assets/audio/modern/dryfire.ogg'),
      this.loadOne('switch', '/assets/audio/modern/weapon_switch.ogg'),
      this.loadOne('pump', '/assets/audio/sfx/shotgun_pump.ogg'),
      this.loadOne('rain', '/assets/audio/modern/rain_loop.ogg'),
    ]);

    if (!this.rainStarted && this.buffers.has('rain') && this.ctx && this.ambienceGain) {
      this.rainStarted = true;
      const src = this.ctx.createBufferSource();
      src.buffer = this.buffers.get('rain')!;
      src.loop = true;
      const g = this.ctx.createGain();
      g.gain.value = 0.24;
      src.connect(g).connect(this.ambienceGain);
      src.start();
    }
  }

  private pickFromPool(key: string): AudioBuffer | null {
    const arr = this.pools.get(key);
    if (!arr || arr.length === 0) return null;
    if (arr.length === 1) return arr[0];
    const prev = this.lastPoolIdx.get(key) ?? -1;
    let idx = Math.floor(Math.random() * arr.length);
    if (idx === prev) idx = (idx + 1) % arr.length;
    this.lastPoolIdx.set(key, idx);
    return arr[idx];
  }

  private playBuffer(
    buf: AudioBuffer | null | undefined,
    volume: number,
    rateJitter = 0.05,
    x?: number,
    y?: number,
    z?: number
  ): void {
    if (!this.ctx || !this.sfxGain || !buf) return;
    const src = this.ctx.createBufferSource();
    src.buffer = buf;
    src.playbackRate.value = 1 + (Math.random() - 0.5) * 2 * rateJitter;
    const g = this.ctx.createGain();
    g.gain.value = volume;
    src.connect(g);

    if (typeof x === 'number' && typeof y === 'number' && typeof z === 'number') {
      const p = this.ctx.createPanner();
      p.panningModel = this.isMobile ? 'equalpower' : 'HRTF';
      p.distanceModel = 'inverse';
      p.refDistance = 1.6;
      p.maxDistance = 38;
      p.rolloffFactor = 1.35;
      p.positionX.value = x;
      p.positionY.value = y;
      p.positionZ.value = z;
      g.connect(p).connect(this.sfxGain);
    } else {
      g.connect(this.sfxGain);
    }
    src.start();
  }

  updateListener(camera: THREE.Camera): void {
    if (!this.ctx) return;
    const nowMs = performance.now();
    if (nowMs - this.lastListenerMs < 33) return;
    this.tmpFwd.set(0, 0, -1).applyQuaternion(camera.quaternion);
    if (
      this.lastListenerMs > 0 &&
      this.lastPos.distanceToSquared(camera.position) < 0.0001 &&
      this.lastFwd.dot(this.tmpFwd) > 0.9997
    ) {
      this.lastListenerMs = nowMs;
      return;
    }
    this.lastListenerMs = nowMs;
    this.lastPos.copy(camera.position);
    this.lastFwd.copy(this.tmpFwd);

    const l = this.ctx.listener;
    this.tmpUp.set(0, 1, 0).applyQuaternion(camera.quaternion);
    const t = this.ctx.currentTime;
    if (l.positionX) {
      l.positionX.setValueAtTime(camera.position.x, t);
      l.positionY.setValueAtTime(camera.position.y, t);
      l.positionZ.setValueAtTime(camera.position.z, t);
      l.forwardX.setValueAtTime(this.tmpFwd.x, t);
      l.forwardY.setValueAtTime(this.tmpFwd.y, t);
      l.forwardZ.setValueAtTime(this.tmpFwd.z, t);
      l.upX.setValueAtTime(this.tmpUp.x, t);
      l.upY.setValueAtTime(this.tmpUp.y, t);
      l.upZ.setValueAtTime(this.tmpUp.z, t);
    }
  }

  updateTension(suspicion: number, chasing: boolean, dt: number): void {
    if (!this.ctx || !this.tensionSubGain || !this.tensionPulseGain) return;
    const target = chasing ? 1.0 : Math.min(0.65, suspicion * 0.7);
    this.currentTension += (target - this.currentTension) * Math.min(1, dt * 1.8);
    const t = this.ctx.currentTime;
    this.tensionSubGain.gain.setTargetAtTime(0.03 + this.currentTension * 0.075, t, 0.25);
    this.tensionPulseGain.gain.setTargetAtTime(this.currentTension * 0.06, t, 0.25);
  }

  playShot(weaponKind: number, x?: number, y?: number, z?: number): void {
    if (weaponKind === 3) {
      this.playTick(240, 0.07, 0.14);
      return;
    }
    const key = weaponKind === 0 ? 'pm' : weaponKind === 1 ? 'shotgun' : 'm4';
    this.playBuffer(this.pickFromPool(key), x === undefined ? 0.55 : 0.72, 0.04, x, y, z);
    if (weaponKind === 1) {
      window.setTimeout(() => {
        this.playBuffer(this.buffers.get('pump'), 0.42, 0.03, x, y, z);
      }, 240);
    }
  }

  playDryFire(): void {
    this.playBuffer(this.buffers.get('dryfire'), 0.45, 0.04);
  }

  playReload(): void {
    this.playBuffer(this.pickFromPool('reload'), 0.46, 0.04);
  }

  playSwitch(): void {
    this.playBuffer(this.buffers.get('switch'), 0.36, 0.04);
  }

  playFootstep(crouched: boolean, outdoor: boolean): void {
    const vol = crouched ? 0.09 : 0.24;
    this.playBuffer(this.pickFromPool(outdoor ? 'sand' : 'stone'), vol, 0.07);
  }

  playZombieGroan(x: number, y: number, z: number): void {
    this.playBuffer(this.pickFromPool('groan'), 0.52, 0.08, x, y, z);
  }

  playZombieAttack(x: number, y: number, z: number): void {
    this.playBuffer(this.pickFromPool('zAtk'), 0.66, 0.06, x, y, z);
  }

  playZombieHit(x: number, y: number, z: number): void {
    this.playBuffer(this.pickFromPool('flesh'), 0.48, 0.06, x, y, z);
    this.playBuffer(this.pickFromPool('zPain'), 0.42, 0.07, x, y, z);
  }

  playPlayerHurt(): void {
    this.playBuffer(this.pickFromPool('hurt'), 0.62, 0.05);
  }

  playExplosion(x: number, y: number, z: number): void {
    this.playBuffer(this.pickFromPool('exp'), 0.9, 0.06, x, y, z);
  }

  /** Crisp metallic flashlight toggle click & bottle glass shatter ASMR cue. */
  playFlashlightClick(): void {
    this.playTick(1850, 0.025, 0.16);
  }

  playMedkitHiss(): void {
    this.playTick(920, 0.18, 0.12);
  }

  playBottleShatter(x: number, y: number, z: number): void {
    if (!this.ctx || !this.sfxGain) return;
    const len = Math.floor(this.ctx.sampleRate * 0.22);
    const buf = this.ctx.createBuffer(1, len, this.ctx.sampleRate);
    const data = buf.getChannelData(0);
    for (let i = 0; i < len; i++) {
      const env = Math.pow(1 - i / len, 2.2);
      data[i] = (Math.random() * 2 - 1) * env;
    }
    const src = this.ctx.createBufferSource();
    src.buffer = buf;
    const hp = this.ctx.createBiquadFilter();
    hp.type = 'highpass';
    hp.frequency.value = 2600;
    const g = this.ctx.createGain();
    g.gain.value = 0.65;
    src.connect(hp).connect(g);

    const p = this.ctx.createPanner();
    p.panningModel = this.isMobile ? 'equalpower' : 'HRTF';
    p.refDistance = 2.0;
    p.maxDistance = 35;
    p.positionX.value = x;
    p.positionY.value = y;
    p.positionZ.value = z;
    g.connect(p).connect(this.sfxGain);
    src.start();
  }

  playPing(): void {
    this.playTick(1320, 0.09, 0.18);
  }

  private playTick(freq: number, durSec: number, vol: number): void {
    if (!this.ctx || !this.sfxGain) return;
    const t = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(freq, t);
    osc.frequency.exponentialRampToValueAtTime(freq * 0.45, t + durSec);
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(vol, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + durSec);
    osc.connect(g).connect(this.sfxGain);
    osc.start(t);
    osc.stop(t + durSec);
  }
}
