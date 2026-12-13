export type WeaponId = 0 | 1 | 2 | 3; // 0 = Makarov PM, 1 = Model 12 Shotgun, 2 = M4A1 Carbine, 3 = Crowbar

export interface WeaponSpec {
  id: WeaponId;
  name: string;
  shortName: string;
  slotLabel: string;
  magSize: number;
  startReserve: number;
  fireIntervalSec: number;
  reloadSec: number;
  pellets: number;
  baseDamage: number;
  headMult: number;
  legMult: number;
  hipSpreadRad: number;
  adsSpreadRad: number;
  alertRadius: number;
  range: number;
  recoilPitch: number;
  recoilYaw: number;
  auto: boolean;
  isMelee: boolean;
}

export const WEAPON_SPECS: Record<WeaponId, WeaponSpec> = {
  0: {
    id: 0,
    name: 'MAKAROV 9x18 PM',
    shortName: 'PM 9x18',
    slotLabel: '1',
    magSize: 8,
    startReserve: 24,
    fireIntervalSec: 0.24,
    reloadSec: 1.45,
    pellets: 1,
    baseDamage: 34,
    headMult: 2.1, // 71.4 dmg -> never 1-shots healthy infected (min HP 105)
    legMult: 0.85,
    hipSpreadRad: 0.014,
    adsSpreadRad: 0.0025,
    alertRadius: 14.0,
    range: 46,
    recoilPitch: 0.032,
    recoilYaw: 0.011,
    auto: false,
    isMelee: false,
  },
  1: {
    id: 1,
    name: 'MODEL 12 12G',
    shortName: '12G PUMP',
    slotLabel: '2',
    magSize: 6,
    startReserve: 12,
    fireIntervalSec: 0.78,
    reloadSec: 2.05,
    pellets: 8,
    baseDamage: 12, // 8 * 12 = 96 torso max -> 1-2 close blasts; head capped below 1-hit at mid range
    headMult: 1.35,
    legMult: 0.9,
    hipSpreadRad: 0.068,
    adsSpreadRad: 0.044,
    alertRadius: 25.0,
    range: 26,
    recoilPitch: 0.072,
    recoilYaw: 0.022,
    auto: false,
    isMelee: false,
  },
  2: {
    id: 2,
    name: 'M4A1 5.56mm',
    shortName: 'M4A1',
    slotLabel: '3',
    magSize: 30,
    startReserve: 60,
    fireIntervalSec: 0.115,
    reloadSec: 1.95,
    pellets: 1,
    baseDamage: 30,
    headMult: 2.0, // 60 dmg -> 2 headshots on healthy Shambler
    legMult: 0.85,
    hipSpreadRad: 0.019,
    adsSpreadRad: 0.002,
    alertRadius: 21.0,
    range: 65,
    recoilPitch: 0.024,
    recoilYaw: 0.013,
    auto: true,
    isMelee: false,
  },
  3: {
    id: 3,
    name: 'STEEL CROWBAR',
    shortName: 'CROWBAR',
    slotLabel: '4',
    magSize: 0,
    startReserve: 0,
    fireIntervalSec: 0.56,
    reloadSec: 0,
    pellets: 1,
    baseDamage: 42,
    headMult: 1.45,
    legMult: 1.0,
    hipSpreadRad: 0,
    adsSpreadRad: 0,
    alertRadius: 2.4, // Silent close-quarters strike!
    range: 2.35,
    recoilPitch: 0.02,
    recoilYaw: 0.03,
    auto: false,
    isMelee: true,
  },
};

export interface PlayerArsenalState {
  unlocked: [boolean, boolean, boolean, boolean];
  mag: [number, number, number, number];
  reserve: [number, number, number, number];
  medkits: number;
  bottles: number;
}

export function createInitialArsenal(): PlayerArsenalState {
  return {
    unlocked: [true, false, false, true],
    mag: [WEAPON_SPECS[0].magSize, WEAPON_SPECS[1].magSize, WEAPON_SPECS[2].magSize, 0],
    reserve: [WEAPON_SPECS[0].startReserve, WEAPON_SPECS[1].startReserve, WEAPON_SPECS[2].startReserve, 0],
    medkits: 2,
    bottles: 3,
  };
}
