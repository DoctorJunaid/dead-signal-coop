import type { WeaponId } from '../core/weapons.ts';
import type { InputController } from './inputController.ts';

export interface MobileCallbacks {
  onFire(): void;
  onReload(): void;
  onInteract(): void;
  onBottle(): void;
  onMedkit(): void;
  onMelee(): void;
  onFlashlight(): void;
  onPing(): void;
  onInventory(): void;
  onSwitchWeapon(kind: WeaponId): void;
  onPause(): void;
}

export class MobileTouchControls {
  private readonly root = document.getElementById('mobile-controls')!;
  private readonly movePad = document.getElementById('touch-move-pad')!;
  private readonly joyRing = document.getElementById('touch-joy-ring')!;
  private readonly joyKnob = document.getElementById('touch-joy-knob')!;
  private readonly lookPad = document.getElementById('touch-look-pad')!;
  private readonly useBtn = document.getElementById('mob-use-btn') as HTMLButtonElement;
  private readonly useLabel = document.getElementById('mob-use-label')!;
  private readonly medCnt = document.getElementById('mob-med-cnt')!;
  private readonly botCnt = document.getElementById('mob-bot-cnt')!;
  private readonly crouchBtn = document.getElementById('mob-crouch-btn') as HTMLButtonElement;
  private readonly adsBtn = document.getElementById('mob-ads-btn') as HTMLButtonElement;
  private readonly wBtns: HTMLButtonElement[];

  private joyId: number | null = null;
  private joyX = 0;
  private joyY = 0;
  private lookId: number | null = null;
  private lookX = 0;
  private lookY = 0;
  private fireId: number | null = null;
  private fireX = 0;
  private fireY = 0;

  constructor(private readonly input: InputController, private readonly cb: MobileCallbacks) {
    this.wBtns = Array.from(this.root.querySelectorAll<HTMLButtonElement>('.mob-wslot'));
    this.bindPads();
    this.bindButtons();
  }

  setEnabled(on: boolean): void {
    this.root.classList.toggle('hidden', !on);
    document.body.classList.toggle('touch-mode', on);
    if (!on) {
      this.joyId = null;
      this.lookId = null;
      this.fireId = null;
      this.input.resetTouch();
    }
  }

  sync(state: {
    weapon: WeaponId;
    unlocked: [boolean, boolean, boolean, boolean];
    medkits: number;
    bottles: number;
    interactPrompt: string;
    crouching: boolean;
  }): void {
    this.medCnt.textContent = String(state.medkits);
    this.botCnt.textContent = String(state.bottles);
    this.crouchBtn.classList.toggle('active', state.crouching);
    this.adsBtn.classList.toggle('active', this.input.isTouchAds());
    this.useBtn.classList.toggle('hidden', !state.interactPrompt);
    if (state.interactPrompt) this.useLabel.textContent = state.interactPrompt.slice(0, 26);
    this.wBtns.forEach((b) => {
      const k = Number(b.dataset.w) as WeaponId;
      b.classList.toggle('active', k === state.weapon);
      b.disabled = !state.unlocked[k];
    });
  }

  private bindPads(): void {
    const maxR = 40;
    this.movePad.addEventListener('pointerdown', (e) => {
      if (this.joyId !== null) return;
      this.joyId = e.pointerId;
      this.joyX = e.clientX;
      this.joyY = e.clientY;
      this.joyRing.style.left = `${e.clientX}px`;
      this.joyRing.style.top = `${e.clientY}px`;
      this.joyRing.classList.add('active');
    });
    this.lookPad.addEventListener('pointerdown', (e) => {
      if (this.lookId !== null) return;
      this.lookId = e.pointerId;
      this.lookX = e.clientX;
      this.lookY = e.clientY;
    });

    window.addEventListener('pointermove', (e) => {
      if (e.pointerId === this.joyId) {
        const dx = e.clientX - this.joyX;
        const dy = e.clientY - this.joyY;
        const dist = Math.min(maxR, Math.hypot(dx, dy));
        const ang = Math.atan2(dy, dx);
        const kx = Math.cos(ang) * dist;
        const ky = Math.sin(ang) * dist;
        this.joyKnob.style.transform = `translate(${kx}px, ${ky}px)`;
        const norm = dist / maxR;
        if (norm < 0.08) {
          this.input.setTouchMove(0, 0, false);
        } else {
          const fwd = -Math.sin(ang) * norm;
          const str = Math.cos(ang) * norm;
          this.input.setTouchMove(fwd, str, fwd > 0.8 && Math.abs(str) < 0.55);
        }
      } else if (e.pointerId === this.lookId) {
        this.input.addTouchLook((e.clientX - this.lookX) * 1.85, (e.clientY - this.lookY) * 1.45);
        this.lookX = e.clientX;
        this.lookY = e.clientY;
      } else if (e.pointerId === this.fireId) {
        this.input.addTouchLook((e.clientX - this.fireX) * 1.5, (e.clientY - this.fireY) * 1.2);
        this.fireX = e.clientX;
        this.fireY = e.clientY;
      }
    });

    const release = (e: PointerEvent) => {
      if (e.pointerId === this.joyId) {
        this.joyId = null;
        this.joyRing.classList.remove('active');
        this.joyKnob.style.transform = 'translate(0px, 0px)';
        this.input.setTouchMove(0, 0, false);
      } else if (e.pointerId === this.lookId) {
        this.lookId = null;
      } else if (e.pointerId === this.fireId) {
        this.fireId = null;
        this.input.setTouchFire(false);
      }
    };
    window.addEventListener('pointerup', release);
    window.addEventListener('pointercancel', release);
  }

  private bindButtons(): void {
    const fireBtn = document.getElementById('mob-fire-btn')!;
    fireBtn.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      this.fireId = e.pointerId;
      this.fireX = e.clientX;
      this.fireY = e.clientY;
      this.input.setTouchFire(true);
    });

    const onTap = (id: string, fn: () => void) => {
      document.getElementById(id)?.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        fn();
      });
    };
    onTap('mob-ads-btn', () => this.input.toggleTouchAds());
    onTap('mob-crouch-btn', () => this.input.toggleCrouch());
    onTap('mob-reload-btn', () => this.cb.onReload());
    onTap('mob-melee-btn', () => this.cb.onMelee());
    onTap('mob-med-btn', () => this.cb.onMedkit());
    onTap('mob-bot-btn', () => this.cb.onBottle());
    onTap('mob-lamp-btn', () => this.cb.onFlashlight());
    onTap('mob-ping-btn', () => this.cb.onPing());
    onTap('mob-bag-btn', () => this.cb.onInventory());
    onTap('mob-use-btn', () => this.cb.onInteract());
    onTap('mob-pause-btn', () => this.cb.onPause());

    this.wBtns.forEach((b) => {
      b.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        if (!b.disabled) this.cb.onSwitchWeapon(Number(b.dataset.w) as WeaponId);
      });
    });
  }
}
