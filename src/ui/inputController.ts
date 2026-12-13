import type { WeaponId } from '../core/weapons.ts';

export interface InputCallbacks {
  onFire(): void;
  onReload(): void;
  onInteract(): void;
  onBottle(): void;
  onMedkit(): void;
  onMelee(): void;
  onPing(): void;
  onFlashlight(): void;
  onToggleInventory(): void;
  onSwitchWeapon(kind: WeaponId): void;
  onLockChange(locked: boolean): void;
}

export interface FrameInputState {
  forward: number;
  strafe: number;
  sprint: boolean;
  crouch: boolean;
  jump: boolean;
  ads: boolean;
  dyaw: number;
  dpitch: number;
}

export class InputController {
  private readonly keys = new Set<string>();
  private locked = false;
  private virtualLocked = false;
  private accumDx = 0;
  private accumDy = 0;
  private lmbDown = false;
  private rmbDown = false;
  private crouchOn = false;
  private jumpQueued = false;

  private touchForward = 0;
  private touchStrafe = 0;
  private touchSprint = false;
  private touchAds = false;
  private touchFire = false;

  private sens = 0.0021;
  private adsMult = 0.65;

  constructor(
    private readonly canvas: HTMLCanvasElement,
    private readonly cb: InputCallbacks
  ) {
    window.addEventListener('keydown', (e) => {
      if (e.code === 'Tab') {
        if (this.isActive()) {
          e.preventDefault();
          this.cb.onToggleInventory();
        }
        return;
      }
      if (!this.isActive()) return;
      this.keys.add(e.code);

      if (e.repeat) return;
      if (e.code === 'KeyR') this.cb.onReload();
      else if (e.code === 'KeyE') this.cb.onInteract();
      else if (e.code === 'KeyQ') this.cb.onBottle();
      else if (e.code === 'KeyH') this.cb.onMedkit();
      else if (e.code === 'KeyV') this.cb.onMelee();
      else if (e.code === 'KeyZ') this.cb.onPing();
      else if (e.code === 'KeyF') this.cb.onFlashlight();
      else if (e.code === 'KeyC' || e.code === 'ControlLeft') this.crouchOn = !this.crouchOn;
      else if (e.code === 'Space') this.jumpQueued = true;
      else if (e.code === 'Digit1') this.cb.onSwitchWeapon(0);
      else if (e.code === 'Digit2') this.cb.onSwitchWeapon(1);
      else if (e.code === 'Digit3') this.cb.onSwitchWeapon(2);
      else if (e.code === 'Digit4') this.cb.onSwitchWeapon(3);
    });

    window.addEventListener('keyup', (e) => {
      this.keys.delete(e.code);
    });

    window.addEventListener('blur', () => {
      this.keys.clear();
      this.lmbDown = false;
      this.rmbDown = false;
    });

    canvas.addEventListener('mousedown', (e) => {
      if (!this.locked) return;
      if (e.button === 0) {
        this.lmbDown = true;
        this.cb.onFire();
      } else if (e.button === 2) {
        this.rmbDown = true;
      }
    });
    window.addEventListener('mouseup', (e) => {
      if (e.button === 0) this.lmbDown = false;
      if (e.button === 2) this.rmbDown = false;
    });
    canvas.addEventListener('contextmenu', (e) => e.preventDefault());

    window.addEventListener('mousemove', (e) => {
      if (!this.locked) return;
      this.accumDx += e.movementX || 0;
      this.accumDy += e.movementY || 0;
    });

    document.addEventListener('pointerlockchange', () => {
      this.locked = document.pointerLockElement === this.canvas;
      if (!this.locked) {
        this.keys.clear();
        this.lmbDown = false;
        this.rmbDown = false;
      }
      this.cb.onLockChange(this.locked);
    });
  }

  requestLock(): void {
    try {
      this.canvas.requestPointerLock();
    } catch {
      // Ignore on mobile
    }
  }

  releaseLock(): void {
    if (document.pointerLockElement) document.exitPointerLock();
  }

  setVirtualLocked(v: boolean): void {
    this.virtualLocked = v;
  }

  isActive(): boolean {
    return this.locked || this.virtualLocked;
  }

  isLocked(): boolean {
    return this.locked;
  }

  setSensitivity(mult: number, adsMult: number): void {
    this.sens = 0.0021 * Math.max(0.2, mult);
    this.adsMult = adsMult;
  }

  isTriggerHeld(): boolean {
    return this.lmbDown || this.touchFire;
  }

  isCrouching(): boolean {
    return this.crouchOn;
  }

  toggleCrouch(): void {
    this.crouchOn = !this.crouchOn;
  }

  toggleTouchAds(): void {
    this.touchAds = !this.touchAds;
  }

  isTouchAds(): boolean {
    return this.touchAds;
  }

  setTouchMove(fwd: number, str: number, sprint: boolean): void {
    this.touchForward = fwd;
    this.touchStrafe = str;
    this.touchSprint = sprint;
  }

  addTouchLook(dx: number, dy: number): void {
    this.accumDx += dx;
    this.accumDy += dy;
  }

  setTouchFire(down: boolean): void {
    this.touchFire = down;
    if (down) this.cb.onFire();
  }

  resetTouch(): void {
    this.touchForward = 0;
    this.touchStrafe = 0;
    this.touchSprint = false;
    this.touchAds = false;
    this.touchFire = false;
  }

  consumeFrame(): FrameInputState {
    const f =
      (this.keys.has('KeyW') || this.keys.has('ArrowUp') ? 1 : 0) -
      (this.keys.has('KeyS') || this.keys.has('ArrowDown') ? 1 : 0) +
      this.touchForward;
    const s =
      (this.keys.has('KeyD') || this.keys.has('ArrowRight') ? 1 : 0) -
      (this.keys.has('KeyA') || this.keys.has('ArrowLeft') ? 1 : 0) +
      this.touchStrafe;
    const ads = this.rmbDown || this.touchAds;
    const rate = this.sens * (ads ? this.adsMult : 1.0);
    const dyaw = -this.accumDx * rate;
    const dpitch = -this.accumDy * rate;
    this.accumDx = 0;
    this.accumDy = 0;
    const jmp = this.jumpQueued;
    this.jumpQueued = false;

    return {
      forward: Math.max(-1, Math.min(1, f)),
      strafe: Math.max(-1, Math.min(1, s)),
      sprint: this.keys.has('ShiftLeft') || this.keys.has('ShiftRight') || this.touchSprint,
      crouch: this.crouchOn,
      jump: jmp,
      ads,
      dyaw,
      dpitch,
    };
  }
}
