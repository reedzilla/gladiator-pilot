# Gladiator Pilot — 2021 Jeep Gladiator JT (3.0L V6 EcoDiesel) Command Deck

Standalone, zero-VIN-lock Uconnect "Off-Road Pages" diagnostic, telemetry, As-Built Vault, surgical `0x2E` vehicle coding, sPOD-style live actuation, and Y-splitter UDS sniffer application built for the **2021 Jeep Gladiator (JT) 3.0L V6 EcoDiesel** using **Vgate vLinker FD+ (`V-LINK01`)** and **Veepeak BLE**.

**Live Web App (HTTPS PWA):** https://reedzilla.github.io/gladiator-pilot/

---

## Hardware Architecture

| Bus | OBD-II Pins | Bitrate | STN / vLinker Preset | Modules Reached |
| :--- | :--- | :--- | :--- | :--- |
| **`CAN-C`** | Pins **6 & 14** | 500 kbps | `STP 33` (11b) / `STP 34` (29b) | PCM (3.0L EcoDiesel `7E0→7E8`), TCM (8HP75 `7E1→7E9`), ABS/ESC (`747→4C7`), BCM C-side (`620→504` / `18DA40F1`), DTCM (`744→4C4`), EPS (`75A→4DA`), SCCM (`762→4E2`), ORC (`740→4C0`), SGW (`47E→47F`) |
| **`CAN-IHS`** | Pins **3 & 11** *(via 12+8 cable)* | 125 kbps | `STP 53` (11b) / `STP 54` (29b) | IPC Cluster (`742→4C2`), BCM IHS-side (`620→504`), Uconnect Radio (`680→510`), HVAC (`788→789`), RF Hub (`749→4C9`), Door Modules (`791/792`) |

> **Why `vLinker FD+` works on both buses:** The "FD" in `vLinker FD+` stands for *Ford Diagnostics* — its secondary MS-CAN transceiver is wired to **Pins 3 & 11 @ 125 kbps**, the exact physical pin pair and bitrate used by the Jeep JL/JT 12+8 SGW bypass cable for `CAN-IHS`.

---

## Software SGW Bypass (No Cable Required)

The 2021 Gladiator's **Security Gateway Module (SGW, `47E→47F` on CAN-C)** blocks all write services (`0x2E`, `0x31`, `0x2F`, `0x10 03`) from external tools unless it is either physically bypassed with a 12+8 cable or unlocked via UDS **SecurityAccess (`0x27`)**.

Gladiator Pilot implements a **software-based SGW unlock** that authenticates to the gateway over the stock OBD port — no hardware modification needed:

### How It Works

1. **Detect SGW state:** The app pings `47E` with a `3E 00` tester-present. If the SGW answers, it is in-line and read-only; if silent, the 12+8 cable is active (`bypass_active`).
2. **Unlock via `0x27`:** When in-line, Gladiator Pilot sends `27 09` (request seed at security level `0x09`) to `47E`, receives a 4-byte seed, computes the key using a candidate-chain of FCA derivations, and sends `27 0A <key>`. On success (`67 0A`), the SGW transitions to **`sgw_software_unlocked`** and all write services open on CAN-C.
3. **IHS routing:** Once unlocked, the SGW also gateway-routes CAN-IHS modules (Uconnect `680→510`, HVAC `788→789`, door modules, etc.) back over the stock OBD port — no STP 53 / pins 3 & 11 required for basic reads/writes. This makes the **Uconnect infotainment center** fully accessible without the cable: its DIDs, coding writes, and DTCs are reachable from every ECU selector (DID explorer, calibrators, TrailBox, topology scan). Note the radio itself does not implement `0x27` — the SGW's unlock is what opens the write path to it.

### Key Algorithm Provenance

FCA's exact seed-key derivation for level `0x09` is not publicly documented (unlike older Chrysler `0x01`/`0x03` levels). Gladiator Pilot ships a **candidate chain** (`src/lib/gladiator/sgwUnlock.ts`) with provenance comments:

- **`jt-community-v1`:** Community-reconstructed FCA level-0x09 derivation (XOR mask `[0x5a, 0xa5, 0xc3, 0x3c]` + rotate-left-by-1 of next seed byte). *Best-effort community reconstruction with unverified constants — see `src/lib/gladiator/sgwUnlock.ts`.*
- **Fallbacks:** `seedPassthrough`, `bitwiseInvert` (for gateways with different supplier firmware).

The unlock loop tries each algorithm in order until the SGW accepts (`67 <level+1>`). If all fail, the UI shows **"SGW Write Path Closed — needs 12+8 cable or software unlock"** and prompts for hardware bypass.

### Limitations

- **Native CAN-IHS pins 3 & 11 still require the 12+8 cable** for passive sniffer capture (`STMA` on STP 53) and high-frequency broadcast monitoring. Software unlock routes *UDS requests/responses* over CAN-C but cannot expose raw IHS frames on the OBD port.
- **Seed-key algorithm is heuristic:** If FCA changes the derivation in a future model year, add a new candidate to `SGW_KEY_ALGORITHMS` with provenance notes. The chain design makes this a one-line addition.
- **Simulator fidelity:** The demo truck (`GladiatorSimTransport`) models both states byte-identically: inline+locked returns NRC `0x33` on writes; software-unlocked opens the path and enables IHS-over-CAN-C routing. Existing tests confirm no regression in either mode.

---

## Quick Start

### In the Cab (Phone / Tablet / Laptop over HTTPS)
Open https://reedzilla.github.io/gladiator-pilot/ in Chrome or Edge (Android / Windows / macOS) and install to your home screen as a PWA.

### Local Dev Server
```bash
npm install
npm run dev
```
Open `http://localhost:5180` in Chrome or Edge:
- **Bluetooth LE (`Veepeak BLE` / `vLinker BLE`):** Click **Connect Bluetooth LE**.
- **Bluetooth Classic SPP / USB (`vLinker FD+`):** Click **Connect Serial / BT Classic** and select the outgoing SPP COM port.
- **Interactive 3.0D Demo Truck:** Launch **Stock OBD Sim** or **12+8 Unlocked Sim** right from the Garage Launchpad (and switch cable state anytime in the top bezel).

---

## Features & Workflow

1. **Off-Road Gauges (Stock OBD Ready):** Auto-streaming 240° SVG radial arc gauges (RPM, Boost PSI w/ Peak Hold, MPH), Drivetrain Thermal Zone Bars (Coolant, 3.0D Oil, ZF 8HP75 Trans Temp `1E1C`), and the **EcoDiesel Aftertreatment & DPF Flow Pipeline** (EGT 1–4 `0178`, DPF Soot % `1E30`, Differential Backpressure PSI `017A`, Active Regen status `018B`).
2. **Health Scan:** Grouped system cards (*Powertrain*, *Chassis/4x4*, *Body/Cabin*, *Uconnect*, *Gateway*) with batched `CAN-C` + single-excursion `CAN-IHS` (`STP 53`) fault reading and clearing.
3. **Truck Mods (SGW Bypass or Software Unlock):** 1-click visual cards for **Tire Size & Axle Gear Calibration** (with GPS speed error & 8HP75 8th-gear RPM calculator), **LED Conversion & Fog Drop-Out**, **Trail Air-Down TPMS Presets**, and the full v7 Uconnect screen-mod set: **OEM Aux Switch Bank** (per-switch latching/momentary + battery/ignition power), **Cargo-Cam input unlock**, **Splash-theme swap**, and **Tazer-style live features** (TurnCam / Nav-in-Motion) with an in-app 2 s sender. Every write automatically backs up the live stock DID to IndexedDB (`vaultDb`), verifies via `0x22` read-back, and supports **1-Tap Restore All to Stock**. Works with either 12+8 cable *or* software SGW unlock (UDS `0x27`).
4. **Trail Box:** Backlit 6-gang overland switch pod for live `0x2F` I/O overrides and `0x31` routines with one-tap ECU release (`0x2F .. 00`).
5. **Backups & Lab:** Direct `0x22` range scanner, byte/bit snapshot diff viewer, JSON Vault export/import, and passive OBD Y-splitter UDS sniffer (`STMA` / `ATMA`).

---

## Uconnect Screen Mods (v7) — BCM Comfort Block `0x0132`

All v7 screen mods ride on a single BCM DID (`0x0132`, comfort/convenience block), so no new addresses are invented and one verified write path covers everything:

| Byte | Bits | Function |
| ---- | ---- | -------- |
| 0 | .0 | OEM Aux Switch Bank enable (Uconnect Settings menu) |
| 1 | .0–.3 | Aux 1–4 trigger: `1` = Momentary, `0` = Latching |
| 2 | .0–.3 | Aux 1–4 power source: `1` = Battery, `0` = Ignition |
| 3 | .0 | Trail seatbelt chime silence |
| 4 | .0–.2 | Splash/boot theme ID (`0` Stock Jeep · `1` Rubicon · `2` Mojave · `3` SRT Performance) |
| 5 | .0 | Front/Cargo camera input unlock (7"/8.4" radios, e.g. Z Automotive front cam) |
| 6 | .0–.1 | Live-feature config: `.0` TurnCam · `.1` Nav-in-Motion (persists in the ECU) |
| 7 | .0–.1 | Live status byte (sender-managed): `.0` TurnCam armed · `.1` nav motion active (> 0.5 mph) |

**Provenance:** FCA does not publish this block. Bit positions for the aux nibbles, theme ID, cargo-cam unlock and live bits are inferred from community coding tools (JScan / AlfaOBD / Tazer menus); the splash-theme enum order follows those tools' listings. Every write is auto-backed up to the Vault and verified via `0x22` read-back like all other calibrations.

**Live sender positioning:** A Tazer/Z Automotive module re-asserts live status 24/7 from hardware on the CAN bus. Gladiator Pilot can only do this while the app is open — enable **Live Sender** in **Truck Mods** (session-only opt-in, resets on disconnect) and the provider holds a screen wake-lock alive, checking byte 7 every 2 s and writing `0x2E` only when status changes (skipping redundant NVM writes and pausing automatically while the passive CAN sniffer is active; config bits in byte 6 persist regardless). TurnCam has no lever-state PID source over OBD, so the camera pop-up trigger itself stays with the BCM/radio; this app supplies the persistent-config + live-status half.
