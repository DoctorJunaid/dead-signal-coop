import { joinRoom, type Room } from 'trystero';
import type { HitZone, ZombieActor } from '../ai/zombieStealthAi.ts';

export type PeerPosePayload = {
  name: string;
  x: number;
  y: number;
  z: number;
  yaw: number;
  pitch: number;
  speed: number;
  crouch: number;
  lamp: boolean;
  weapon: number;
  hp: number;
  downed: boolean;
};

export type RemotePeerState = PeerPosePayload & {
  peerId: string;
  lastSeenMs: number;
};

export type WorldSyncPayload = {
  act: number;
  breakers: [boolean, boolean, boolean];
  gateOpen: boolean;
  morgueOpen: boolean;
  extracted: boolean;
  checkpointAct: number;
  lootedIds: string[];
  /** Compact tuple per zombie: [id, x, z, yaw, state, hp, crippled(0/1), windup, flinch] */
  zombies: Array<[number, number, number, number, number, number, number, number, number]>;
};

export type NetEventPayload =
  | { kind: 'shot'; x: number; y: number; z: number; tx: number; ty: number; tz: number; weapon: number }
  | { kind: 'zombieHit'; botId: number; damage: number; zone: HitZone; ax: number; az: number }
  | { kind: 'bottle'; ox: number; oy: number; oz: number; dx: number; dy: number; dz: number }
  | { kind: 'interact'; targetId: string }
  | { kind: 'barrel'; index: number; x: number; z: number }
  | { kind: 'revive'; targetPeerId: string }
  | { kind: 'ping'; x: number; y: number; z: number; label: string }
  | { kind: 'hurt'; targetPeerId: string; damage: number; fromX: number; fromZ: number }
  | { kind: 'restartCheckpoint'; act: number };

export function electAuthoritativeHost(localId: string, remotePeerIds: readonly string[]): string {
  let host = localId;
  for (let i = 0; i < remotePeerIds.length; i++) {
    if (remotePeerIds[i] < host) host = remotePeerIds[i];
  }
  return host;
}

export function generateRoomCode(): string {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let out = 'WRD-';
  for (let i = 0; i < 4; i++) {
    out += chars[Math.floor(Math.random() * chars.length)];
  }
  return out;
}

export function packZombiesForSync(zombies: readonly ZombieActor[]): WorldSyncPayload['zombies'] {
  return zombies.map((b) => [
    b.id,
    Number(b.x.toFixed(2)),
    Number(b.z.toFixed(2)),
    Number(b.yaw.toFixed(2)),
    b.state,
    Math.round(b.hp),
    b.crippled ? 1 : 0,
    Number(b.attackWindup.toFixed(2)),
    Number(b.flinchTimer.toFixed(2)),
  ]);
}

function makeFallbackPeerId(): string {
  return `p-${Math.random().toString(36).slice(2, 10)}`;
}

export class CoopNetClient {
  localPeerId: string = makeFallbackPeerId();
  roomCode = '';
  connected = false;
  readonly peers = new Map<string, RemotePeerState>();

  private room: Room | null = null;
  private sendPoseFn: ((p: PeerPosePayload) => void) | null = null;
  private sendWorldFn: ((w: WorldSyncPayload) => void) | null = null;
  private sendEventFn: ((e: NetEventPayload) => void) | null = null;

  private lastPoseSentMs = 0;
  private lastWorldSentMs = 0;

  onWorldSync?: (payload: WorldSyncPayload, fromPeerId: string) => void;
  onEvent?: (ev: NetEventPayload, fromPeerId: string) => void;
  onPeersChanged?: () => void;

  isHost(): boolean {
    if (!this.connected || this.peers.size === 0) return true;
    const host = electAuthoritativeHost(this.localPeerId, Array.from(this.peers.keys()));
    return host === this.localPeerId;
  }

  getHostPeerId(): string {
    if (!this.connected || this.peers.size === 0) return this.localPeerId;
    return electAuthoritativeHost(this.localPeerId, Array.from(this.peers.keys()));
  }

  join(roomCode: string): void {
    this.leave();
    const clean = roomCode.trim().toUpperCase().replace(/[^A-Z0-9-]/g, '') || generateRoomCode();
    this.roomCode = clean;
    const room = joinRoom({ appId: 'dead-signal-coop-v1' }, clean);
    this.room = room;
    this.connected = true;

    void room.getSelf().then((self) => {
      if (this.room === room && self?.peerId) {
        this.localPeerId = self.peerId;
        this.onPeersChanged?.();
      }
    }).catch(() => {});

    const poseAction = room.makeAction<PeerPosePayload>('pose');
    const worldAction = room.makeAction<WorldSyncPayload>('world');
    const eventAction = room.makeAction<NetEventPayload>('event');
    this.sendPoseFn = (p) => void poseAction.send(p).catch(() => {});
    this.sendWorldFn = (w) => void worldAction.send(w).catch(() => {});
    this.sendEventFn = (e) => void eventAction.send(e).catch(() => {});

    room.onPeerJoin(() => {
      this.onPeersChanged?.();
    });
    room.onPeerLeave((ctx) => {
      this.peers.delete(ctx.peerId);
      this.onPeersChanged?.();
    });

    poseAction.onMessage((payload, ctx) => {
      const existed = this.peers.has(ctx.peerId);
      this.peers.set(ctx.peerId, {
        ...payload,
        peerId: ctx.peerId,
        lastSeenMs: performance.now(),
      });
      if (!existed) this.onPeersChanged?.();
    });

    worldAction.onMessage((payload, ctx) => {
      if (this.isHost()) return;
      this.onWorldSync?.(payload, ctx.peerId);
    });

    eventAction.onMessage((payload, ctx) => {
      this.onEvent?.(payload, ctx.peerId);
    });
    this.onPeersChanged?.();
  }

  leave(): void {
    if (this.room) {
      void this.room.leave().catch(() => {});
      this.room = null;
    }
    this.connected = false;
    this.roomCode = '';
    this.peers.clear();
    this.sendPoseFn = null;
    this.sendWorldFn = null;
    this.sendEventFn = null;
    this.onPeersChanged?.();
  }

  broadcastPose(pose: PeerPosePayload, nowMs: number): void {
    if (!this.connected || !this.sendPoseFn) return;
    if (nowMs - this.lastPoseSentMs < 50) return; // 20 Hz
    this.lastPoseSentMs = nowMs;
    this.sendPoseFn(pose);
  }

  broadcastWorld(payload: WorldSyncPayload, nowMs: number, force = false): void {
    if (!this.connected || !this.sendWorldFn || !this.isHost()) return;
    if (!force && nowMs - this.lastWorldSentMs < 66) return; // 15 Hz
    this.lastWorldSentMs = nowMs;
    this.sendWorldFn(payload);
  }

  emitEvent(ev: NetEventPayload): void {
    if (!this.connected || !this.sendEventFn) return;
    this.sendEventFn(ev);
  }
}
