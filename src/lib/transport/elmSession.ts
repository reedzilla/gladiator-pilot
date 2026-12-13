import { assembleIsoTpResponse, parseAdapterFrameLine, UdsResponse } from './isotp';
import {
  AdapterCapabilities,
  AddressingBits,
  BusTarget,
  EcuEndpoint,
  RawTransport,
  TerminalLogEntry,
} from './types';
import {
  buildBusSwitchSequence,
  buildPrimaryBusRestoreSequence,
  detectAdapterCapabilities,
  isCommandRejected,
} from './vlinkerBusSwitch';

export interface ElmSessionEvents {
  onLog?: (entry: TerminalLogEntry) => void;
  onMonitorFrame?: (rawLine: string, bus: BusTarget) => void;
  onBusChange?: (bus: BusTarget) => void;
  onDisconnect?: () => void;
}

/**
 * ElmSession — Deterministic FIFO Command Coordinator & UDS / Mode 01 Dispatcher
 *
 * Key FCA / Jeep JT guarantees:
 *  1. Strict FIFO command mutex (`queueTail`) so cockpit polling, DID sweeps, and manual commands never collide.
 *  2. Post-timeout RX drain window (`250 ms`) so late ECU frames never contaminate the next command.
 *  3. Explicit `ATCRA <rxId>` receive filtering + `ATFCSH <txId>` / `ATFCSD 300000` / `ATFCSM 1` flow-control
 *     routing for asymmetric FCA modules (`747 -> 4C7` ABS, `742 -> 4C2` IPC, `620 -> 504` BCM, `47E -> 47F` SGW).
 *  4. Guaranteed `try ... finally` primary bus (`CAN_C` 500 kbps) restoration around `CAN_IHS` (125 kbps) excursions.
 */
export class ElmSession {
  public capabilities: AdapterCapabilities | null = null;
  public activeBus: BusTarget = 'CAN_C';
  private activeBits: AddressingBits = 11;
  private forceBusResync = false;
  private currentTxId: string | null = null;
  private currentRxId: string | null = null;
  private isMonitoring = false;
  private captureListener: ((rawLine: string, bus: BusTarget) => void) | null = null;
  private captureExitListener: (() => void) | null = null;

  private queueTail: Promise<unknown> = Promise.resolve();
  private writeTail: Promise<unknown> = Promise.resolve();
  private rxQuietUntil = 0;
  private readonly RX_QUIET_MS = 250;

  private rxBuffer = '';
  private pendingPromptResolve: ((raw: string) => void) | null = null;
  private unsubData: (() => void) | null = null;
  private unsubDisconnect: (() => void) | null = null;

  constructor(
    public readonly transport: RawTransport,
    private readonly events: ElmSessionEvents = {}
  ) {}

  public get isConnected(): boolean {
    return this.transport.isConnected;
  }

  public get deviceName(): string {
    return this.transport.deviceName;
  }

  public get monitoring(): boolean {
    return this.isMonitoring;
  }

  /**
   * Queue an exclusive adapter operation on the low-level FIFO queue.
   * Internal `*Raw` helpers MUST be used inside the callback so we never re-enter `queueTail`.
   */
  private enqueueExclusive<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.queueTail.then(fn, fn);
    this.queueTail = next.then(
      () => undefined,
      () => undefined
    );
    return next;
  }

  /**
   * Serialize multi-step read-modify-write coding transactions (`0x22` -> compute -> `0x2E` -> `0x22`)
   * so background tasks (e.g. the v7 live sender) can never race against manual applies or stock restores.
   */
  public runWriteTransaction<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.writeTail.then(fn, fn);
    this.writeTail = next.then(
      () => undefined,
      () => undefined
    );
    return next;
  }

  private emitLog(direction: TerminalLogEntry['direction'], text: string, bus = this.activeBus): void {
    this.events.onLog?.({
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      timestamp: Date.now(),
      direction,
      bus,
      text,
    });
  }

  public async initialize(): Promise<AdapterCapabilities> {
    if (!this.transport.isConnected) {
      await this.transport.connect();
    }

    try {
      this.unsubData = this.transport.onData((chunk) => this.handleIncomingChunk(chunk));
      this.unsubDisconnect = this.transport.onDisconnect(() => {
        this.isMonitoring = false;
        this.ihsViaGateway = false;
        this.emitLog('warn', 'Adapter link disconnected.');
        this.events.onDisconnect?.();
      });

      this.emitLog('info', `Opening ${this.transport.deviceName}...`);

      // Reset & clean ELM framing: Echo OFF, Linefeeds OFF, Spaces OFF, Headers ON, Allow Long (>7B TX), Adaptive Timing 1
      await this.sendCommand('ATZ', 2500);
      await this.sendCommand('ATE0', 1000);
      await this.sendCommand('ATL0', 1000);
      await this.sendCommand('ATS0', 1000);
      await this.sendCommand('ATH1', 1000);
      await this.sendCommand('ATAL', 1000);
      await this.sendCommand('ATCAF1', 1000);
      await this.sendCommand('ATCFC1', 1000);
      await this.sendCommand('ATAT1', 1000);
      // Generous UDS timeout (~204 ms = 0x32 * 4 ms) so BCM multi-block reads don't clip
      await this.sendCommand('ATST 32', 1000);

      const caps = await detectAdapterCapabilities(
        (cmd, t) => this.sendCommand(cmd, t),
        this.transport.kind,
        this.transport.deviceName
      );
      this.capabilities = caps;

      // Set initial bus to CAN-C (500 kbps, 11-bit, Pins 6 & 14)
      await this.switchBus('CAN_C', 11, true);

      this.emitLog(
        'info',
        `Ready: ${caps.chipFamily} (${caps.atiBanner}) · MS-CAN/CAN-IHS Pins 3&11: ${
          caps.supportsMsCanPins3And11 ? 'SUPPORTED' : 'NO (Pins 6&14 only)'
        }`
      );

      return caps;
    } catch (err) {
      this.capabilities = null;
      await this.close().catch(() => undefined);
      throw err;
    }
  }

  public async close(): Promise<void> {
    this.ihsViaGateway = false;
    this.forceBusResync = false;
    this.currentTxId = null;
    this.currentRxId = null;
    if (this.isMonitoring) {
      await this.stopPassiveMonitor().catch(() => undefined);
    }
    this.unsubData?.();
    this.unsubData = null;
    this.unsubDisconnect?.();
    this.unsubDisconnect = null;
    await this.transport.disconnect();
  }

  private handleIncomingChunk(chunk: string): void {
    if (this.isMonitoring) {
      this.rxBuffer += chunk;
      const lines = this.rxBuffer.split(/[\r\n]+/);
      this.rxBuffer = lines.pop() ?? '';
      for (const line of lines) {
        const clean = line.replace(/>/g, '').trim();
        if (clean) {
          if (this.captureListener) {
            this.captureListener(clean, this.activeBus);
          } else {
            this.events.onMonitorFrame?.(clean, this.activeBus);
          }
        }
        if (line.includes('>')) {
          if (this.pendingPromptResolve) {
            const resolve = this.pendingPromptResolve;
            this.pendingPromptResolve = null;
            resolve(clean);
          } else if (this.captureExitListener) {
            this.isMonitoring = false;
            const exitCb = this.captureExitListener;
            this.captureExitListener = null;
            exitCb();
          }
        }
      }
      if (this.rxBuffer.includes('>')) {
        const clean = this.rxBuffer.replace(/>/g, '').trim();
        this.rxBuffer = '';
        if (clean) {
          if (this.captureListener) {
            this.captureListener(clean, this.activeBus);
          } else {
            this.events.onMonitorFrame?.(clean, this.activeBus);
          }
        }
        if (this.pendingPromptResolve) {
          const resolve = this.pendingPromptResolve;
          this.pendingPromptResolve = null;
          resolve(clean);
        } else if (this.captureExitListener) {
          this.isMonitoring = false;
          const exitCb = this.captureExitListener;
          this.captureExitListener = null;
          exitCb();
        }
      }
      return;
    }

    this.rxBuffer += chunk;
    if (this.rxBuffer.includes('>') && this.pendingPromptResolve) {
      const full = this.rxBuffer;
      this.rxBuffer = '';
      const resolve = this.pendingPromptResolve;
      this.pendingPromptResolve = null;
      resolve(full);
    }
  }

  /**
   * Unqueued raw AT / ST / hex command execution. Call ONLY while holding `queueTail` via `enqueueExclusive`.
   */
  private async sendCommandRaw(command: string, timeoutMs = 2000): Promise<string> {
    if (this.isMonitoring) {
      await this.stopPassiveMonitorRaw();
    }

    const waitDrain = this.rxQuietUntil - Date.now();
    if (waitDrain > 0) {
      await new Promise((r) => setTimeout(r, waitDrain));
    }

    const trimmedCmd = command.trim();
    this.rxBuffer = '';
    this.emitLog('tx', trimmedCmd);

    const response = await new Promise<string>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pendingPromptResolve = null;
        const partial = this.rxBuffer;
        this.rxBuffer = '';
        this.rxQuietUntil = Date.now() + this.RX_QUIET_MS;
        if (partial.trim()) {
          resolve(partial);
        } else {
          reject(new Error(`Timeout (${timeoutMs} ms) waiting for prompt on "${trimmedCmd}"`));
        }
      }, timeoutMs);

      this.pendingPromptResolve = (raw) => {
        clearTimeout(timer);
        resolve(raw);
      };

      this.transport.write(trimmedCmd).catch((err) => {
        clearTimeout(timer);
        this.pendingPromptResolve = null;
        reject(err);
      });
    });

    const cleaned = response.replace(/>/g, '').trim();
    this.emitLog('rx', cleaned || '(empty)');
    return cleaned;
  }

  /**
   * Serialized raw AT / ST / hex command execution.
   */
  public sendCommand(command: string, timeoutMs = 2000): Promise<string> {
    return this.enqueueExclusive(() => this.sendCommandRaw(command, timeoutMs));
  }

  /**
   * Execute a user-entered manual terminal command exclusively on the FIFO queue,
   * always invalidating cached TX/RX headers afterwards and marking framing/bus state
   * for forced resync whenever a reset, protocol, or framing AT/ST command is issued.
   */
  public sendManualCommand(command: string, timeoutMs = 2000): Promise<string> {
    return this.enqueueExclusive(async () => {
      const normalized = command.trim().toUpperCase();
      const mutatesFraming = /^(ATZ|ATWS|ATD|ATSP|STP|ATS|ATH|ATCAF|ATCFC|ATAL|ATNL|ATE|ATL)/.test(
        normalized
      );
      try {
        return await this.sendCommandRaw(command, timeoutMs);
      } finally {
        this.currentTxId = null;
        this.currentRxId = null;
        if (mutatesFraming) {
          this.forceBusResync = true;
        }
      }
    });
  }

  private async switchBusRaw(bus: BusTarget, bits: AddressingBits = 11, force = false): Promise<void> {
    const resync = this.forceBusResync;
    if (!force && !resync && this.activeBus === bus && this.activeBits === bits) return;
    if (!this.capabilities) {
      throw new Error('Adapter capabilities not initialized.');
    }

    if (resync) {
      await this.sendCommandRaw('ATE0', 1000);
      await this.sendCommandRaw('ATL0', 1000);
    }

    const cmds = buildBusSwitchSequence(bus, bits, this.capabilities);
    for (const cmd of cmds) {
      const resp = await this.sendCommandRaw(cmd, 2000);
      if (resp === '?' || /\bERROR\b/i.test(resp)) {
        throw new Error(`Adapter rejected bus switch command "${cmd}" -> "${resp}"`);
      }
    }

    // Re-assert framing + long-frame TX (`ATAL`) after protocol change (ATSP / STP resets state on some chips)
    await this.sendCommandRaw('ATH1', 1000);
    await this.sendCommandRaw('ATS0', 1000);
    await this.sendCommandRaw('ATAL', 1000);
    await this.sendCommandRaw('ATCAF1', 1000);
    await this.sendCommandRaw('ATCFC1', 1000);
    if (resync) {
      await this.sendCommandRaw('ATAT1', 1000);
      await this.sendCommandRaw('ATST 32', 1000);
    }

    this.activeBus = bus;
    this.activeBits = bits;
    this.forceBusResync = false;
    this.currentTxId = null;
    this.currentRxId = null;
    this.events.onBusChange?.(bus);
  }

  /**
   * Switch physical CAN bus (`CAN_C` 500k Pins 6/14 vs `CAN_IHS` 125k Pins 3/11) and 11/29-bit mode.
   */
  public switchBus(bus: BusTarget, bits: AddressingBits = 11, force = false): Promise<void> {
    return this.enqueueExclusive(() => this.switchBusRaw(bus, bits, force));
  }

  private async restorePrimaryBusRaw(): Promise<void> {
    if (!this.capabilities || !this.transport.isConnected) return;
    const resync = this.forceBusResync;
    if (resync) {
      await this.sendCommandRaw('ATE0', 1000);
      await this.sendCommandRaw('ATL0', 1000);
    }
    for (const cmd of buildPrimaryBusRestoreSequence(this.capabilities)) {
      await this.sendCommandRaw(cmd, 1500);
    }
    await this.sendCommandRaw('ATH1', 1000);
    await this.sendCommandRaw('ATS0', 1000);
    await this.sendCommandRaw('ATAL', 1000);
    await this.sendCommandRaw('ATCAF1', 1000);
    await this.sendCommandRaw('ATCFC1', 1000);
    if (resync) {
      await this.sendCommandRaw('ATAT1', 1000);
      await this.sendCommandRaw('ATST 32', 1000);
    }
    this.activeBus = 'CAN_C';
    this.activeBits = 11;
    this.forceBusResync = false;
    this.currentTxId = null;
    this.currentRxId = null;
    this.events.onBusChange?.('CAN_C');
  }

  /**
   * Execute work on `CAN_IHS` (or 29-bit) and ALWAYS restore primary `CAN_C` 11-bit in `finally`.
   * When `ihsViaGateway` is active (software-unlocked SGW relaying UDS over CAN-C), `CAN_IHS`
   * targets remain on `CAN_C` so no `STP 53` (pins 3 & 11) excursion is attempted.
   */
  public async withBusSafetyRestore<T>(
    targetBus: BusTarget,
    bits: AddressingBits,
    fn: () => Promise<T>
  ): Promise<T> {
    const effectiveBus: BusTarget =
      this.ihsViaGateway && targetBus === 'CAN_IHS' ? 'CAN_C' : targetBus;
    const needRestore = effectiveBus !== 'CAN_C' || bits !== 11;
    try {
      await this.switchBus(effectiveBus, bits);
      return await fn();
    } finally {
      if (needRestore && this.capabilities && this.transport.isConnected) {
        try {
          await this.enqueueExclusive(() => this.restorePrimaryBusRaw());
        } catch (err) {
          this.emitLog('error', `Primary CAN-C restore warning: ${(err as Error).message}`);
        }
      }
    }
  }

  /**
   * Relay mode for CAN-IHS ECUs without the 12+8 cable: when the SGW has been
   * software-unlocked (UDS 0x27 on 47E), the gateway relays UDS between CAN-C and
   * CAN-IHS, so IHS endpoints (e.g. Uconnect radio 680→510) can be addressed while
   * staying on STP 33 / CAN-C instead of switching to the pins-3&11 bus (STP 53),
   * which is dead on the stock OBD port. Set by GladiatorContext when the software
   * unlock succeeds; cleared for cable bypass, re-lock, or disconnect.
   */
  public ihsViaGateway = false;

  private async targetEndpointRaw(ecu: EcuEndpoint): Promise<void> {
    const bus = this.ihsViaGateway && ecu.bus === 'CAN_IHS' ? 'CAN_C' : ecu.bus;
    if (this.forceBusResync || this.activeBus !== bus || this.activeBits !== ecu.bits) {
      await this.switchBusRaw(bus, ecu.bits, this.forceBusResync);
    }

    if (this.currentTxId === ecu.txId && this.currentRxId === ecu.rxId) {
      return;
    }

    if (ecu.bits === 29) {
      const cleanTx = ecu.txId.replace(/\s+/g, '').toUpperCase();
      const cleanRx = ecu.rxId.replace(/\s+/g, '').toUpperCase();
      const cp = cleanTx.slice(0, 2);
      const sh = cleanTx.slice(2);
      await this.sendCommandRaw(`ATCP ${cp}`, 1000);
      await this.sendCommandRaw(`ATSH ${sh}`, 1000);
      await this.sendCommandRaw(`ATCRA ${cleanRx}`, 1000);
      const fcshResp = await this.sendCommandRaw(`ATFCSH ${cleanTx}`, 1000);
      if (!isCommandRejected(fcshResp)) {
        await this.sendCommandRaw('ATFCSD 300000', 1000);
        await this.sendCommandRaw('ATFCSM 1', 1000);
      } else {
        await this.sendCommandRaw('ATFCSM 0', 1000);
      }
    } else {
      const cleanTx = ecu.txId.replace(/\s+/g, '').toUpperCase();
      const cleanRx = ecu.rxId.replace(/\s+/g, '').toUpperCase();
      await this.sendCommandRaw(`ATSH ${cleanTx}`, 1000);
      await this.sendCommandRaw(`ATCRA ${cleanRx}`, 1000);

      // CRITICAL FCA FIX: Asymmetric modules (747->4C7 ABS, 742->4C2 IPC, 620->504 BCM, 47E->47F SGW)
      // require explicit Flow Control TX header (`ATFCSH <txId>`) so multi-frame DID reads (>7 bytes)
      // don't send Flow Control (`30 00 00`) to `rxId - 8`!
      if (ecu.scheme !== 'standard_plus8') {
        await this.sendCommandRaw(`ATFCSH ${cleanTx}`, 1000);
        await this.sendCommandRaw('ATFCSD 300000', 1000);
        await this.sendCommandRaw('ATFCSM 1', 1000);
      } else {
        await this.sendCommandRaw('ATFCSM 0', 1000);
      }
    }

    this.currentTxId = ecu.txId;
    this.currentRxId = ecu.rxId;
  }

  /**
   * Target a specific Gladiator ECU endpoint, configuring `ATSH`, `ATCRA`, and asymmetric ISO-TP Flow Control (`ATFCSH`).
   */
  public targetEndpoint(ecu: EcuEndpoint): Promise<void> {
    return this.enqueueExclusive(() => this.targetEndpointRaw(ecu));
  }

  /**
   * Send a UDS / Mode 01 request (hex string e.g. `"22 F1 90"` or `"01 0C"`) to `ecu` and assemble ISO-TP reply.
   * Executes endpoint targeting + payload TX/RX atomically on `queueTail` so concurrent callers cannot interleave `ATSH`/`ATCRA`.
   * Pass `expectedSingleFrameCount = 1` ONLY on guaranteed 1-frame Mode 01 PIDs so ELM327/STN returns immediately
   * after the first CAN frame instead of waiting `ATST` (~200 ms) for additional responders!
   */
  public requestUds(
    ecu: EcuEndpoint,
    hexPayload: string,
    timeoutMs = 2500,
    expectedSingleFrameCount?: 1
  ): Promise<UdsResponse> {
    return this.enqueueExclusive(async () => {
      await this.targetEndpointRaw(ecu);
      const cleanHex = hexPayload.replace(/[^0-9A-Fa-f]/g, '').toUpperCase();
      const wireCmd = expectedSingleFrameCount === 1 ? `${cleanHex} 1` : cleanHex;
      const raw = await this.sendCommandRaw(wireCmd, timeoutMs);
      return assembleIsoTpResponse(raw, {
        expectedRxId: ecu.rxId.toUpperCase(),
        expectedBits: ecu.bits,
      });
    });
  }

  /**
   * Query standard SAE J1979 Mode 01 / Mode 09 broadcast (`7DF` -> `7E8`/`7E9`) on CAN-C.
   */
  public requestObdBroadcast(hexCmd: string, timeoutMs = 1800): Promise<UdsResponse> {
    return this.enqueueExclusive(async () => {
      if (this.forceBusResync || this.activeBus !== 'CAN_C' || this.activeBits !== 11) {
        await this.switchBusRaw('CAN_C', 11, this.forceBusResync);
      }
      if (this.currentTxId !== '7DF' || this.currentRxId !== 'ALL') {
        await this.sendCommandRaw('ATFCSM 0', 1000);
        await this.sendCommandRaw('ATCRA', 1000);
        await this.sendCommandRaw('ATSH 7DF', 1000);
        this.currentTxId = '7DF';
        this.currentRxId = 'ALL';
      }
      const cleanHex = hexCmd.replace(/[^0-9A-Fa-f]/g, '').toUpperCase();
      const raw = await this.sendCommandRaw(cleanHex, timeoutMs);
      return assembleIsoTpResponse(raw, { expectedBits: 11 });
    });
  }

  /**
   * Read battery voltage from Pin 16 (`ATRV`), bounded to realistic 6.0V – 30.0V range.
   */
  public async readPin16Voltage(): Promise<number | null> {
    try {
      const raw = await this.sendCommand('ATRV', 1200);
      const m = raw.match(/(\d{1,2}\.\d{1,2})/);
      if (!m) return null;
      const v = parseFloat(m[1]);
      return v >= 6.0 && v <= 30.0 ? v : null;
    } catch {
      return null;
    }
  }

  /**
   * Start passive CAN / UDS Y-Splitter Monitor (`STMA` on STN/vLinker, `ATMA` on ELM327).
   */
  public startPassiveMonitor(bus: BusTarget, filterCanId?: string): Promise<void> {
    return this.enqueueExclusive(async () => {
      const cleanFilter = filterCanId?.replace(/\s+/g, '').toUpperCase() || '';
      const bits: AddressingBits = /^[0-9A-F]{8}$/.test(cleanFilter) ? 29 : 11;
      await this.switchBusRaw(bus, bits);
      await this.sendCommandRaw('ATH1', 1000);
      await this.sendCommandRaw('ATS1', 1000); // Spaces ON makes passive frame parsing unambiguous
      if (/^[0-9A-F]{3}$/.test(cleanFilter) || /^[0-9A-F]{8}$/.test(cleanFilter)) {
        await this.sendCommandRaw(`ATCRA ${cleanFilter}`, 1000);
      } else {
        await this.sendCommandRaw('ATCRA', 1000);
      }

      const monitorCmd = this.capabilities?.supportsMsCanPins3And11 ? 'STMA' : 'ATMA';
      this.rxBuffer = '';
      this.isMonitoring = true;
      this.emitLog('info', `Started passive monitor (${monitorCmd}) on ${bus}.`);
      await this.transport.write(monitorCmd);
    });
  }

  private async stopPassiveMonitorRaw(): Promise<void> {
    if (!this.isMonitoring) return;
    this.isMonitoring = false;
    await new Promise<void>((resolve) => {
      const timer = setTimeout(() => {
        this.pendingPromptResolve = null;
        resolve();
      }, 800);
      this.pendingPromptResolve = () => {
        clearTimeout(timer);
        resolve();
      };
      // Any single character aborts ATMA / STMA on ELM327 & STN
      this.transport.write('X').catch(() => {
        clearTimeout(timer);
        resolve();
      });
    });
    this.rxBuffer = '';
    this.currentTxId = null;
    this.currentRxId = null;
    await this.sendCommandRaw('ATS0', 1000).catch(() => undefined);
    await this.sendCommandRaw('ATCRA', 1000).catch(() => undefined);
    if (this.forceBusResync || this.activeBus !== 'CAN_C' || this.activeBits !== 11) {
      await this.switchBusRaw('CAN_C', 11, this.forceBusResync).catch(() => undefined);
    }
    this.emitLog('info', 'Stopped passive monitor.');
  }

  /**
   * Stop passive `ATMA` / `STMA` stream cleanly and restore `ATS0` + `ATCRA`.
   */
  public stopPassiveMonitor(): Promise<void> {
    return this.enqueueExclusive(() => this.stopPassiveMonitorRaw());
  }

  /**
   * Capture a single periodic CAN broadcast frame matching `canId` using hardware `ATCRA` filtering.
   * Hardware filtering prevents `BUFFER FULL` on BLE adapters (e.g. Veepeak BLE / vLinker BLE) on busy 500k CAN-C,
   * isolates the capture from the Lab Sniffer stream, and always restores `ATS0`, `ATCRA`, and `CAN_C` 11-bit in `finally`.
   */
  public captureBroadcastFrame(
    bus: BusTarget,
    canId: string,
    timeoutMs = 1500,
    signal?: AbortSignal
  ): Promise<{ canId: string; dataBytes: number[]; rawLine: string; bus: BusTarget } | null> {
    const cleanId = canId.replace(/\s+/g, '').toUpperCase();
    const is11Bit = /^[0-9A-F]{3}$/.test(cleanId);
    const is29Bit = /^[0-9A-F]{8}$/.test(cleanId);
    if (!is11Bit && !is29Bit) {
      return Promise.reject(
        new Error(`Invalid CAN ID filter "${canId}". Expected 3 (11-bit) or 8 (29-bit) hex chars.`)
      );
    }
    if (signal?.aborted || !this.isConnected) return Promise.resolve(null);

    const bits: AddressingBits = is29Bit ? 29 : 11;

    return this.enqueueExclusive(async () => {
      if (signal?.aborted || !this.isConnected) return null;

      if (this.isMonitoring) {
        await this.stopPassiveMonitorRaw();
      }

      let captured: { canId: string; dataBytes: number[]; rawLine: string; bus: BusTarget } | null = null;
      let onAbort: (() => void) | null = null;

      try {
        await this.switchBusRaw(bus, bits);
        await this.sendCommandRaw('ATH1', 1000);
        await this.sendCommandRaw('ATS1', 1000);
        await this.sendCommandRaw(`ATCRA ${cleanId}`, 1000);

        const monitorCmd = this.capabilities?.supportsMsCanPins3And11 ? 'STMA' : 'ATMA';

        captured = await new Promise<{
          canId: string;
          dataBytes: number[];
          rawLine: string;
          bus: BusTarget;
        } | null>((resolve) => {
          let settled = false;
          const finish = (
            result: { canId: string; dataBytes: number[]; rawLine: string; bus: BusTarget } | null
          ) => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            this.captureListener = null;
            this.captureExitListener = null;
            resolve(result);
          };

          const timer = setTimeout(() => finish(null), timeoutMs);

          onAbort = () => finish(null);
          if (signal) {
            if (signal.aborted) {
              finish(null);
              return;
            }
            signal.addEventListener('abort', onAbort, { once: true });
          }

          this.captureListener = (rawLine, frameBus) => {
            const parsed = parseAdapterFrameLine(rawLine, bits);
            if (parsed && parsed.canId === cleanId && parsed.dataBytes.length > 0) {
              finish({
                canId: cleanId,
                dataBytes: parsed.dataBytes,
                rawLine: parsed.rawLine,
                bus: frameBus,
              });
            }
          };

          this.captureExitListener = () => finish(null);

          this.rxBuffer = '';
          this.isMonitoring = true;
          this.transport.write(monitorCmd).catch(() => {
            this.isMonitoring = false;
            finish(null);
          });
        });
      } finally {
        if (signal && onAbort) {
          signal.removeEventListener('abort', onAbort);
        }
        this.captureListener = null;
        this.captureExitListener = null;
        if (this.isMonitoring) {
          await this.stopPassiveMonitorRaw().catch(() => undefined);
        } else {
          this.currentTxId = null;
          this.currentRxId = null;
          await this.sendCommandRaw('ATS0', 1000).catch(() => undefined);
          await this.sendCommandRaw('ATCRA', 1000).catch(() => undefined);
          if (this.forceBusResync || this.activeBus !== 'CAN_C' || this.activeBits !== 11) {
            await this.switchBusRaw('CAN_C', 11, this.forceBusResync).catch(() => undefined);
          }
        }
      }

      return captured;
    });
  }
}
