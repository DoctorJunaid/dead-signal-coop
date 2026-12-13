# DEAD SIGNAL: CO-OP

**1–4 Player Serverless Co-op Survival Horror FPS** built on **Three.js**, **Rapier3D Physics (`@dimforge/rapier3d-compat`)**, and **Trystero Serverless WebRTC P2P**.

---

## Core Features
- **True 5-State Hide-and-Seek Stealth AI (`Patrol → Suspicious → Chase → Search LKP → De-Aggro`):**
  - Forward `110°` vision cone occluded by walls via Rapier3D raycasts.
  - Crouching (`C`) with your flashlight off (`F`) slashes detection range to ~4.8 m so sneaking, hiding in dark alcoves, and breaking line-of-sight actually shakes pursuers.
  - Thrown distraction bottles (`Q`) shatter on concrete to lure infected away from doorways.
  - Silent rear takedowns (`V` / `E`) on unaware shamblers & stalkers.
- **Serverless 1–4 Player Co-op (`trystero` WebRTC P2P):**
  - Shareable 6-character room codes & `?room=CODE` invite links — 100% static Vercel hosting with zero game servers.
  - Authoritative host migration, animated 3rd-person co-op teammates with live flashlight cones, 3D tactical pings (`Z`), and **Downed / Revive** squad mechanics.
- **4-Act Guided St. Jude Compound:**
  - *Act I:* Gatehouse Courtyard → Intake Unlock
  - *Act II:* East Isolation Ward (Stealth Wing) → Model 12 Shotgun & Circuit A
  - *Act III:* West Surgery & Hydrotherapy → M4A1 Carbine & Circuit B
  - *Act IV:* North Morgue → **The Warden** Boss & Extraction Gate
- **Checkpoints, Diegetic Survival UX & Mobile Auto-Fire:**
  - Instant `< 2 s` checkpoint respawn, `Tab` survival inventory, `H` quick medkit, and mobile floating dual-stick + **Auto-Fire**.

---

## Controls
| Action | PC | Mobile |
| :--- | :--- | :--- |
| Move | `W A S D` | Left Virtual Joystick |
| Look | Mouse | Right Touch Pad |
| Fire / Aim | `Left Click` / `Right Click` | Auto-Fire / Manual Fire + `ADS` |
| Stealth Crouch | `C` | `CROUCH` |
| Flashlight | `F` | `LAMP` |
| Throw Distraction Bottle | `Q` | `BOTTLE` |
| Quick Medkit | `H` | `MED` |
| Melee / Silent Takedown | `V` | `MELEE` |
| Interact / Breaker / Revive | `E` | `USE` |
| Co-op Tactical Ping | `Z` | `PING` |
| Survival Inventory & Lobby Info | `Tab` | `BAG` |
| Reload / Weapons | `R` / `1-4` | `RELOAD` / Weapon Bar |

---

## Development & Deploy
```bash
npm install
npm run dev       # http://localhost:3000
npm test          # Node unit tests (Stealth AI & Co-op state)
npm run build     # TypeScript check + Vite production bundle
```

Deploy directly to **Vercel** (zero configuration needed — `vercel.json` included).
