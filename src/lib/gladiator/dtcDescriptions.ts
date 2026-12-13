export interface JeepDtcInfo {
  title: string;
  stage2Note?: string;
  severity?: 'critical' | 'warning' | 'info';
  safeToDrive?: 'stop_now' | 'caution' | 'safe';
  action?: string;
}

const JEEP_JT_DTC_TABLE: Record<string, JeepDtcInfo> = {
  P0087: {
    title: 'Fuel Rail / System Pressure — Too Low',
    stage2Note: 'Check fuel filter restriction & Bosch CP4.2 high-pressure pump health immediately.',
    severity: 'critical',
    safeToDrive: 'stop_now',
    action: 'Pull over safely and inspect fuel filter, lift pump, and CP4.2 high-pressure pump before continuing.',
  },
  P0088: {
    title: 'Fuel Rail / System Pressure — Too High',
    stage2Note: 'Inspect rail pressure regulator / metering unit.',
    severity: 'critical',
    safeToDrive: 'stop_now',
    action: 'Stop driving and inspect the fuel rail pressure regulator and metering unit.',
  },
  P0101: {
    title: 'Mass Air Flow (MAF) Sensor Performance',
    stage2Note: 'Clean MAF sensor or check oiled aftermarket intake filter.',
    severity: 'warning',
    safeToDrive: 'caution',
    action: 'Inspect intake ducting for leaks and clean the MAF sensor element.',
  },
  P0234: {
    title: 'Turbocharger Overboost Condition',
    stage2Note: 'Check VGT vanes / boost actuator linkage under full Stage 2 fueling.',
    severity: 'warning',
    safeToDrive: 'caution',
    action: 'Avoid heavy throttle; inspect VGT actuator linkage, boost sensor, and turbo vanes.',
  },
  P0299: {
    title: 'Turbocharger Underboost Condition',
    stage2Note: 'Inspect intercooler charge pipes & silicone boots for boost leaks at 30+ PSI.',
    severity: 'warning',
    safeToDrive: 'caution',
    action: 'Inspect intercooler charge pipes, clamps, and boots for boost leaks.',
  },
  P0401: {
    title: 'EGR "A" Flow Insufficient Detected',
    stage2Note: 'Normal historical code prior to Stage 2 delete; safe to clear if Stage 2 ECM is active.',
    severity: 'info',
    safeToDrive: 'safe',
    action: 'Safe to clear if Stage 2 delete tune is active; on stock trucks inspect EGR valve and cooler.',
  },
  P0402: {
    title: 'EGR Flow Excessive Detected',
    severity: 'warning',
    safeToDrive: 'caution',
    action: 'Inspect EGR valve for sticking open and verify EGR differential pressure sensor.',
  },
  P0671: {
    title: 'Cylinder 1 Glow Plug Circuit / Open',
    severity: 'warning',
    safeToDrive: 'caution',
    action: 'Check Cylinder 1 glow plug resistance and wiring harness; cold starts may be affected.',
  },
  P0672: {
    title: 'Cylinder 2 Glow Plug Circuit / Open',
    severity: 'warning',
    safeToDrive: 'caution',
    action: 'Check Cylinder 2 glow plug resistance and wiring harness; cold starts may be affected.',
  },
  P0673: {
    title: 'Cylinder 3 Glow Plug Circuit / Open',
    severity: 'warning',
    safeToDrive: 'caution',
    action: 'Check Cylinder 3 glow plug resistance and wiring harness; cold starts may be affected.',
  },
  P0674: {
    title: 'Cylinder 4 Glow Plug Circuit / Open',
    severity: 'warning',
    safeToDrive: 'caution',
    action: 'Check Cylinder 4 glow plug resistance and wiring harness; cold starts may be affected.',
  },
  P0675: {
    title: 'Cylinder 5 Glow Plug Circuit / Open',
    severity: 'warning',
    safeToDrive: 'caution',
    action: 'Check Cylinder 5 glow plug resistance and wiring harness; cold starts may be affected.',
  },
  P0676: {
    title: 'Cylinder 6 Glow Plug Circuit / Open',
    severity: 'warning',
    safeToDrive: 'caution',
    action: 'Check Cylinder 6 glow plug resistance and wiring harness; cold starts may be affected.',
  },
  P2002: {
    title: 'DPF Efficiency Below Threshold (Bank 1)',
    stage2Note: 'Masked by Stage 2 delete tune.',
    severity: 'info',
    safeToDrive: 'safe',
    action: 'Expected on Stage 2 delete tune; on stock trucks inspect DPF substrate and pressure hoses.',
  },
  P2463: {
    title: 'DPF Restriction — Soot Accumulation',
    stage2Note: 'Masked by Stage 2 delete tune.',
    severity: 'info',
    safeToDrive: 'safe',
    action: 'Expected on Stage 2 delete tune; on stock trucks run a highway regen or service the DPF.',
  },
  U010E: {
    title: 'Lost Communication with Reductant (DEF) Control Module',
    stage2Note: 'Expected passive shadow code if DEF/SCR module is unplugged on Stage 2 delete.',
    severity: 'info',
    safeToDrive: 'safe',
    action: 'No action needed if DEF/SCR module is unplugged for Stage 2; otherwise check connector and fuse.',
  },
  U029D: {
    title: 'Lost Communication with NOx Sensor "A"',
    stage2Note: 'Expected passive shadow code when upstream NOx module is unplugged.',
    severity: 'info',
    safeToDrive: 'safe',
    action: 'No action needed if upstream NOx sensor is unplugged; otherwise inspect sensor harness.',
  },
  U029E: {
    title: 'Lost Communication with NOx Sensor "B"',
    stage2Note: 'Expected passive shadow code when downstream NOx module is unplugged.',
    severity: 'info',
    safeToDrive: 'safe',
    action: 'No action needed if downstream NOx sensor is unplugged; otherwise inspect sensor harness.',
  },
  U0140: {
    title: 'Lost Communication with Body Control Module (BCM)',
    severity: 'warning',
    safeToDrive: 'caution',
    action: 'Check main & auxiliary battery voltage, CAN bus junctions, and BCM ground points.',
  },
  U1110: {
    title: 'Lost Vehicle Speed Message on Interior CAN-IHS',
    severity: 'warning',
    safeToDrive: 'caution',
    action: 'Inspect ABS wheel speed sensors and CAN-C / CAN-IHS gateway communication.',
  },
  U1504: {
    title: 'Implausible Message Data Length Received from Steering Angle Sensor',
    severity: 'warning',
    safeToDrive: 'caution',
    action: 'Confirm steering wheel centering after lift/alignment and re-initialize Steering Angle Sensor.',
  },
  C0022: {
    title: 'Brake Booster Solenoid Performance / Vacuum Sensor',
    severity: 'critical',
    safeToDrive: 'stop_now',
    action: 'Brake assist may be reduced — inspect brake booster vacuum line, sensor, and solenoid immediately.',
  },
  C121A: {
    title: 'Steering Angle Sensor Not Initialized',
    stage2Note: 'Turn wheel full lock-to-lock, or run ABS Tire Size Re-Learn after tire calibration.',
    severity: 'warning',
    safeToDrive: 'caution',
    action: 'Turn steering wheel full lock-to-lock, or run ABS Tire Size Re-Learn after calibration.',
  },
  C2200: {
    title: 'Anti-Lock Brake Module Internal / Configuration Mismatch',
    severity: 'critical',
    safeToDrive: 'caution',
    action: 'ABS/ESC may be disabled — verify tire/axle configuration and run ABS initialization or inspect ABS module.',
  },
  C107C: {
    title: 'Brake Pedal Switch Signal Circuit',
    severity: 'warning',
    safeToDrive: 'caution',
    action: 'Confirm brake lights operate normally and inspect the brake pedal switch and connector.',
  },
  // ── Stellantis JL/JT TPMS & RF Hub DTCs ──
  C1501: {
    title: 'Left Front Tire Pressure Sensor Internal / No Signal',
    severity: 'warning',
    safeToDrive: 'safe',
    action: 'Check Left Front pressure with a hand gauge; if pressure is good, sensor battery is likely dead — replace 433 MHz TPMS sensor.',
  },
  C1502: {
    title: 'Right Front Tire Pressure Sensor Internal / No Signal',
    severity: 'warning',
    safeToDrive: 'safe',
    action: 'Check Right Front pressure with a hand gauge; if pressure is good, sensor battery is likely dead — replace 433 MHz TPMS sensor.',
  },
  C1503: {
    title: 'Left Rear Tire Pressure Sensor Internal / No Signal',
    severity: 'warning',
    safeToDrive: 'safe',
    action: 'Check Left Rear pressure with a hand gauge; if pressure is good, sensor battery is likely dead — replace 433 MHz TPMS sensor.',
  },
  C1504: {
    title: 'Right Rear Tire Pressure Sensor Internal / No Signal',
    severity: 'warning',
    safeToDrive: 'safe',
    action: 'Check Right Rear pressure with a hand gauge; if pressure is good, sensor battery is likely dead — replace 433 MHz TPMS sensor.',
  },
  C151C: {
    title: 'Tire Pressure Sensor Missing / Unable to Learn',
    severity: 'warning',
    safeToDrive: 'safe',
    action: 'Drive above 15 mph for 15–20 minutes after a tire swap, or confirm all four 433 MHz sensors are installed and transmitting.',
  },
  C151D: {
    title: 'Tire Pressure Threshold / Low Pressure Warning Stored',
    severity: 'warning',
    safeToDrive: 'caution',
    action: 'Check all four tires against the door-jamb placard pressure and inflate any low corner.',
  },
  C1580: {
    title: 'Tire Pressure Monitor (TPM) Receiver / RF Hub Antenna Fault',
    severity: 'warning',
    safeToDrive: 'safe',
    action: 'Inspect the RF Hub receiver antenna wiring behind the rear cab trim; TPMS and key fob range may be degraded.',
  },
  C1592: {
    title: 'RF Hub / Tire Pressure Monitor Signal Interference',
    severity: 'warning',
    safeToDrive: 'safe',
    action: 'Check for aftermarket 12V USB chargers, LED drivers, or dashcams causing 433 MHz RF interference.',
  },
  U0127: {
    title: 'Lost Communication with Tire Pressure Monitor (RF Hub)',
    severity: 'warning',
    safeToDrive: 'caution',
    action: 'Inspect RF Hub fuse, CAN-IHS wiring, and battery voltage; keyless entry/start may also be affected.',
  },
  B1A00: {
    title: 'RF Hub / Sentry Key Internal Fault',
    severity: 'warning',
    safeToDrive: 'caution',
    action: 'Test main and ESS auxiliary battery health first; persistent faults require RF Hub inspection.',
  },
  B2199: {
    title: 'Battery Voltage Out of Range (Low/High)',
    severity: 'warning',
    safeToDrive: 'caution',
    action: 'Load-test main and ESS auxiliary batteries and verify alternator charging voltage (13.6–14.6V).',
  },
  B1042: {
    title: 'Front / Cabin HVAC Damper Position Calibration Needed',
    severity: 'warning',
    safeToDrive: 'caution',
    action: 'Run HVAC actuator calibration or inspect blend-door actuator for binding.',
  },
  B162C: {
    title: 'Left Low Beam Control Circuit High (Aftermarket LED Swap Detected)',
    stage2Note: 'Enable "LED Headlamps" in Truck Mods -> Lighting to eliminate LED PWM fault.',
    severity: 'info',
    safeToDrive: 'safe',
    action: 'Enable "LED Headlamps" in Truck Mods -> Lighting, or inspect bulb/harness if stock halogen.',
  },
  B162B: {
    title: 'Left Low Beam Control Circuit High / Open (LED Bulb-Out Sense)',
    stage2Note: 'Enable "LED Headlamps" in Truck Mods -> Lighting to eliminate LED PWM fault.',
    severity: 'info',
    safeToDrive: 'safe',
    action: 'Enable "LED Headlamps" in Truck Mods -> Lighting, or inspect bulb/harness if stock halogen.',
  },
  B162F: {
    title: 'Right Low Beam Control Circuit High / Open (LED Bulb-Out Sense)',
    stage2Note: 'Enable "LED Headlamps" in Truck Mods -> Lighting.',
    severity: 'info',
    safeToDrive: 'safe',
    action: 'Enable "LED Headlamps" in Truck Mods -> Lighting, or inspect bulb/harness if stock halogen.',
  },
  B1633: {
    title: 'Left Front Turn Signal Circuit High (LED Hyperflash)',
    stage2Note: 'Enable "LED Front Turn Signals" in Truck Mods -> Lighting.',
    severity: 'info',
    safeToDrive: 'safe',
    action: 'Enable "LED Front Turn Signals" in Truck Mods -> Lighting, or inspect front turn bulb.',
  },
  B1637: {
    title: 'Right Front Turn Signal Circuit High (LED Hyperflash)',
    stage2Note: 'Enable "LED Front Turn Signals" in Truck Mods -> Lighting.',
    severity: 'info',
    safeToDrive: 'safe',
    action: 'Enable "LED Front Turn Signals" in Truck Mods -> Lighting, or inspect front turn bulb.',
  },
  B1643: {
    title: 'Rear Turn / Tail Lamp LED Sense Fault',
    stage2Note: 'Enable "LED Tail Lamps" in Truck Mods -> Lighting.',
    severity: 'info',
    safeToDrive: 'safe',
    action: 'Enable "LED Tail Lamps" in Truck Mods -> Lighting, or inspect rear lamp assembly.',
  },
};

export function describeJeepDtc(fullCode: string): JeepDtcInfo | null {
  const base = fullCode.trim().split('-')[0].toUpperCase();
  return JEEP_JT_DTC_TABLE[base] ?? null;
}

const DTC_SYSTEM_PREFIX: Record<string, string> = {
  P: 'Powertrain',
  C: 'Chassis / Brakes / TPMS',
  B: 'Body / Lighting / Cabin',
  U: 'Network / CAN Bus',
};

const ISO14229_FTB_DESCRIPTIONS: Record<string, string> = {
  '00': 'General',
  '01': 'General Electrical',
  '08': 'Bus Signal / Message',
  '09': 'Component Failure',
  '11': 'Short to Ground',
  '12': 'Short to Battery',
  '13': 'Open Circuit',
  '14': 'Short to Ground or Open',
  '15': 'Short to Battery or Open',
  '16': 'Voltage Below Threshold',
  '17': 'Voltage Above Threshold',
  '28': 'Signal Bias Out of Range',
  '29': 'Signal Invalid',
  '87': 'Missing Message',
  '92': 'Performance / Incorrect Operation',
};

export function decodeFallbackDtc(fullCode: string): {
  system: string;
  scope: string;
  ftbNote: string | null;
} {
  const cleaned = fullCode.trim().toUpperCase();
  const [base = '', rawFtb] = cleaned.split('-');
  const prefix = base.charAt(0);
  const digit1 = base.charAt(1);

  const system = DTC_SYSTEM_PREFIX[prefix] ?? 'Vehicle System';
  const scope =
    digit1 === '0' || digit1 === '2'
      ? 'SAE Standard'
      : digit1 === '1' || digit1 === '3'
        ? 'Stellantis Manufacturer-Specific'
        : 'Diagnostic Fault';

  const ftbHex = rawFtb ? rawFtb.trim().padStart(2, '0') : '';
  const ftbNote = ftbHex ? (ISO14229_FTB_DESCRIPTIONS[ftbHex] ?? null) : null;

  return { system, scope, ftbNote };
}
