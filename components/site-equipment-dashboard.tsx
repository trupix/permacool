'use client';

import type { CSSProperties, ReactNode } from 'react';
import { Fragment, useEffect, useMemo, useState } from 'react';
import { allowsCurrentReading, numericCommand, readingQualityLabel } from '@/lib/telemetry-quality';
import { useVpnSessionStatus } from './use-vpn-session-status';
import { Ke2DashboardSection } from './ke2-dashboard-section';
import dynamic from 'next/dynamic';
import { suctionProfiles } from '@/lib/equipment/suction';
import {
  BookOpen,
  CheckCircle2,
  CircleAlert,
  CloudRain,
  CloudSun,
  Cpu,
  Database,
  Droplets,
  Gauge,
  Clock3,
  MapPin,
  Mic,
  Power,
  RefreshCw,
  Save,
  Satellite,
  Settings2,
  ShieldAlert,
  Sun,
  Thermometer,
  Wind,
  Zap
} from 'lucide-react';
import {
  evaluateRussellParallelCapacity,
  evaluateRussellUnitCapacity,
  type AmbientTemperatureSource,
  type RussellUnitCapacityEvaluation,
  type SuctionTemperatureSource
} from '@/lib/equipment/performance';
import { GOLDDROP_HEALTH_DEVICE, resolveControllerConnectionPath } from '@/lib/equipment/controller-connection-path';
import { ConnectionHealthAnnouncer } from '@/components/connection-health-context';
import { hasConnectionHealthNav, hasConnectionHealthPanel } from '@/lib/equipment/connection-health-sites';
import { deriveOperatingSequence, deriveSharedPumpSequence } from '@/lib/equipment/operating-sequence';
import { normalizeTelemetryKey, resolveSensorPoint, resolveTelemetryPoint, type SensorStatus } from '@/lib/equipment/telemetry';
import {
  formatFacilityAddress,
  hasCompleteFacilityAddress,
  type FacilityAddress
} from '@/lib/site-location';
import type { SiteWeatherData } from '@/lib/site-weather';
import { mergeTelemetryPoints } from '@/lib/telemetry-groups';
import { displayTelemetryUnit } from '@/lib/telemetry-units';
import {
  TelemetryDial3D,
  type TelemetryDialGoal,
  type TelemetryDialScale,
  type TelemetryDialZone
} from '@/components/telemetry-dial-3d';
import { useSiteEquipmentConfiguration } from '@/components/use-site-equipment-configuration';
import type { StoredEquipmentConfiguration } from '@/server/repositories/equipment-configurations';
import type {
  CatalogElectricalRating,
  CondenserArrangementSelection,
  CondenserAsset,
  CondenserCatalogRecord,
  CondenserCatalogVariant,
  ProcessSolventSelection,
  SiteEquipmentRecord
} from '@/lib/equipment/types';

const SuctionHistoryPanel = dynamic(() => import('./suction-history').then(m => m.SuctionHistoryPanel));

type TelemetryPoint = {
  quality?: string;
  qualityObservedAt?: string | null;
  qualitySequence?: number;
  qualitySession?: string;
  id: string;
  deviceId: string;
  deviceName?: string;
  key: string;
  label: string;
  unit: string;
  latestValue: unknown;
  latestTimestamp: string;
};

type TelemetryState = {
  status: 'loading' | 'ready' | 'error';
  points: TelemetryPoint[];
  source: string | null;
  fetchedAt: string | null;
  error: string | null;
};

const PROCESS_TEMPERATURE_GOAL: TelemetryDialGoal = {
  value: -40,
  color: '#b8f260',
  label: '−40°F goal'
};

const PROCESS_TEMPERATURE_ZONES: TelemetryDialZone[] = [
  {
    from: -40,
    to: -30,
    color: '#f3fdff',
    secondaryColor: '#17384f',
    label: '−40–−30°F frost',
    effect: 'frost'
  },
  {
    from: -30,
    to: -20,
    color: '#8fd8ff',
    label: '−30–−20°F ice'
  },
  {
    from: -20,
    to: 0,
    color: '#f5fcff',
    label: '−20–0°F white'
  },
  {
    from: 60,
    to: 70,
    color: '#f4c45e',
    label: '60–70°F caution'
  },
  {
    from: 70,
    to: 100,
    color: '#ff665c',
    label: '70–100°F high'
  }
];

const PROCESS_TEMPERATURE_SCALE: TelemetryDialScale = {
  stops: [
    { value: -50, angleDegrees: 150 },
    { value: -40, angleDegrees: 126 },
    { value: -30, angleDegrees: 84 },
    { value: -20, angleDegrees: 42 },
    { value: 0, angleDegrees: 0 },
    { value: 10, angleDegrees: -18 },
    { value: 20, angleDegrees: -36 },
    { value: 40, angleDegrees: -54 },
    { value: 100, angleDegrees: -135 }
  ],
  tickValues: [
    -50, -45, -40, -35, -30, -25, -20, -15, -10, -5,
    0, 10, 20, 30, 40, 50, 60, 70, 80, 90, 100
  ],
  labelValues: [-40, -30, -20, 0, 10, 20, 40, 50, 60, 70, 100]
};

const DISCHARGE_PRESSURE_SCALE: TelemetryDialScale = {
  stops: [
    { value: 0, angleDegrees: 150 },
    { value: 100, angleDegrees: 90 },
    { value: 200, angleDegrees: 0 },
    { value: 300, angleDegrees: -90 },
    { value: 500, angleDegrees: -150 }
  ],
  tickValues: [
    0, 25, 50, 75, 100, 125, 150, 175, 200, 225, 250, 275, 300, 350, 400, 450, 500
  ],
  labelValues: [0, 100, 150, 200, 250, 300, 400, 500],
  majorTickValues: [0, 100, 150, 200, 250, 300, 400, 500],
  smoothArc: true
};

const DISCHARGE_PRESSURE_ZONES: TelemetryDialZone[] = [
  {
    from: 0,
    to: 100,
    color: '#f4fbff',
    label: '0–100 PSI white'
  },
  {
    from: 100,
    to: 150,
    color: '#b8f27a',
    label: '100–150 PSI light green'
  },
  {
    from: 150,
    to: 250,
    color: '#59c36a',
    label: '150–250 PSI normal'
  },
  {
    from: 250,
    to: 300,
    color: '#f59e0b',
    label: '250–300 PSI orange'
  },
  {
    from: 300,
    to: 400,
    color: '#facc15',
    label: '300–400 PSI caution'
  },
  {
    from: 400,
    to: 500,
    color: '#ef4444',
    label: '400–500 PSI high'
  }
];

const SUCTION_PRESSURE_ZONES: TelemetryDialZone[] = [
  {
    from: 0,
    to: 40,
    color: '#82d568',
    label: '0–40 PSI normal'
  },
  {
    from: 5,
    to: 10,
    color: '#79d7ff',
    label: '5–10 PSI light blue'
  },
  {
    from: 0,
    to: 5,
    color: '#1e5fa8',
    label: '0–5 PSI dark blue'
  },
  {
    from: -5,
    to: 0,
    color: '#cbd7de',
    label: '−5–0 PSI platinum',
    effect: 'platinum'
  },
  {
    from: -10,
    to: -5,
    color: '#facc15',
    label: '−10–−5 PSI caution'
  },
  {
    from: -14.7,
    to: -10,
    color: '#ef4444',
    label: '−14.7–−10 PSI low'
  },
  {
    from: 100,
    to: 150,
    color: '#facc15',
    label: '100–150 PSI caution'
  },
  {
    from: 150,
    to: 300,
    color: '#ef4444',
    label: '150–300 PSI high'
  }
];

const SUCTION_PRESSURE_SCALE: TelemetryDialScale = {
  stops: [
    { value: -14.7, angleDegrees: 150 },
    { value: -10, angleDegrees: 120 },
    { value: -5, angleDegrees: 90 },
    { value: 0, angleDegrees: 60 },
    { value: 10, angleDegrees: 0 },
    { value: 20, angleDegrees: -30 },
    { value: 40, angleDegrees: -60 },
    { value: 50, angleDegrees: -75 },
    { value: 60, angleDegrees: -90 },
    { value: 100, angleDegrees: -105 },
    { value: 150, angleDegrees: -135 },
    { value: 300, angleDegrees: -165 }
  ],
  tickValues: [
    -14.7, -14, -13, -12, -11, -10, -9, -8, -7, -6, -5, -4, -3, -2, -1,
    0, 5, 10, 15, 20, 30, 40, 50, 60, 100, 150, 300
  ],
  labelValues: [-14.7, -10, -5, 0, 5, 10, 15, 20, 30, 40, 50, 60, 100, 150, 300],
  majorTickValues: [-14.7, -10, -5, 0, 5, 10, 15, 20, 30, 40, 50, 60, 100, 150, 300],
  smoothArc: true
};

type FastTelemetryState = {
  status: 'idle' | 'loading' | 'ready' | 'error';
  fetchedAt: string | null;
  error: string | null;
};

type WeatherState = {
  status: 'loading' | 'ready' | 'error';
  data: SiteWeatherData | null;
  error: string | null;
};

type VariantSelection = 'unconfirmed' | string;
type VoltageSelection = 'unconfirmed' | '200-220' | '208-230' | '380' | '460' | '575';
type FrequencySelection = 'unconfirmed' | 50 | 60;
type AmbientMode = 'automatic' | 'manual';

type UnitConfigurationDraft = {
  refrigerant: string;
  variant: VariantSelection;
  voltage: VoltageSelection;
  frequencyHz: FrequencySelection;
};

type ConfigurationDraft = {
  arrangement: CondenserArrangementSelection;
  solvent: ProcessSolventSelection;
  units: Record<string, UnitConfigurationDraft>;
  ambientMode: AmbientMode;
  manualAmbientF: number;
  manualSuctionF: number;
  manualSuctionValidated: boolean;
};

type NumericSignal = {
  value: number;
  point: TelemetryPoint;
  isFresh: boolean;
};

type BooleanSignal = {
  value: boolean;
  point: TelemetryPoint;
  isFresh: boolean;
};

type AssetSignals = {
  sensorStatus: Partial<Record<'temperature' | 'highPressure' | 'lowPressure' | 'compressorAmps' | 'pumpAmps', SensorStatus>>;
  temperature: NumericSignal | null;
  highPressure: NumericSignal | null;
  lowPressure: NumericSignal | null;
  compressorAmps: NumericSignal | null;
  pumpAmps: NumericSignal | null;
  compressorRuntimeMinutes: NumericSignal | null;
  setpoint: NumericSignal | null;
  inletAir: NumericSignal | null;
  suctionSaturation: NumericSignal | null;
  realPowerKw: NumericSignal | null;
  running: BooleanSignal | null;
  systemOn: BooleanSignal | null;
  compressorOutput: BooleanSignal | null;
  pumpOutput: BooleanSignal | null;
  solenoidOutput: BooleanSignal | null;
  highPressureStop: BooleanSignal | null;
  ambiguousAliasCount: number;
};

type CandidateEvaluation = {
  variant: CondenserCatalogVariant;
  evaluation: RussellUnitCapacityEvaluation;
};

type CapacityRange = {
  minimumBtuPerHour: number;
  maximumBtuPerHour: number;
};

type AssetAnalysis = {
  asset: CondenserAsset;
  catalog: CondenserCatalogRecord;
  signals: AssetSignals;
  ambientTemperatureF: number;
  ambientSource: AmbientTemperatureSource;
  suctionTemperatureF: number;
  suctionSource: SuctionTemperatureSource;
  evaluations: CandidateEvaluation[];
  capacityRange: CapacityRange | null;
  configuration: UnitConfigurationDraft;
  selectedVariants: CondenserCatalogVariant[];
  capacityBlockedReason: string | null;
  suctionAxisValidated: boolean;
  operatingPointCapturedAt?: string;
};

const DEFAULT_TELEMETRY_REFRESH_MS = 15_000;
const LIVE_TELEMETRY_REFRESH_MS = 2_000;
const LIVE_TELEMETRY_MAX_MS = 60 * 60_000;
const WEATHER_REFRESH_MS = 5 * 60_000;
const SIGNAL_STALE_MS = 5 * 60_000;
const CONTROLLER_HEARTBEAT_MS = 15_000;
const CONTROLLER_HEARTBEAT_STALE_MS = 45_000;
const SIGNAL_FUTURE_TOLERANCE_MS = 60_000;
const BTU_PER_TON_HOUR = 12_000;
const numberFormatter = new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 });
const oneDecimalFormatter = new Intl.NumberFormat('en-US', {
  minimumFractionDigits: 1,
  maximumFractionDigits: 1
});

function signalIsFresh(
  point: TelemetryPoint,
  referenceTimestamp: string | null,
  maximumAgeMs = SIGNAL_STALE_MS
): boolean {
  if (!allowsCurrentReading(point)) return false;
  const capturedAt = Date.parse(point.latestTimestamp);
  const referenceTime = referenceTimestamp ? Date.parse(referenceTimestamp) : Date.now();

  if (!Number.isFinite(capturedAt) || !Number.isFinite(referenceTime)) return false;
  return (
    referenceTime - capturedAt <= maximumAgeMs &&
    capturedAt - referenceTime <= SIGNAL_FUTURE_TOLERANCE_MS
  );
}

// Keep the signed PAC sample for history. Only normalize a negative zero
// on Royle Oil's one-decimal current gauges, never a missing reading.
function currentDialValue(siteId: string, amps: number | null): number | null {
  return siteId === 'site-salinas' && amps !== null && amps < 0 && amps > -0.05 ? 0 : amps;
}

function pointNumber(point: TelemetryPoint | undefined, referenceTimestamp: string | null): NumericSignal | null {
  if (!point || !allowsCurrentReading(point)) return null;

  const value =
    typeof point.latestValue === 'number'
      ? point.latestValue
      : typeof point.latestValue === 'string' && point.latestValue.trim() !== ''
        ? Number(point.latestValue)
        : null;

  return value !== null && Number.isFinite(value)
    ? { value, point, isFresh: signalIsFresh(point, referenceTimestamp) }
    : null;
}

function pointBoolean(point: TelemetryPoint | undefined, referenceTimestamp: string | null): BooleanSignal | null {
  if (!point || !allowsCurrentReading(point)) return null;
  const value = point.latestValue;
  const isFresh = signalIsFresh(point, referenceTimestamp);

  if (typeof value === 'boolean') return { value, point, isFresh };
  if (typeof value === 'number') {
    const command = point.quality === undefined ? value !== 0 : numericCommand(value);
    return command === null ? null : { value: command, point, isFresh };
  }
  if (typeof value === 'string') {
    const normalized = value.trim().toLowerCase();
    if (['true', '1', 'on', 'running'].includes(normalized)) return { value: true, point, isFresh };
    if (['false', '0', 'off', 'stopped'].includes(normalized)) return { value: false, point, isFresh };
  }

  return null;
}

function signalsForChannel(
  points: TelemetryPoint[],
  channel: string,
  referenceTimestamp: string | null,
  telemetryDeviceId?: string | null
): AssetSignals {
  const prefix = channel.toLowerCase();
  const scopedPoints = telemetryDeviceId
    ? points.filter((point) => point.deviceId === telemetryDeviceId)
    : points;
  const temperature = resolveSensorPoint(scopedPoints, [`${prefix}_temperature_f`, `${prefix}_temperature_c`, `${prefix}_temperature`, `${prefix}_ai_temperature`]);
  const highPressure = resolveSensorPoint(scopedPoints, [`${prefix}_high_pressure`, `${prefix}_high_pressure_psi`, `${prefix}_highside_pressure`, `${prefix}_ai_high_pressure`]);
  const lowPressure = resolveSensorPoint(scopedPoints, [`${prefix}_low_pressure`, `${prefix}_low_pressure_psi`, `${prefix}_lowside_pressure`, `${prefix}_ai_low_pressure`]);
  const compressorAmps = resolveSensorPoint(scopedPoints, [
    `${prefix}compressoramps`,
    `${prefix}_compressor_amps`,
    `${prefix}_compressoramps`,
    `${prefix}_ai_compressor_amps`,
    `${prefix}_amps`
  ]);
  const pumpAmps = resolveSensorPoint(scopedPoints, [
    `${prefix}_pump_amps`,
    `${prefix}_pumpamps`,
    `${prefix}_ai_pump_amps`
  ]);
  const inletAir = resolveTelemetryPoint(scopedPoints, [
    `${prefix}_condenser_inlet_air_f`,
    `${prefix}_condenser_inlet_temp_f`,
    `${prefix}_inlet_air_temp_f`,
    `${prefix}_inlet_air_temperature_f`,
    `${prefix}_condenser_entering_air_f`,
    `${prefix}_entering_air_temp_f`
  ]);
  const suctionSaturation = resolveTelemetryPoint(scopedPoints, [
    `${prefix}_suction_saturation_temp_f`,
    `${prefix}_saturated_suction_temp_f`,
    `${prefix}_sst_f`
  ]);
  const realPowerKw = resolveTelemetryPoint(scopedPoints, [`${prefix}_compressor_kw`, `${prefix}_real_power_kw`, `${prefix}_total_kw`]);
  const compressorRuntimeMinutes = resolveTelemetryPoint(scopedPoints, [`${prefix}_compressor_runtime_min`]);
  const setpoint = resolveTelemetryPoint(scopedPoints, [`${prefix}_setpoint_c`, `${prefix}_setpoint`]);
  const running = resolveTelemetryPoint(scopedPoints, [`${prefix}_chiller_run`, `${prefix}_compressor_run`]);
  const systemOn = resolveTelemetryPoint(scopedPoints, [`${prefix}_system_on`]);
  const compressorOutput = resolveTelemetryPoint(scopedPoints, [
    `${prefix}_compressor_output`,
    `${prefix}_do_compressor`,
    `${prefix}_doCompressor`
  ]);
  const pumpOutput = resolveTelemetryPoint(scopedPoints, [
    `${prefix}_pump_output`,
    `${prefix}_pump_run_output`,
    `${prefix}_do_pump_run`,
    `${prefix}_doPumpRun`
  ]);
  const solenoidOutput = resolveTelemetryPoint(scopedPoints, [
    `${prefix}_solenoid_output`,
    `${prefix}_do_solenoid`,
    `${prefix}_doSolenoid`
  ]);
  const highPressureStop = resolveTelemetryPoint(scopedPoints, [`${prefix}_high_pressure_stop`]);
  const matches = [
    temperature,
    highPressure,
    lowPressure,
    compressorAmps,
    pumpAmps,
    compressorRuntimeMinutes,
    setpoint,
    inletAir,
    suctionSaturation,
    realPowerKw,
    running,
    systemOn,
    compressorOutput,
    pumpOutput,
    solenoidOutput,
    highPressureStop
  ];

  return {
    sensorStatus: {
      temperature: temperature.status,
      highPressure: highPressure.status,
      lowPressure: lowPressure.status,
      compressorAmps: compressorAmps.status,
      pumpAmps: pumpAmps.status
    },
    // The deployed keys end in `_c`, but the user verified that their raw readings are Fahrenheit.
    temperature: pointNumber(temperature.point, referenceTimestamp),
    highPressure: pointNumber(highPressure.point, referenceTimestamp),
    lowPressure: pointNumber(lowPressure.point, referenceTimestamp),
    compressorAmps: pointNumber(compressorAmps.point, referenceTimestamp),
    pumpAmps: pointNumber(pumpAmps.point, referenceTimestamp),
    compressorRuntimeMinutes: pointNumber(compressorRuntimeMinutes.point, referenceTimestamp),
    setpoint: pointNumber(setpoint.point, referenceTimestamp),
    inletAir: pointNumber(inletAir.point, referenceTimestamp),
    suctionSaturation: pointNumber(suctionSaturation.point, referenceTimestamp),
    realPowerKw: pointNumber(realPowerKw.point, referenceTimestamp),
    running: pointBoolean(running.point, referenceTimestamp),
    systemOn: pointBoolean(systemOn.point, referenceTimestamp),
    compressorOutput: pointBoolean(compressorOutput.point, referenceTimestamp),
    pumpOutput: pointBoolean(pumpOutput.point, referenceTimestamp),
    solenoidOutput: pointBoolean(solenoidOutput.point, referenceTimestamp),
    highPressureStop: pointBoolean(highPressureStop.point, referenceTimestamp),
    ambiguousAliasCount: matches.filter((match) => match.ambiguous).length
  };
}

function finiteOrNull(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function sanitizeConfigurationDraft(
  value: unknown,
  fallback: ConfigurationDraft,
  equipmentRecord: SiteEquipmentRecord,
  catalogs: readonly CondenserCatalogRecord[],
  fallbackCatalog: CondenserCatalogRecord
): ConfigurationDraft {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return fallback;

  const candidate = value as Record<string, unknown>;
  const arrangement =
    typeof candidate.arrangement === 'string' &&
    equipmentRecord.selectionOptions.condenserArrangement.some((option) => option.value === candidate.arrangement)
      ? (candidate.arrangement as CondenserArrangementSelection)
      : fallback.arrangement;
  const solvent =
    typeof candidate.solvent === 'string' &&
    equipmentRecord.selectionOptions.processSolvent.some((option) => option.value === candidate.solvent)
      ? (candidate.solvent as ProcessSolventSelection)
      : fallback.solvent;
  const candidateUnits =
    candidate.units && typeof candidate.units === 'object' && !Array.isArray(candidate.units)
      ? (candidate.units as Record<string, unknown>)
      : {};
  const units = Object.fromEntries(
    Object.entries(fallback.units).map(([assetId, fallbackUnit]) => {
      const asset = equipmentRecord.processSystems
        .flatMap((system) => system.condensers)
        .find((condenser) => condenser.assetId === assetId);
      const catalog = catalogs.find((candidate) => candidate.catalogRecordId === asset?.catalogRecordId) ?? fallbackCatalog;
      const rawUnit =
        candidateUnits[assetId] && typeof candidateUnits[assetId] === 'object' && !Array.isArray(candidateUnits[assetId])
          ? (candidateUnits[assetId] as Record<string, unknown>)
          : {};
      const refrigerant =
        typeof rawUnit.refrigerant === 'string' && [catalog.refrigerant, 'other'].includes(rawUnit.refrigerant)
          ? rawUnit.refrigerant
          : fallbackUnit.refrigerant;
      const variant =
        typeof rawUnit.variant === 'string' &&
        (rawUnit.variant === 'unconfirmed' ||
          catalog.modelVariants.some((catalogVariant) => catalogVariant.catalogVariantId === rawUnit.variant))
          ? rawUnit.variant
          : fallbackUnit.variant;
      const frequencyHz: FrequencySelection =
        rawUnit.frequencyHz === 50 || rawUnit.frequencyHz === 60
          ? rawUnit.frequencyHz
          : 'unconfirmed';
      const allowedVoltages: VoltageSelection[] =
        frequencyHz === 50
          ? ['unconfirmed', '200-220', '380']
          : frequencyHz === 60
            ? ['unconfirmed', '208-230', '460', '575']
            : ['unconfirmed'];
      const voltage =
        typeof rawUnit.voltage === 'string' && allowedVoltages.includes(rawUnit.voltage as VoltageSelection)
          ? (rawUnit.voltage as VoltageSelection)
          : 'unconfirmed';

      return [assetId, { refrigerant, variant, voltage, frequencyHz } satisfies UnitConfigurationDraft];
    })
  );
  const ambientMode = candidate.ambientMode === 'automatic' || candidate.ambientMode === 'manual'
    ? candidate.ambientMode
    : fallback.ambientMode;
  const manualAmbientF =
    typeof candidate.manualAmbientF === 'number' &&
    Number.isFinite(candidate.manualAmbientF) &&
    candidate.manualAmbientF >= -100 &&
    candidate.manualAmbientF <= 200
      ? candidate.manualAmbientF
      : fallback.manualAmbientF;
  const manualSuctionF =
    typeof candidate.manualSuctionF === 'number' &&
    Number.isFinite(candidate.manualSuctionF) &&
    candidate.manualSuctionF >= -100 &&
    candidate.manualSuctionF <= 100
      ? candidate.manualSuctionF
      : fallback.manualSuctionF;
  const manualSuctionValidated = candidate.manualSuctionValidated === true;

  return {
    arrangement,
    solvent,
    units,
    ambientMode,
    manualAmbientF,
    manualSuctionF,
    manualSuctionValidated
  };
}

function capacityRange(evaluations: CandidateEvaluation[]): CapacityRange | null {
  const values = evaluations
    .map(({ evaluation }) => evaluation.derivedCapacity?.capacityBtuPerHour ?? null)
    .filter((value): value is number => value !== null);

  if (!values.length) return null;

  return {
    minimumBtuPerHour: Math.min(...values),
    maximumBtuPerHour: Math.max(...values)
  };
}

function formatCapacityRange(range: CapacityRange | null): string {
  if (!range) return 'Not available';
  if (Math.abs(range.maximumBtuPerHour - range.minimumBtuPerHour) < 1) {
    return `${numberFormatter.format(range.minimumBtuPerHour)} BTU/h`;
  }
  return `${numberFormatter.format(range.minimumBtuPerHour)}-${numberFormatter.format(range.maximumBtuPerHour)} BTU/h`;
}

function formatTonsRange(range: CapacityRange | null): string {
  if (!range) return 'Waiting for valid conditions';
  const minimum = range.minimumBtuPerHour / BTU_PER_TON_HOUR;
  const maximum = range.maximumBtuPerHour / BTU_PER_TON_HOUR;
  if (Math.abs(maximum - minimum) < 0.01) return `${oneDecimalFormatter.format(minimum)} tons`;
  return `${oneDecimalFormatter.format(minimum)}-${oneDecimalFormatter.format(maximum)} tons`;
}

function formatValue(value: number | null, suffix = '', digits = 0): string {
  if (value === null) return '--';
  return `${value.toLocaleString('en-US', {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits
  })}${suffix}`;
}

function formatNumericRange(values: number[]): string {
  if (!values.length) return '--';
  const minimum = Math.min(...values);
  const maximum = Math.max(...values);
  return minimum === maximum ? `${minimum}` : `${minimum}-${maximum}`;
}

function formatTimestamp(value: string | null, includeSeconds = false): string {
  if (!value) return 'Not available';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return 'Not available';
  return date.toLocaleString([], {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    ...(includeSeconds ? { second: '2-digit' as const } : {})
  });
}

function formatObservationAge(minutes: number | null): string {
  if (minutes === null) return 'Age unavailable';
  if (minutes < 1) return 'Less than a minute old';
  if (minutes === 1) return '1 minute old';
  if (minutes < 60) return `${minutes} minutes old`;
  const hours = Math.floor(minutes / 60);
  const remainingMinutes = minutes % 60;
  return `${hours}h${remainingMinutes ? ` ${remainingMinutes}m` : ''} old`;
}

function formatRuntimeMinutes(value: number | null): string {
  if (value === null) return 'Not available';
  const minutes = Math.max(0, Math.round(value));
  return `${Math.floor(minutes / 60).toLocaleString()}h ${minutes % 60}m`;
}

function unitHasCurrentTelemetry(signals: AssetSignals): boolean {
  return [
    signals.temperature,
    signals.highPressure,
    signals.lowPressure,
    signals.compressorAmps,
    signals.pumpAmps,
    signals.running,
    signals.systemOn
  ].some((signal) => signal?.isFresh === true);
}

function signalDetail(signal: NumericSignal | null, normalDetail: string, feedUnavailable = false): string {
  if (!signal) return normalDetail;
  const captured = formatTimestamp(signal.point.latestTimestamp);
  if (feedUnavailable) return `Last known - ${captured}`;
  return signal.isFresh ? `${normalDetail} - ${captured}` : `Stale reading - ${captured}`;
}

function variantName(variant: CondenserCatalogVariant): string {
  return `${variant.compressor.manufacturer} ${variant.compressor.technology} ${variant.fixedSpecifications.nominalHorsepower} HP`;
}

function compressorModelName(variant: CondenserCatalogVariant): string {
  return variant.compressor.manufacturer === 'Copeland' &&
    variant.compressor.technology === 'Discus' &&
    variant.compressor.model === '4DJNF76KE'
    ? '4DJNF-76KE'
    : variant.compressor.model;
}

function compressorDisplayName(variant: CondenserCatalogVariant): string {
  return `${variantName(variant)} ${compressorModelName(variant)}`;
}

function capacityStatusText(evaluations: CandidateEvaluation[]): string {
  if (evaluations.some(({ evaluation }) => evaluation.status === 'ok')) {
    return evaluations.some(
      ({ evaluation }) => evaluation.quality.tableLookup === 'bilinear_interpolation'
    )
      ? 'Interpolated inside Russell envelope'
      : 'Exact Russell rating point';
  }

  const status = evaluations[0]?.evaluation.status;
  if (status === 'outside_published_envelope') return 'Conditions outside the published 90-110 °F envelope';
  if (status === 'unvalidated_suction_axis') return 'Suction-temperature input is not validated';
  if (status === 'unsupported_frequency') return 'Frequency is not supported by this table';
  return 'A valid model and operating point are required';
}

function suctionSourceLabel(source: SuctionTemperatureSource, solvent: ProcessSolventSelection): string {
  if (source === 'validated_pressure_temperature_conversion') return 'Pressure-derived saturated suction';
  if (source === 'validated_manufacturer_axis_sensor') return 'Suction-temperature sensor';
  if (source === 'process_fluid_temperature_estimate') {
    return `${solvent === 'ethanol' ? 'Ethanol' : 'Process-fluid'} temperature fallback`;
  }
  if (source === 'manual_entry') return 'Manual fallback';
  return 'Unknown source';
}

function MetricTile({ icon, label, value, detail }: { icon: ReactNode; label: string; value: string; detail: string }) {
  return (
    <article className="salinas-dashboard__metric-tile">
      <span className="salinas-dashboard__metric-icon">{icon}</span>
      <div>
        <p>{label}</p>
        <strong>{value}</strong>
        <small>{detail}</small>
      </div>
    </article>
  );
}

function DataStatus({ available, children }: { available: boolean; children: ReactNode }) {
  return (
    <span className={`salinas-dashboard__data-status ${available ? 'is-ready' : 'is-pending'}`}>
      {available ? <CheckCircle2 size={14} /> : <CircleAlert size={14} />}
      {children}
    </span>
  );
}

function TelemetryRefreshCountdown({
  dueAt,
  intervalMs,
  live
}: {
  dueAt: number | null;
  intervalMs: number;
  live: boolean;
}) {
  const [remainingMs, setRemainingMs] = useState(intervalMs);

  useEffect(() => {
    function updateRemaining() {
      setRemainingMs(dueAt === null ? intervalMs : Math.max(0, dueAt - Date.now()));
    }

    updateRemaining();
    const timer = window.setInterval(updateRemaining, 100);
    return () => window.clearInterval(timer);
  }, [dueAt, intervalMs]);

  const secondsRemaining = Math.max(0, Math.ceil(remainingMs / 1000));
  const progress = Math.max(0, Math.min(1, remainingMs / intervalMs));
  const ringStyle = {
    '--telemetry-countdown-progress': `${progress * 360}deg`
  } as CSSProperties;

  return (
    <span
      className={`salinas-dashboard__refresh-label salinas-dashboard__countdown${live ? ' is-live' : ''}`}
      role="timer"
      aria-label={`Telemetry refreshes in ${secondsRemaining} seconds`}
    >
      <span className="salinas-dashboard__countdown-ring" style={ringStyle} aria-hidden="true">
        <b>{secondsRemaining}</b>
      </span>
      <span className="salinas-dashboard__countdown-copy">
        <strong>{live ? 'Live telemetry refresh' : 'Next telemetry refresh'}</strong>
        <small>in {secondsRemaining} second{secondsRemaining === 1 ? '' : 's'}</small>
      </span>
    </span>
  );
}

export function SiteEquipmentDashboard({
  siteId,
  siteName,
  siteDeviceIds = [],
  equipmentRecord,
  catalog,
  catalogs,
  facilityAddress,
  view = 'overview',
  initialConfiguration = null,
  equipmentStorageReady = false,
  initialTelemetry = null,
  canEdit = false
}: {
  siteId: string;
  siteName: string;
  siteDeviceIds?: readonly string[];
  equipmentRecord: SiteEquipmentRecord;
  catalog: CondenserCatalogRecord;
  catalogs?: readonly CondenserCatalogRecord[];
  facilityAddress?: FacilityAddress;
  view?: 'overview' | 'connectivity' | 'specs';
  initialConfiguration?: StoredEquipmentConfiguration | null;
  equipmentStorageReady?: boolean;
  initialTelemetry?: { points: TelemetryPoint[]; fetchedAt: string } | null;
  canEdit?: boolean;
}) {
  const system = equipmentRecord.processSystems[0];
  const availableCatalogs = useMemo(
    () => catalogs?.length ? catalogs : [catalog],
    [catalog, catalogs]
  );
  const equipmentSelectionPending = equipmentRecord.recordStatus === 'base_template_pending';
  const facilityAddressLabel = facilityAddress && hasCompleteFacilityAddress(facilityAddress)
    ? formatFacilityAddress(facilityAddress)
    : null;
  const condenserCount = system.condensers.length;
  const horsepowerValues = [...new Set(system.condensers.map((asset) => asset.nominalHorsepower).filter((value) => value > 0))];
  const refrigerants = [...new Set(system.condensers
    .map((asset) => asset.refrigerant)
    .filter((value) => value && !['unconfirmed', 'pending'].includes(value.toLowerCase())))];
  const overviewChips = [
    horsepowerValues.length === 1
      ? `${condenserCount} × ${horsepowerValues[0]} HP`
      : `${condenserCount} condenser${condenserCount === 1 ? '' : 's'}`,
    system.condenserArrangement.displayName,
    refrigerants.join(' / ') || 'Refrigerant pending',
    system.processSolvent.displayName
  ];
  const defaultDraft: ConfigurationDraft = {
    arrangement: system.condenserArrangement.selection,
    solvent: system.processSolvent.selection,
    units: Object.fromEntries(
      system.condensers.map((asset) => [
        asset.assetId,
        {
          refrigerant: asset.refrigerant,
          variant: asset.catalogVariantId ?? 'unconfirmed',
          voltage: 'unconfirmed',
          frequencyHz: 'unconfirmed'
        } satisfies UnitConfigurationDraft
      ])
    ),
    ambientMode: 'automatic',
    manualAmbientF: 95,
    manualSuctionF: -20,
    manualSuctionValidated: false
  };
  const storageKey = `permacool:equipment-draft:${siteId}`;
  const {
    draft,
    setDraft,
    saveState: equipmentSaveState,
    save: saveEquipmentChanges,
    hasUnsavedChanges: hasUnsavedEquipmentChanges
  } = useSiteEquipmentConfiguration<ConfigurationDraft>({
    siteId,
    kind: 'salinas',
    storageKey,
    initialConfiguration,
    defaultValue: defaultDraft,
    normalize: (value) => sanitizeConfigurationDraft(value, defaultDraft, equipmentRecord, availableCatalogs, catalog),
    canEdit,
    storageReady: equipmentStorageReady
  });
  const [telemetry, setTelemetry] = useState<TelemetryState>({
    status: 'loading',
    points: [],
    source: null,
    fetchedAt: null,
    error: null
  });
  const [telemetryRefreshVersion, setTelemetryRefreshVersion] = useState(0);
  const [telemetryRefreshDueAt, setTelemetryRefreshDueAt] = useState<number | null>(null);
  const [standardTelemetryFetchedAt, setStandardTelemetryFetchedAt] = useState<string | null>(null);
  const [fastTelemetryRefreshDueAt, setFastTelemetryRefreshDueAt] = useState<number | null>(null);
  const [fastTelemetry, setFastTelemetry] = useState<FastTelemetryState>({
    status: 'idle',
    fetchedAt: null,
    error: null
  });
  const [facilityLiveUntil, setFacilityLiveUntil] = useState(0);
  const [dialDemoTick, setDialDemoTick] = useState(0);
  const [weather, setWeather] = useState<WeatherState>({ status: 'loading', data: null, error: null });
  const liveTelemetryActive = facilityLiveUntil > Date.now();
  const localDialDemoEnabled = process.env.NODE_ENV === 'development' && siteId !== 'site-golddrop';

  // Seed immediately on hydration, before waiting for any browser telemetry request.
  // This also keeps locale-dependent timestamp text consistent during hydration.
  useEffect(() => {
    if (!initialTelemetry) return;
    setTelemetry(current => current.source !== null ? current : {
      status: 'ready', points: initialTelemetry.points, source: 'saved-database',
      fetchedAt: initialTelemetry.fetchedAt, error: null
    });
  }, [initialTelemetry]);

  useEffect(() => {
    if (!localDialDemoEnabled) return;
    const timer = window.setInterval(
      () => setDialDemoTick((current) => current + 1),
      1_800
    );
    return () => window.clearInterval(timer);
  }, [localDialDemoEnabled]);

  useEffect(() => {
    let mounted = true;
    let requestInFlight = false;

    async function loadTelemetry() {
      if (requestInFlight) return;
      requestInFlight = true;
      if (mounted) setTelemetryRefreshDueAt(Date.now() + DEFAULT_TELEMETRY_REFRESH_MS);
      try {
        const response = await fetch(`/api/sites/${siteId}/telemetry`, { cache: 'no-store' });
        const payload = (await response.json()) as {
          points?: unknown;
          source?: unknown;
          fetchedAt?: unknown;
          error?: unknown;
        };
        if (!response.ok) throw new Error(typeof payload.error === 'string' ? payload.error : 'Telemetry request failed.');
        if (!Array.isArray(payload.points)) throw new Error('Telemetry response did not include a points array.');
        if (!mounted) return;
        const fetchedAt = typeof payload.fetchedAt === 'string' ? payload.fetchedAt : new Date().toISOString();
        setTelemetry((current) => ({
          status: 'ready',
          points: mergeTelemetryPoints(current.points, payload.points as TelemetryPoint[]),
          source: typeof payload.source === 'string' ? payload.source : 'unknown',
          fetchedAt,
          error: null
        }));
        setStandardTelemetryFetchedAt(fetchedAt);
      } catch (error) {
        if (!mounted) return;
        const fetchedAt = new Date().toISOString();
        setTelemetry((current) => ({
          ...current,
          status: 'error',
          points: current.points.map(point => point.quality === undefined ? point : { ...point, quality: 'unknown' }),
          fetchedAt,
          error: error instanceof Error ? error.message : 'Telemetry unavailable.'
        }));
        setStandardTelemetryFetchedAt(fetchedAt);
      } finally {
        requestInFlight = false;
      }
    }

    void loadTelemetry();
    const timer = window.setInterval(loadTelemetry, DEFAULT_TELEMETRY_REFRESH_MS);
    return () => {
      mounted = false;
      window.clearInterval(timer);
    };
  }, [siteId, telemetryRefreshVersion]);

  useEffect(() => {
    if (!liveTelemetryActive) {
      setFastTelemetryRefreshDueAt(null);
      setFastTelemetry((current) => ({
        ...current,
        status: 'idle',
        error: null
      }));
      return;
    }

    let mounted = true;
    let requestInFlight = false;

    async function loadFastTelemetry() {
      if (requestInFlight) return;
      requestInFlight = true;
      if (mounted) {
        setFastTelemetryRefreshDueAt(Date.now() + LIVE_TELEMETRY_REFRESH_MS);
        setFastTelemetry((current) => ({
          ...current,
          status: current.fetchedAt ? 'ready' : 'loading',
          error: null
        }));
      }

      try {
        const response = await fetch(`/api/sites/${siteId}/telemetry?scope=fast`, { cache: 'no-store' });
        const payload = (await response.json()) as {
          points?: unknown;
          source?: unknown;
          fetchedAt?: unknown;
          error?: unknown;
        };
        if (!response.ok) throw new Error(typeof payload.error === 'string' ? payload.error : 'Fast telemetry request failed.');
        if (!Array.isArray(payload.points)) throw new Error('Fast telemetry response did not include a points array.');
        if (!mounted) return;

        const fetchedAt = typeof payload.fetchedAt === 'string' ? payload.fetchedAt : new Date().toISOString();
        const incomingPoints = payload.points as TelemetryPoint[];
        setTelemetry((current) => ({
          ...current,
          status: 'ready',
          points: mergeTelemetryPoints(current.points, incomingPoints),
          source: typeof payload.source === 'string' ? payload.source : current.source,
          fetchedAt,
          error: null
        }));
        setFastTelemetry({
          status: 'ready',
          fetchedAt,
          error: null
        });
      } catch (error) {
        if (!mounted) return;
        setFastTelemetry({
          status: 'error',
          fetchedAt: new Date().toISOString(),
          error: error instanceof Error ? error.message : 'Fast telemetry unavailable.'
        });
      } finally {
        requestInFlight = false;
      }
    }

    void loadFastTelemetry();
    const timer = window.setInterval(loadFastTelemetry, LIVE_TELEMETRY_REFRESH_MS);
    return () => {
      mounted = false;
      window.clearInterval(timer);
    };
  }, [liveTelemetryActive, siteId, telemetryRefreshVersion]);

  useEffect(() => {
    if (!liveTelemetryActive) return;

    const timer = window.setTimeout(() => {
      setFacilityLiveUntil(0);
    }, Math.max(0, facilityLiveUntil - Date.now()) + 50);

    return () => window.clearTimeout(timer);
  }, [facilityLiveUntil, liveTelemetryActive]);

  useEffect(() => {
    let mounted = true;

    async function loadWeather() {
      try {
        const response = await fetch(`/api/sites/${siteId}/weather`, { cache: 'no-store' });
        const payload = (await response.json()) as SiteWeatherData & { error?: string };
        if (!response.ok) throw new Error(payload.error ?? 'Weather request failed.');
        if (!mounted) return;
        setWeather({ status: 'ready', data: payload, error: null });
      } catch (error) {
        if (!mounted) return;
        setWeather({
          status: 'error',
          data: null,
          error: error instanceof Error ? error.message : 'Weather unavailable.'
        });
      }
    }

    void loadWeather();
    const timer = window.setInterval(loadWeather, WEATHER_REFRESH_MS);
    return () => {
      mounted = false;
      window.clearInterval(timer);
    };
  }, [siteId]);

  const catalogByRecordId = useMemo(
    () => new Map(availableCatalogs.map((candidate) => [candidate.catalogRecordId, candidate])),
    [availableCatalogs]
  );
  const variantById = useMemo(
    () => new Map(availableCatalogs.flatMap((candidate) =>
      candidate.modelVariants.map((variant) => [variant.catalogVariantId, variant] as const)
    )),
    [availableCatalogs]
  );

  const analyses = useMemo<AssetAnalysis[]>(() => {
    return system.condensers.map((asset) => {
      const assetCatalog = catalogByRecordId.get(asset.catalogRecordId) ?? catalog;
      const configuration = draft.units[asset.assetId] ?? {
        refrigerant: asset.refrigerant,
        variant: 'unconfirmed',
        voltage: 'unconfirmed',
        frequencyHz: 'unconfirmed'
      };
      const signals = signalsForChannel(
        telemetry.points,
        asset.dashboardChannel,
        telemetry.fetchedAt,
        asset.telemetryDeviceId
      );
      const freshInletAir = signals.inletAir?.isFresh ? signals.inletAir : null;
      const freshSuctionSaturation = signals.suctionSaturation?.isFresh ? signals.suctionSaturation : null;
      const freshProcessTemperature = signals.temperature?.isFresh ? signals.temperature : null;
      const processTemperatureFallback =
        draft.solvent === 'ethanol' && asset.equipmentDuty !== 'freezer' ? freshProcessTemperature : null;
      const usedProcessTemperatureFallback =
        freshSuctionSaturation ? null : processTemperatureFallback;
      const observedAmbient = finiteOrNull(weather.data?.ambientFallback.temperatureF);
      const automaticAmbient = freshInletAir?.value ?? observedAmbient;
      const ambientTemperatureF =
        draft.ambientMode === 'automatic' && automaticAmbient !== null
          ? automaticAmbient
          : draft.manualAmbientF;
      const ambientSource: AmbientTemperatureSource =
        draft.ambientMode === 'manual'
          ? 'manual_entry'
          : freshInletAir
            ? 'condenser_entering_air_sensor'
            : observedAmbient !== null
              ? 'local_weather'
              : 'manual_entry';
      const suctionTemperatureF =
        freshSuctionSaturation?.value ??
        usedProcessTemperatureFallback?.value ??
        draft.manualSuctionF;
      const suctionSource: SuctionTemperatureSource = freshSuctionSaturation
        ? 'validated_manufacturer_axis_sensor'
        : usedProcessTemperatureFallback
          ? 'process_fluid_temperature_estimate'
          : 'manual_entry';
      const selectedVariant =
        configuration.variant === 'unconfirmed' ? undefined : variantById.get(configuration.variant);
      const selectedVariants = selectedVariant ? [selectedVariant] : [];
      const confirmedFrequency =
        configuration.frequencyHz === 50 || configuration.frequencyHz === 60
          ? configuration.frequencyHz
          : null;
      const suctionAxisValidated = Boolean(freshSuctionSaturation || draft.manualSuctionValidated);
      const hasUsableSuctionInput = Boolean(
        freshSuctionSaturation ||
        usedProcessTemperatureFallback ||
        draft.manualSuctionValidated
      );
      const contributingTimestamps = [
        freshInletAir?.point.latestTimestamp,
        freshSuctionSaturation?.point.latestTimestamp,
        usedProcessTemperatureFallback?.point.latestTimestamp,
        !freshInletAir && ambientSource === 'local_weather' ? weather.data?.observation.observedAt : undefined
      ].filter((value): value is string => Boolean(value));
      const parsedTimestamps = contributingTimestamps
        .map((value) => Date.parse(value))
        .filter((value) => Number.isFinite(value));
      const operatingPointCapturedAt = parsedTimestamps.length
        ? new Date(Math.min(...parsedTimestamps)).toISOString()
        : undefined;
      const hasCatalogReference = Boolean(asset.catalogVariantId || asset.catalogVariantCandidates.length);
      const capacityBlockedReason =
        !hasCatalogReference
          ? 'Select the installed condenser in Location Specs'
          : configuration.refrigerant !== assetCatalog.refrigerant
          ? `No ${configuration.refrigerant} manufacturer curve is loaded`
          : !selectedVariant
            ? 'Confirm the exact compressor model from this unit nameplate'
            : confirmedFrequency === null
              ? 'Confirm installed frequency from this unit nameplate'
              : !hasUsableSuctionInput
                ? asset.equipmentDuty === 'freezer'
                  ? 'Waiting for freezer suction temperature or a validated manual fallback'
                  : 'Waiting for suction temperature, ethanol temperature, or a validated manual fallback'
                : null;
      const evaluations =
        capacityBlockedReason === null && selectedVariant && confirmedFrequency !== null
          ? [
              {
                variant: selectedVariant,
                evaluation: evaluateRussellUnitCapacity(assetCatalog, {
                  unitId: asset.assetId,
                  active: true,
                  catalogVariantId: selectedVariant.catalogVariantId,
                  installedFrequencyHz: confirmedFrequency,
                  parallelGroupId: asset.parallelGroupId ?? undefined,
                  liveOperatingPoint: {
                    ambientTemperatureF,
                    suctionTemperatureF,
                    ambientSource,
                    suctionSource,
                    suctionAxisValidated,
                    capturedAt: operatingPointCapturedAt
                  }
                })
              }
            ]
          : [];

      return {
        asset,
        catalog: assetCatalog,
        signals,
        ambientTemperatureF,
        ambientSource,
        suctionTemperatureF,
        suctionSource,
        evaluations,
        capacityRange: capacityRange(evaluations),
        configuration,
        selectedVariants,
        capacityBlockedReason,
        suctionAxisValidated,
        operatingPointCapturedAt
      };
    });
  }, [catalog, catalogByRecordId, draft, system.condensers, telemetry.fetchedAt, telemetry.points, variantById, weather.data]);

  const siteUsesSharedProcessLoop = siteId === 'site-cannon-falls' || siteId === 'site-salinas';
  const sharedProcessLoop = useMemo(() => {
    if (!siteUsesSharedProcessLoop) return null;
    const preferred = analyses.find((analysis) => analysis.asset.dashboardChannel === 'CH1') ?? analyses[0];
    const firstSignal = <T,>(selector: (signals: AssetSignals) => T | null): T | null =>
      (preferred ? selector(preferred.signals) : null) ??
      analyses.map((analysis) => selector(analysis.signals)).find((signal): signal is T => signal !== null) ??
      null;

    // A flagged shared sensor must not fall through to a different channel.
    const temperatureSource = firstSignal((s) => s.temperature || s.sensorStatus.temperature ? s : null);
    const pumpSource = firstSignal((s) => s.pumpAmps || s.sensorStatus.pumpAmps ? s : null);
    return {
      temperature: temperatureSource?.temperature ?? null,
      temperatureStatus: temperatureSource?.sensorStatus.temperature,
      pumpAmps: pumpSource?.pumpAmps ?? null,
      pumpStatus: pumpSource?.sensorStatus.pumpAmps,
      pumpOutput: firstSignal((signals) => signals.pumpOutput),
      systemOn: firstSignal((signals) => signals.systemOn)
    };
  }, [analyses, siteUsesSharedProcessLoop]);

  const hasCurrentRunStates =
    telemetry.status === 'ready' &&
    analyses.every(
      (analysis) => Boolean(analysis.signals.running) && unitHasCurrentTelemetry(analysis.signals)
    );

  const exactParallelEvaluation = useMemo(() => {
    if (
      draft.arrangement !== 'multiple_parallel_same_system' ||
      analyses.some(
        (analysis) =>
          analysis.capacityBlockedReason !== null ||
          analysis.configuration.variant === 'unconfirmed' ||
          analysis.configuration.frequencyHz === 'unconfirmed' ||
          (
            !analysis.suctionAxisValidated &&
            analysis.suctionSource !== 'process_fluid_temperature_estimate'
          )
      )
    ) {
      return null;
    }
    const requests = analyses.map((analysis) => ({
      unitId: analysis.asset.assetId,
      active: hasCurrentRunStates ? Boolean(analysis.signals.running?.value) : true,
      catalogVariantId: analysis.configuration.variant,
      installedFrequencyHz: analysis.configuration.frequencyHz as 50 | 60,
      parallelGroupId: analysis.asset.parallelGroupId ?? undefined,
      liveOperatingPoint: {
        ambientTemperatureF: analysis.ambientTemperatureF,
        suctionTemperatureF: analysis.suctionTemperatureF,
        ambientSource: analysis.ambientSource,
        suctionSource: analysis.suctionSource,
        suctionAxisValidated: analysis.suctionAxisValidated,
        capturedAt: analysis.operatingPointCapturedAt
      }
    }));
    return evaluateRussellParallelCapacity(catalog, requests);
  }, [analyses, catalog, draft.arrangement, hasCurrentRunStates]);

  const systemCapacityRange = useMemo<CapacityRange | null>(() => {
    if (draft.arrangement === 'single') {
      const first = analyses[0];
      if (!first) return null;
      if (
        telemetry.status === 'ready' &&
        first.signals.running &&
        unitHasCurrentTelemetry(first.signals)
      ) {
        return first.signals.running.value
          ? first.capacityRange
          : { minimumBtuPerHour: 0, maximumBtuPerHour: 0 };
      }
      return first.capacityRange;
    }
    if (draft.arrangement !== 'multiple_parallel_same_system') return null;
    const combined = exactParallelEvaluation?.derivedCapacity?.combinedCapacityBtuPerHour;
    return combined === undefined || combined === null
      ? null
      : { minimumBtuPerHour: combined, maximumBtuPerHour: combined };
  }, [analyses, draft.arrangement, exactParallelEvaluation, telemetry.status]);
  const usesFreshRunStateForCapacity =
    (draft.arrangement === 'multiple_parallel_same_system' && hasCurrentRunStates) ||
    (draft.arrangement === 'single' &&
      telemetry.status === 'ready' &&
      Boolean(analyses[0]?.signals.running) &&
      unitHasCurrentTelemetry(analyses[0].signals));

  const readinessRows = useMemo(() => {
    const allFresh = (selector: (signals: AssetSignals) => NumericSignal | null) =>
      analyses.every((analysis) => selector(analysis.signals)?.isFresh === true);
    return [
      { label: 'High Pressure', available: allFresh((signals) => signals.highPressure), unlocks: 'Head-pressure context' },
      { label: 'Low Pressure', available: allFresh((signals) => signals.lowPressure), unlocks: 'Evaporator-side context' },
      { label: 'Compressor amps', available: allFresh((signals) => signals.compressorAmps), unlocks: 'Electrical loading' },
      {
        label: siteUsesSharedProcessLoop ? 'Shared pump amps' : 'Pump amps',
        available: siteUsesSharedProcessLoop
          ? sharedProcessLoop?.pumpAmps?.isFresh === true
          : allFresh((signals) => signals.pumpAmps),
        unlocks: 'Pump loading'
      },
      { label: 'Condenser inlet air', available: allFresh((signals) => signals.inletAir), unlocks: 'True entering-air correction' },
      {
        label: 'Suction-temperature input',
        available: analyses.every(
          (analysis) =>
            analysis.signals.suctionSaturation?.isFresh === true ||
            (
              draft.solvent === 'ethanol' &&
              analysis.signals.temperature?.isFresh === true
            )
        ),
        unlocks: 'Sensor reading or labeled ethanol estimate'
      },
      { label: 'Three-phase real power', available: allFresh((signals) => signals.realPowerKw), unlocks: 'kW, COP and efficiency' }
    ];
  }, [analyses, draft.solvent, sharedProcessLoop, siteUsesSharedProcessLoop]);

  const readyCount = readinessRows.filter((row) => row.available).length;
  const pressurePairs = suctionProfiles.filter(p => view === 'overview' &&
    p.siteId === siteId && telemetry.points.some(point => point.deviceId === p.deviceId));
  const fastSignalAvailability = {
    temperature: siteUsesSharedProcessLoop
      ? sharedProcessLoop?.temperature?.isFresh === true
      : analyses.length > 0 && analyses.every((analysis) => analysis.signals.temperature?.isFresh === true),
    highPressure: analyses.length > 0 && analyses.every((analysis) => analysis.signals.highPressure?.isFresh === true),
    lowPressure: analyses.length > 0 && analyses.every((analysis) => analysis.signals.lowPressure?.isFresh === true),
    compressorAmps: analyses.length > 0 && analyses.every((analysis) => analysis.signals.compressorAmps?.isFresh === true),
    pumpAmps: siteUsesSharedProcessLoop
      ? sharedProcessLoop?.pumpAmps?.isFresh === true
      : analyses.length > 0 && analyses.every((analysis) => analysis.signals.pumpAmps?.isFresh === true)
  };
  const immediateSignalAvailability = {
    running: analyses.length > 0 && analyses.every((analysis) => Boolean(analysis.signals.running)),
    systemOn: analyses.length > 0 && analyses.every((analysis) => Boolean(analysis.signals.systemOn)),
    highPressureStop: analyses.length > 0 && analyses.every((analysis) => Boolean(analysis.signals.highPressureStop))
  };
  const immediateSignalsMapped = Object.values(immediateSignalAvailability).every(Boolean);
  const slowSignalAvailability = {
    runtime: analyses.length > 0 && analyses.every((analysis) => Boolean(analysis.signals.compressorRuntimeMinutes)),
    setpoint: analyses.length > 0 && analyses.every((analysis) => Boolean(analysis.signals.setpoint))
  };
  const slowSignalsMapped = Object.values(slowSignalAvailability).every(Boolean);
  const goldDrop = siteId === 'site-golddrop';
  const heartbeatKeys = new Set(['controllerheartbeat', 'epicheartbeat', 'heartbeat']);
  const heartbeatPoint = [...telemetry.points]
    .filter((point) => !goldDrop || point.deviceId === GOLDDROP_HEALTH_DEVICE)
    .filter((point) => heartbeatKeys.has(normalizeTelemetryKey(point.key)))
    .sort((left, right) => Date.parse(right.latestTimestamp) - Date.parse(left.latestTimestamp))[0];
  const monitorVpn = hasConnectionHealthPanel(siteId) && (view === 'overview' || view === 'connectivity');
  const vpnStatus = useVpnSessionStatus(siteId, monitorVpn);
  const singleControllerView = siteId === 'site-baldwin-park' && (view === 'overview' || view === 'connectivity');
  const [healthClock, setHealthClock] = useState<number | null>(null);
  const checkClock = singleControllerView || (goldDrop && monitorVpn);
  useEffect(() => {
    if (!checkClock) return;
    setHealthClock(Date.now());
    const timer = window.setInterval(() => setHealthClock(Date.now()), 5_000);
    return () => window.clearInterval(timer);
  }, [checkClock]);
  const controllerConnectionPath = resolveControllerConnectionPath({
    vpnStatus,
    vpnChecking: monitorVpn && !vpnStatus,
    showIoTimes: siteId === 'site-salinas' && view === 'connectivity',
    // VPN polling is independent of telemetry; new VPN checks can postdate the last telemetry fetch.
    vpnReferenceTimestamp: monitorVpn ? new Date().toISOString() : undefined,
    points: telemetry.points,
    goldDropCheck: goldDrop ? { now: new Date(healthClock ?? Date.now()).toISOString(), feedSource: telemetry.source } : undefined,
    singleControllerCheck: singleControllerView ? { now: new Date(healthClock ?? Date.now()).toISOString(), feedSource: telemetry.source } : undefined,
    deviceIds: singleControllerView ? [...siteDeviceIds] : [...new Set([
      ...siteDeviceIds,
      ...system.condensers
        .map((asset) => asset.telemetryDeviceId)
        .filter((deviceId): deviceId is string => Boolean(deviceId))
    ])],
    referenceTimestamp: telemetry.fetchedAt,
    feedStatus: telemetry.status,
    maximumAgeMs: CONTROLLER_HEARTBEAT_STALE_MS
  });
  const heartbeatIsCurrent = goldDrop
    ? controllerConnectionPath.stages.some(stage => stage.id === 'delivery' && stage.state === 'healthy')
    : !!heartbeatPoint && signalIsFresh(heartbeatPoint, telemetry.fetchedAt, CONTROLLER_HEARTBEAT_STALE_MS);
  const controllerDiagnosticsEnabled = siteId === 'site-cannon-falls' || siteId === 'site-salinas';
  const mappedRelevantSignals = analyses.flatMap((analysis) =>
    [
      analysis.signals.temperature,
      analysis.signals.highPressure,
      analysis.signals.lowPressure,
      analysis.signals.compressorAmps,
      analysis.signals.pumpAmps,
      analysis.signals.compressorRuntimeMinutes,
      analysis.signals.setpoint,
      analysis.signals.running,
      analysis.signals.systemOn,
      analysis.signals.highPressureStop
    ].filter((signal): signal is NumericSignal | BooleanSignal => Boolean(signal))
  );
  const telemetryRelevantCount = mappedRelevantSignals.filter((signal) => signal.isFresh).length;
  const staleTelemetryRelevantCount = mappedRelevantSignals.length - telemetryRelevantCount;
  const currentUnitCount = analyses.filter((analysis) => unitHasCurrentTelemetry(analysis.signals)).length;
  const unavailablePoints = telemetry.points.filter(point => !allowsCurrentReading(point));
  // A healthy transport doesn't prove that the last process sample is usable.
  // Don't send operators to Location Specs for a failed quality lookup.
  const goldDropUnavailable = goldDrop
    ? unavailablePoints.filter(point => point.deviceId === GOLDDROP_HEALTH_DEVICE)
    : [];
  const readingNotice = !goldDropUnavailable.length ? null
    : currentUnitCount ? 'Some PLC readings unavailable'
    : goldDropUnavailable.every(point => point.quality === 'stale') ? 'PLC readings stale'
    : 'PLC readings unavailable';
  const ambiguousAliasCount = analyses.reduce(
    (total, analysis) => total + analysis.signals.ambiguousAliasCount,
    0
  );
  const newestMappedSignalTimestamp = mappedRelevantSignals.reduce<string | null>((latest, signal) => {
    const timestamp = Date.parse(signal.point.latestTimestamp);
    if (!Number.isFinite(timestamp)) return latest;
    return !latest || timestamp > Date.parse(latest) ? signal.point.latestTimestamp : latest;
  }, null);
  const confirmedModelCount = analyses.filter((analysis) => analysis.selectedVariants.length === 1).length;
  const firstCapacityBlock = analyses.find((analysis) => analysis.capacityBlockedReason)?.capacityBlockedReason ?? null;

  function updateDraft<TKey extends keyof ConfigurationDraft>(key: TKey, value: ConfigurationDraft[TKey]) {
    setDraft((current) => ({ ...current, [key]: value }));
  }

  function updateUnitDraft(assetId: string, patch: Partial<UnitConfigurationDraft>) {
    setDraft((current) => ({
      ...current,
      units: {
        ...current.units,
        [assetId]: { ...current.units[assetId], ...patch }
      }
    }));
  }

  function refreshTelemetry() {
    if (telemetry.status === 'loading') return;
    setTelemetry((current) => ({ ...current, status: 'loading', error: null }));
    setTelemetryRefreshVersion((current) => current + 1);
  }

  function toggleFacilityLiveTelemetry() {
    setFacilityLiveUntil((current) =>
      current > Date.now() ? 0 : Date.now() + LIVE_TELEMETRY_MAX_MS
    );
  }

  function renderTelemetryFeedStatusCard(showLiveControl = false) {
    return (
      <div className="salinas-dashboard__connection-card">
        <div className="salinas-dashboard__connection-heading">
          <span
            className={`salinas-dashboard__pulse ${telemetry.status === 'error' || readingNotice ? 'is-error' : currentUnitCount ? 'is-live' : ''}`}
          />
          <div>
            <strong>
              {telemetry.status === 'error'
                ? 'Telemetry feed unavailable'
                : readingNotice ? readingNotice
                : ambiguousAliasCount
                  ? 'Device mapping required'
                  : currentUnitCount
                    ? 'PLC signals current'
                    : staleTelemetryRelevantCount
                      ? 'PLC signals stale'
                      : equipmentSelectionPending
                        ? 'Equipment selections pending'
                        : 'Equipment model ready'}
            </strong>
            <p>
              {telemetry.source === 'saved-database' && telemetry.status !== 'error'
                ? 'Showing saved readings while live updates connect…'
                : telemetry.status === 'loading'
                ? 'Checking the protected telemetry feed...'
                : telemetry.status === 'error'
                  ? telemetry.error
                  : readingNotice
                    ? 'See Reading quality for the affected signals. Connection checks are independent.'
                  : ambiguousAliasCount
                    ? `${ambiguousAliasCount} aliases appear on more than one device`
                    : currentUnitCount
                      ? `${currentUnitCount} of ${analyses.length} units reporting current pressure, temperature, amps, or state`
                      : staleTelemetryRelevantCount
                        ? `${staleTelemetryRelevantCount} mapped values are older than five minutes`
                        : equipmentSelectionPending
                          ? 'Complete this site in Location Specs to load its equipment model'
                          : `Waiting for mapped ${system.condensers.map((asset) => asset.dashboardChannel).join(' / ')} values`}
            </p>
          </div>
          <div className="salinas-dashboard__connection-actions">
            {showLiveControl ? (
              <button
                type="button"
                className={`salinas-dashboard__live-button${liveTelemetryActive ? ' is-live' : ''}`}
                onClick={toggleFacilityLiveTelemetry}
                aria-pressed={liveTelemetryActive}
                aria-label={`${liveTelemetryActive ? 'Turn off' : 'Turn on'} live telemetry for the facility`}
              >
                <Mic size={14} aria-hidden="true" />
                <span>Live</span>
              </button>
            ) : null}
            <button
              type="button"
              className="salinas-dashboard__refresh-button"
              onClick={refreshTelemetry}
              disabled={telemetry.status === 'loading'}
              aria-label="Refresh PLC telemetry now"
            >
              <RefreshCw
                size={15}
                className={telemetry.status === 'loading' ? 'salinas-dashboard__spin' : undefined}
              />
              {telemetry.status === 'loading' ? 'Refreshing' : 'Refresh'}
            </button>
          </div>
        </div>
        <small>
          Standard dashboard check every {DEFAULT_TELEMETRY_REFRESH_MS / 1000} seconds
        </small>
        <small>
          Live operating channel: {liveTelemetryActive ? `every ${LIVE_TELEMETRY_REFRESH_MS / 1000} seconds` : 'off'}
        </small>
        <span>Newest PLC sample: {formatTimestamp(newestMappedSignalTimestamp, true)}</span>
        <span>Dashboard check: {formatTimestamp(telemetry.fetchedAt, true)}</span>
      </div>
    );
  }

  return (
    <div className="salinas-dashboard">
      {unavailablePoints.length ? (
        <section className="panel" aria-label="Reading quality" role="status">
          <strong>{readingNotice ? `Reading quality · ${readingNotice}` : 'Current readings unavailable'}</strong>
          <ul>{unavailablePoints.map(point => (
            <li key={point.id}>{point.label || point.key} · {readingQualityLabel(point)}</li>
          ))}</ul>
        </section>
      ) : null}
      {hasConnectionHealthNav(siteId) && (view === 'overview' || view === 'connectivity') ? <ConnectionHealthAnnouncer siteId={siteId} stages={controllerConnectionPath.stages} /> : null}
      {view === 'overview' ? (
        <>
      <section className="salinas-dashboard__hero">
        <div className="salinas-dashboard__hero-copy">
          <div className="salinas-dashboard__kicker">
            <Database size={16} /> {equipmentRecord.recordStatus === 'base_template_pending' ? 'Base equipment template' : 'Configured equipment record'}
          </div>
          <h2>{system.displayName}</h2>
          <p>
            A condition-aware view of {condenserCount} condensing unit{condenserCount === 1 ? '' : 's'} at {siteName}.
            Manufacturer ratings, live PLC signals and derived estimates remain separate and traceable.
          </p>
          <div className="salinas-dashboard__chips">
            {overviewChips.map((chip) => <span key={chip}>{chip}</span>)}
          </div>
        </div>
        {renderTelemetryFeedStatusCard()}
      </section>

        </>
      ) : null}

      {view === 'connectivity' ? (
      <section className="salinas-dashboard__hero">
        <div className="salinas-dashboard__hero-copy">
          <div className="salinas-dashboard__kicker">
            <Cpu size={16} /> Live controller connection
          </div>
          <h2>PLC connection health</h2>
          <p>
            Protected telemetry checks, controller freshness, and signal mapping remain visible here without
            crowding the operating dials.
          </p>
          <div className="salinas-dashboard__chips">
            <span>15 second standard check</span>
            <span>2 second live channel</span>
            <span>15 second heartbeat target</span>
          </div>
        </div>
        {renderTelemetryFeedStatusCard(true)}
      </section>
      ) : null}

      {(view === 'overview' || view === 'connectivity') && hasConnectionHealthPanel(siteId) ? (
        <section className={`controller-connection-path is-${controllerConnectionPath.state}`} aria-labelledby="controller-connection-path-title">
          <div className="controller-connection-path__heading">
            <div>
              <p className="eyebrow">Controller communication chain · read-only</p>
              <h2 id="controller-connection-path-title">
                {readingNotice && controllerConnectionPath.state === 'healthy'
                  ? 'Connections working · check readings' : controllerConnectionPath.label}
              </h2>
              <p>
                Each layer is checked independently so a running strategy cannot hide a disconnected physical I/O board.
              </p>
            </div>
            <span className={`controller-connection-path__summary is-${controllerConnectionPath.state}`}>
              {controllerConnectionPath.state === 'healthy' ? <CheckCircle2 size={15} /> : <ShieldAlert size={15} />}
              {controllerConnectionPath.state !== 'healthy' ? 'Review the first non-green layer'
                : readingNotice ? 'Connection checks only' : 'All monitored layers current'}
            </span>
          </div>

          <div className="controller-connection-path__stages">
            {controllerConnectionPath.stages.map((stage, index) => (
              <div className="controller-connection-path__stage-wrap" key={stage.id}>
                <article className={`controller-connection-path__stage is-${stage.state}`}>
                  <span className="controller-connection-path__stage-icon" aria-hidden="true">
                    {stage.state === 'healthy' ? <CheckCircle2 size={16} /> : stage.state === 'checking' ? <RefreshCw size={16} /> : <ShieldAlert size={16} />}
                  </span>
                  <div>
                    <small>{stage.label}</small>
                    <strong>{stage.status}</strong>
                    <p>{stage.detail}</p>
                    {stage.ioTimes ? (
                      <>
                        <time dateTime={stage.ioTimes.checkedAt ?? undefined}>
                          I/O boards last checked: {formatTimestamp(stage.ioTimes.checkedAt, true)}
                        </time>
                        <time dateTime={stage.ioTimes.reportedAt ?? undefined}>
                          Node-RED last reported: {formatTimestamp(stage.ioTimes.reportedAt, true)}
                        </time>
                      </>
                    ) : <time dateTime={stage.observedAt ?? undefined}>
                      {stage.observedAt ? `Observed ${formatTimestamp(stage.observedAt, true)}` : 'No signal received'}
                    </time>}
                  </div>
                </article>
                {index < controllerConnectionPath.stages.length - 1 ? (
                  <span className="controller-connection-path__arrow" aria-hidden="true">→</span>
                ) : null}
              </div>
            ))}
          </div>

          <div className="controller-connection-path__note">
            <CircleAlert size={15} aria-hidden="true" />
            <span>
              Monitoring only. The website does not restart the VPN, PAC strategy, Node-RED, or I/O boards.
              The reviewed 20-minute recovery watchdog remains a future controller-side change.
            </span>
          </div>
        </section>
      ) : null}

      {view === 'specs' ? (
      <section className="salinas-dashboard__section">
        <div className="salinas-dashboard__section-heading">
          <div>
            <p className="eyebrow">System configuration</p>
            <h2>System and condenser records</h2>
          </div>
          <div className="equipment-save-actions">
            <span className="salinas-dashboard__draft-label">
              <CheckCircle2 size={15} /> {
                equipmentSaveState === 'saving' ? 'Saving equipment record' :
                equipmentSaveState === 'error' ? 'Database save needs attention' :
                equipmentSaveState === 'unsaved' ? 'Unsaved equipment changes' :
                equipmentSaveState === 'browser-only' ? 'Browser draft · database unavailable' :
                equipmentSaveState === 'read-only' ? 'Read-only equipment record' :
                equipmentSaveState === 'unchanged' ? 'No equipment changes yet' :
                'Equipment record saved'
              }
            </span>
            {canEdit ? (
              <button
                className="equipment-save-button"
                type="button"
                disabled={!hasUnsavedEquipmentChanges || equipmentSaveState === 'saving'}
                onClick={() => void saveEquipmentChanges()}
              >
                <Save size={15} /> {equipmentSaveState === 'saving' ? 'Saving…' : 'Save equipment changes'}
              </button>
            ) : null}
          </div>
        </div>

        <div className="salinas-dashboard__configuration-grid">
          <label>
            <span>Condenser arrangement</span>
            <select
              disabled={!canEdit}
              value={draft.arrangement}
              onChange={(event) => updateDraft('arrangement', event.target.value as CondenserArrangementSelection)}
            >
              {equipmentRecord.selectionOptions.condenserArrangement.map((option) => (
                <option key={option.value} value={option.value}>{option.label}</option>
              ))}
            </select>
          </label>
          <label>
            <span>Process solvent</span>
            <select
              disabled={!canEdit}
              value={draft.solvent}
              onChange={(event) => updateDraft('solvent', event.target.value as ProcessSolventSelection)}
            >
              {equipmentRecord.selectionOptions.processSolvent.map((option) => (
                <option key={option.value} value={option.value}>{option.label}</option>
              ))}
            </select>
          </label>
        </div>

        <div className="salinas-dashboard__unit-config-grid">
          {system.condensers.map((asset, index) => {
            const configuration = draft.units[asset.assetId] ?? defaultDraft.units[asset.assetId];
            const voltageOptions =
              configuration.frequencyHz === 50
                ? [
                    { value: '200-220', label: '200-220 V / 3 phase / 50 Hz' },
                    { value: '380', label: '380 V / 3 phase / 50 Hz' }
                  ]
                : configuration.frequencyHz === 60
                  ? [
                      { value: '208-230', label: '208-230 V / 3 phase / 60 Hz' },
                      { value: '460', label: '460 V / 3 phase / 60 Hz' },
                      { value: '575', label: '575 V / 3 phase / 60 Hz' }
                    ]
                  : [];

            return (
              <fieldset className="salinas-dashboard__unit-config-card" key={asset.assetId} disabled={!canEdit}>
                <legend>
                  <span>0{index + 1}</span>
                  <div>
                    <strong>{asset.displayName}</strong>
                    <small>{asset.nominalHorsepower > 0 ? `${asset.nominalHorsepower} HP` : 'HP pending'} {asset.manufacturer} {asset.productFamily}</small>
                  </div>
                </legend>
                <div className="salinas-dashboard__unit-config-fields">
                  <label>
                    <span>Refrigerant</span>
                    <select
                      value={configuration.refrigerant}
                      onChange={(event) => updateUnitDraft(asset.assetId, { refrigerant: event.target.value })}
                    >
                      <option value="R404A">R404A - catalog loaded</option>
                      <option value="other">Other - curve required</option>
                    </select>
                  </label>
                  <label>
                    <span>Installed compressor</span>
                    <select
                      value={configuration.variant}
                      onChange={(event) => updateUnitDraft(asset.assetId, { variant: event.target.value })}
                    >
                      <option value="unconfirmed">Nameplate model pending</option>
                      {asset.catalogVariantCandidates
                        .map((candidateId) => variantById.get(candidateId))
                        .filter((variant): variant is CondenserCatalogVariant => Boolean(variant))
                          .map((variant) => (
                          <option key={variant.catalogVariantId} value={variant.catalogVariantId}>
                            {compressorDisplayName(variant)}
                          </option>
                        ))}
                    </select>
                  </label>
                  <label>
                    <span>Installed frequency</span>
                    <select
                      value={configuration.frequencyHz}
                      onChange={(event) => {
                        const frequencyHz =
                          event.target.value === 'unconfirmed'
                            ? 'unconfirmed'
                            : (Number(event.target.value) as 50 | 60);
                        updateUnitDraft(asset.assetId, { frequencyHz, voltage: 'unconfirmed' });
                      }}
                    >
                      <option value="unconfirmed">Nameplate pending</option>
                      <option value={60}>60 Hz</option>
                      <option value={50}>50 Hz - 0.83 capacity factor</option>
                    </select>
                  </label>
                  <label>
                    <span>Installed voltage</span>
                    <select
                      value={configuration.voltage}
                      disabled={configuration.frequencyHz === 'unconfirmed'}
                      onChange={(event) =>
                        updateUnitDraft(asset.assetId, { voltage: event.target.value as VoltageSelection })
                      }
                    >
                      <option value="unconfirmed">
                        {configuration.frequencyHz === 'unconfirmed' ? 'Confirm frequency first' : 'Nameplate pending'}
                      </option>
                      {voltageOptions.map((option) => (
                        <option key={option.value} value={option.value}>{option.label}</option>
                      ))}
                    </select>
                  </label>
                </div>
                <p>
                  Telemetry source: {asset.telemetryDeviceId
                    ? `device ${asset.telemetryDeviceId}`
                    : 'unique CH key matching; production device ID pending'}
                </p>
              </fieldset>
            );
          })}
        </div>
        <p className="salinas-dashboard__configuration-note">
          The configured {siteName} defaults are preserved in the site record. Owner and Operator changes are stored
          only after Save equipment changes is selected; Viewer access is read-only.
        </p>
      </section>
      ) : null}

      {view === 'connectivity' ? (
      <section className="salinas-dashboard__section">
        <div className="salinas-dashboard__section-heading">
          <div>
            <p className="eyebrow">Telemetry configuration</p>
            <h2>Delivery schedules and connection health</h2>
          </div>
          <span className="salinas-dashboard__refresh-label">
            <Cpu size={15} /> EPIC data policy
          </span>
        </div>

        <div className={`salinas-dashboard__telemetry-cadence${liveTelemetryActive ? ' is-live' : ''}`}>
          <article className="salinas-dashboard__cadence-card is-fast">
            <div className="salinas-dashboard__cadence-interval" aria-hidden="true">
              <strong>2</strong>
              <span>sec</span>
            </div>
            <div className="salinas-dashboard__cadence-copy">
              <header>
                <div>
                  <small>Fast operating channel</small>
                  <strong>{liveTelemetryActive ? 'Live checks active' : 'Ready when Live is on'}</strong>
                </div>
                <span className={`salinas-dashboard__cadence-state is-${fastTelemetry.status}`}>
                  {fastTelemetry.status === 'error'
                    ? 'Interrupted'
                    : liveTelemetryActive
                      ? fastTelemetry.status === 'loading'
                        ? 'Starting'
                        : 'Live'
                      : 'Off'}
                </span>
              </header>
              <p>
                Pressure, process-fluid temperature and compressor loading update here first.
              </p>
              <div className="salinas-dashboard__cadence-signals">
                <span className={fastSignalAvailability.highPressure ? 'is-ready' : 'is-pending'}>
                  <Gauge size={13} /> High Pressure
                </span>
                <span className={fastSignalAvailability.lowPressure ? 'is-ready' : 'is-pending'}>
                  <Gauge size={13} /> Low Pressure
                </span>
                <span className={fastSignalAvailability.temperature ? 'is-ready' : 'is-pending'}>
                  <Thermometer size={13} /> Process temperature
                </span>
                <span className={fastSignalAvailability.compressorAmps ? 'is-ready' : 'is-pending'}>
                  <Zap size={13} /> Compressor amps
                </span>
                <span className={fastSignalAvailability.pumpAmps ? 'is-ready' : 'is-pending'}>
                  <Zap size={13} /> Pump amps
                </span>
              </div>
              <small className="salinas-dashboard__cadence-checked">
                {fastTelemetry.status === 'error'
                  ? fastTelemetry.error
                  : liveTelemetryActive
                    ? `Last fast check ${formatTimestamp(fastTelemetry.fetchedAt, true)}`
                    : 'Turn on Live above to start the 2-second channel'}
              </small>
            </div>
          </article>

          <article className="salinas-dashboard__cadence-card is-event">
            <div className="salinas-dashboard__cadence-interval" aria-hidden="true">
              <strong>Now</strong>
              <span>on change</span>
            </div>
            <div className="salinas-dashboard__cadence-copy">
              <header>
                <div>
                  <small>Immediate events</small>
                  <strong>Recorded whenever state changes</strong>
                </div>
                <span className={`salinas-dashboard__cadence-state${immediateSignalsMapped ? ' is-ready' : ''}`}>
                  {immediateSignalsMapped ? 'Mapped' : 'Waiting'}
                </span>
              </header>
              <p>
                Important operating transitions are saved without waiting for the next scheduled reading.
              </p>
              <div className="salinas-dashboard__cadence-signals">
                <span className={immediateSignalAvailability.running ? 'is-ready' : 'is-pending'}>
                  <Zap size={13} /> Compressor running
                </span>
                <span className={immediateSignalAvailability.systemOn ? 'is-ready' : 'is-pending'}>
                  <Power size={13} /> System enabled
                </span>
                <span className={immediateSignalAvailability.highPressureStop ? 'is-ready' : 'is-pending'}>
                  <ShieldAlert size={13} /> High-pressure stops
                </span>
              </div>
              <small className="salinas-dashboard__cadence-checked">
                Each event stores the pressure, temperature and amperage available at that moment
              </small>
            </div>
          </article>

          <article className="salinas-dashboard__cadence-card is-slow">
            <div className="salinas-dashboard__cadence-interval" aria-hidden="true">
              <strong>1</strong>
              <span>min</span>
            </div>
            <div className="salinas-dashboard__cadence-copy">
              <header>
                <div>
                  <small>Slow information</small>
                  <strong>Low-change controller values</strong>
                </div>
                <span className={`salinas-dashboard__cadence-state${slowSignalsMapped ? ' is-ready' : ''}`}>
                  {slowSignalsMapped ? 'Mapped' : 'Waiting'}
                </span>
              </header>
              <p>
                Accumulated and configured values do not need the fast operating channel.
              </p>
              <div className="salinas-dashboard__cadence-signals">
                <span className={slowSignalAvailability.runtime ? 'is-ready' : 'is-pending'}>
                  <Clock3 size={13} /> Runtime every minute
                </span>
                <span className={slowSignalAvailability.setpoint ? 'is-ready' : 'is-pending'}>
                  <Settings2 size={13} /> Setpoint when changed
                </span>
              </div>
              <small className="salinas-dashboard__cadence-checked">
                Last standard check {formatTimestamp(standardTelemetryFetchedAt, true)}
              </small>
            </div>
          </article>

          <div className={`salinas-dashboard__heartbeat${heartbeatIsCurrent ? ' is-current' : ''}`}>
            <span className="salinas-dashboard__heartbeat-icon" aria-hidden="true"><Cpu size={16} /></span>
            <div>
              <small>Controller heartbeat</small>
              <strong>{heartbeatIsCurrent ? 'EPIC communicating' : 'Waiting for dedicated heartbeat'}</strong>
            </div>
            <span className="salinas-dashboard__heartbeat-time">
              Target every {CONTROLLER_HEARTBEAT_MS / 1000} seconds
            </span>
            <small>
              {heartbeatPoint
                ? `Last heartbeat ${formatTimestamp(heartbeatPoint.latestTimestamp, true)}`
                : 'Add controller_heartbeat to the PLC payload'}
            </small>
          </div>

          <p className="salinas-dashboard__cadence-note">
            Live mode checks for new critical values every 2 seconds. It displays a new value immediately when the
            PLC publishes one, but it does not force the controller to transmit faster. Immediate events are created
            by the incoming PLC change itself; the dashboard background check remains every 15 seconds.
          </p>
        </div>
      </section>
      ) : null}

      <section className={`salinas-dashboard__context-grid${view === 'specs' ? ' is-single' : ''}`}>
        {view === 'overview' ? (
        <article className="salinas-dashboard__weather-hero">
          <div
            className="salinas-dashboard__weather-hero-imagery"
            role="img"
            aria-label={`Aerial satellite view centered on ${weather.data?.locationLabel ?? facilityAddressLabel ?? 'the facility address'}`}
            style={{
              backgroundImage: weather.data?.imageryUrl
                ? `url("${weather.data.imageryUrl}")`
                : 'linear-gradient(145deg, #234b42 0%, #10251e 52%, #07130f 100%)'
            }}
          />
          <div className="salinas-dashboard__weather-hero-shade" aria-hidden="true" />

          <header className="salinas-dashboard__weather-hero-header">
            <span className="salinas-dashboard__weather-hero-kicker">
              <Satellite size={15} /> Facility weather
            </span>
            <span className="salinas-dashboard__weather-hero-attribution">
              Imagery: Esri, Vantor, Earthstar Geographics, GIS User Community
            </span>
          </header>

          <div className="salinas-dashboard__weather-location">
            <span className="salinas-dashboard__weather-location-pin" aria-hidden="true">
              <MapPin size={18} />
            </span>
            <div>
              <strong>{siteName} operating site</strong>
              <small>{weather.data?.locationLabel ?? facilityAddressLabel ?? 'Facility address not entered'}</small>
            </div>
          </div>

          {weather.data ? (
            <div className="salinas-dashboard__weather-dock">
              <div className="salinas-dashboard__weather-now">
                <span>
                  Outdoor temperature
                  {weather.status === 'loading' ? <RefreshCw className="salinas-dashboard__spin" size={14} /> : null}
                </span>
                <div>
                  <strong>{formatValue(weather.data.observation.temperatureF, '', 0)}</strong>
                  <sup>°F</sup>
                </div>
                <p><a href={weather.data.observation.sourceUrl} target="_blank" rel="noreferrer">{weather.data.observation.stationName}</a></p>
                <small>
                  Observed {formatTimestamp(weather.data.observation.observedAt)} · {formatObservationAge(weather.data.observation.ageMinutes)}
                </small>
              </div>

              <div className="salinas-dashboard__weather-observation-grid">
                <div>
                  <Droplets size={15} />
                  <span>Humidity</span>
                  <strong>{formatValue(weather.data.observation.humidityPercent, '%')}</strong>
                </div>
                <div>
                  <Thermometer size={15} />
                  <span>Dew point</span>
                  <strong>{formatValue(weather.data.observation.dewpointF, ' °F')}</strong>
                </div>
                <div>
                  <Wind size={15} />
                  <span>Wind</span>
                  <strong>{formatValue(weather.data.observation.windSpeedMph, ' mph', 1)}</strong>
                  <small>{weather.data.observation.windDirectionCardinal ?? 'Direction unavailable'}</small>
                </div>
                <div>
                  <CloudRain size={15} />
                  <span>{weather.data.observation.precipitationLastHourIn !== null ? 'Rain · 1 hour' : 'Rain · 3 hours'}</span>
                  <strong>{formatValue(weather.data.observation.precipitationLastHourIn ?? weather.data.observation.precipitationLast3HoursIn, ' in', 2)}</strong>
                </div>
              </div>

              {weather.data.forecast ? (
                <div className="salinas-dashboard__weather-forecast-strip">
                  <div>
                    <CloudSun size={17} />
                    <span>
                      <small>Next-hour forecast</small>
                      <strong>{formatValue(weather.data.forecast.temperatureF, ' °F')} · {weather.data.forecast.condition ?? 'Conditions pending'}</strong>
                    </span>
                  </div>
                  <span><CloudRain size={14} /> Rain {formatValue(weather.data.forecast.rainChancePercent, '%')}</span>
                  <span><CloudSun size={14} /> Sky {formatValue(weather.data.forecast.skyCoverPercent, '%')}</span>
                  <span><Sun size={14} /> Sunlight {formatValue(weather.data.forecast.sunlightEstimatePercent, '%')}</span>
                </div>
              ) : null}

              <footer className="salinas-dashboard__weather-dock-footer">
                <div>
                  <Cpu size={15} />
                  <span>Condenser ambient input: PLC inlet-air first, then observed outdoor temperature</span>
                </div>
                <b className={weather.data.observation.isCurrent ? 'is-current' : 'is-stale'}>
                  {weather.data.observation.isCurrent ? 'Fallback ready' : 'Observation stale'}
                </b>
                <small>{weather.data.observation.conditionsObservedAt ? `Other conditions: ${weather.data.observation.conditionsStationId} at ${formatTimestamp(weather.data.observation.conditionsObservedAt)} · ` : ''}
                  Dashboard checks every 5 min · Last checked {formatTimestamp(weather.data.fetchedAt)}</small>
              </footer>
            </div>
          ) : (
            <div className="salinas-dashboard__weather-dock is-empty">
              <CircleAlert size={22} />
              <div>
                <strong>{weather.status === 'loading' ? 'Checking local weather…' : 'Weather feed unavailable'}</strong>
                <p>{weather.error ?? 'Waiting for the latest NWS station observation.'}</p>
              </div>
            </div>
          )}
        </article>
        ) : null}

        {view === 'specs' ? (
        <article className="salinas-dashboard__panel salinas-dashboard__analysis-panel">
          <div className="salinas-dashboard__panel-heading">
            <span className="salinas-dashboard__panel-icon"><Settings2 size={22} /></span>
            <div>
              <p className="eyebrow">Capacity model</p>
              <h3>Analysis inputs</h3>
            </div>
          </div>
          <div className="salinas-dashboard__input-grid">
            <label>
              <span>Entering-air source</span>
              <select disabled={!canEdit} value={draft.ambientMode} onChange={(event) => updateDraft('ambientMode', event.target.value as AmbientMode)}>
                <option value="automatic">PLC inlet-air, then observed weather</option>
                <option value="manual">Manual value</option>
              </select>
            </label>
            <label>
              <span>Manual entering air</span>
              <div className="salinas-dashboard__number-input">
                <input
                  type="number"
                  disabled={!canEdit}
                  min={-20}
                  max={140}
                  step={1}
                  value={draft.manualAmbientF}
                  onChange={(event) => updateDraft('manualAmbientF', Number(event.target.value))}
                />
                <b>°F</b>
              </div>
            </label>
            <label>
              <span>Manual suction fallback</span>
              <div className="salinas-dashboard__number-input">
                <input
                  type="number"
                  disabled={!canEdit}
                  min={-40}
                  max={0}
                  step={1}
                  value={draft.manualSuctionF}
                  onChange={(event) => updateDraft('manualSuctionF', Number(event.target.value))}
                />
                <b>°F</b>
              </div>
            </label>
            <label>
              <span>Suction source priority</span>
              <select value="automatic" disabled aria-label="Suction source priority">
                <option value="automatic">
                  {draft.solvent === 'ethanol'
                    ? 'Suction sensor, then ethanol temperature'
                    : 'Suction sensor, then manual fallback'}
                </option>
              </select>
            </label>
          </div>
          <label className="salinas-dashboard__validation-check">
            <input
              type="checkbox"
              disabled={!canEdit}
              checked={draft.manualSuctionValidated}
              onChange={(event) => updateDraft('manualSuctionValidated', event.target.checked)}
            />
            <span>
              Use this manually entered saturated suction temperature only when neither telemetry source is
              available.
            </span>
          </label>
          <div className="salinas-dashboard__analysis-warning">
            <CircleAlert size={17} />
            <p>
              {draft.solvent === 'ethanol'
                ? 'A real suction-temperature reading is preferred. Until that sensor is installed, fresh ethanol temperature is used as a clearly labeled lower-confidence estimate. The model never overwrites or relabels the ethanol reading as measured suction temperature.'
                : 'A real suction-temperature reading is required unless a manually entered saturated suction temperature is explicitly accepted.'}
            </p>
          </div>
        </article>
        ) : null}
      </section>

      {view === 'overview' ? (
      <section className="salinas-dashboard__system-status-bar" aria-label="Condenser operating status">
        {analyses.map((analysis, index) => {
          const signals = analysis.signals;
          const isCurrent = unitHasCurrentTelemetry(signals);
          const running = signals.running && isCurrent ? signals.running.value : null;
          const systemOn = signals.systemOn && isCurrent ? signals.systemOn.value : null;
          const highPressureStop = signals.highPressureStop?.value === true &&
            (signals.highPressureStop.isFresh || isCurrent);

          return (
            <article
              key={analysis.asset.assetId}
              className={`salinas-dashboard__system-status${highPressureStop ? ' has-alarm' : ''}`}
            >
              <span className="salinas-dashboard__status-icon" aria-hidden="true">
                {highPressureStop ? <ShieldAlert size={19} /> : <Power size={19} />}
              </span>
              <div className="salinas-dashboard__status-copy">
                <span>0{index + 1} · {analysis.asset.displayName}</span>
                <strong>
                  {highPressureStop
                    ? 'High pressure stop'
                    : running === true
                      ? 'Condenser on'
                      : running === false
                        ? 'Condenser off'
                      : 'Waiting for PLC'}
                </strong>
              </div>
              <div className="salinas-dashboard__status-meta">
                <span className={`salinas-dashboard__status-pill ${running === true ? 'is-on' : running === false ? 'is-off' : ''}`}>
                  {running === true ? 'ON' : running === false ? 'OFF' : '--'}
                </span>
                <small>
                  System {systemOn === true ? 'enabled' : systemOn === false ? 'disabled' : 'state pending'} ·{' '}
                  {isCurrent ? 'telemetry current' : 'waiting for current signal'}
                </small>
                <small><Clock3 size={12} /> Runtime {formatRuntimeMinutes(signals.compressorRuntimeMinutes?.value ?? null)}</small>
              </div>
            </article>
          );
        })}
      </section>
      ) : null}

      {view === 'overview' && controllerDiagnosticsEnabled ? (
        <section className="operating-sequence" aria-labelledby="operating-sequence-title">
          <div className="salinas-dashboard__section-heading">
            <div>
              <p className="eyebrow">PLC operating sequence · diagnostic only</p>
              <h2 id="operating-sequence-title">Command and physical feedback</h2>
              <p>
                {siteUsesSharedProcessLoop
                  ? 'This cascade system has one shared process pump and one shared process-temperature sensor feeding two compressor stages. The shared loop is shown once; CH1 and CH2 retain their independent commands, pressures, solenoids, and compressor feedback.'
                  : 'Each configured channel shows system enable, chiller-cycle request, physical output commands, and measured current as separate layers so logic and field operation can be compared safely.'}{' '}
                This display cannot control the equipment.
              </p>
            </div>
            <span className="operating-sequence__legend-note">1.0 A confirmation threshold</span>
          </div>

          <div className="operating-sequence__grid">
            {sharedProcessLoop ? (() => {
              const sharedSignalIsCurrent = currentUnitCount > 0;
              const currentDiscreteSignal = (signal: BooleanSignal | null) => signal
                ? { ...signal, isFresh: signal.isFresh || sharedSignalIsCurrent }
                : null;
              const sequence = deriveSharedPumpSequence({
                systemOn: currentDiscreteSignal(sharedProcessLoop.systemOn),
                pumpOutput: currentDiscreteSignal(sharedProcessLoop.pumpOutput),
                pumpAmps: sharedProcessLoop.pumpAmps
              });

              return (
                <article className="operating-sequence__unit is-shared">
                  <div className="operating-sequence__unit-heading">
                    <div>
                      <span>SHARED PROCESS LOOP</span>
                      <strong>One pump · one temperature sensor</strong>
                    </div>
                    <small>
                      {sharedProcessLoop.temperature?.isFresh
                        ? `${oneDecimalFormatter.format(sharedProcessLoop.temperature.value)} °F process temperature`
                        : 'Process temperature waiting for PLC'}
                    </small>
                  </div>
                  <div className="operating-sequence__steps is-shared">
                    {sequence.steps.map((step, index) => (
                      <div className="operating-sequence__step-wrap" key={step.id}>
                        <div className={`operating-sequence__step is-${step.state}`}>
                          <span className="operating-sequence__step-number">{index + 1}</span>
                          <div>
                            <strong>{step.label}</strong>
                            <small>{step.detail}</small>
                          </div>
                        </div>
                        {index < sequence.steps.length - 1 ? (
                          <span className="operating-sequence__connector" aria-hidden="true">→</span>
                        ) : null}
                      </div>
                    ))}
                  </div>
                  {sequence.findings.length ? (
                    <div className="operating-sequence__findings" role="status">
                      <CircleAlert size={16} aria-hidden="true" />
                      <div>
                        <strong>Shared pump needs review</strong>
                        {sequence.findings.map((finding) => <span key={finding}>{finding}</span>)}
                      </div>
                    </div>
                  ) : (
                    <p className="operating-sequence__safe-note">
                      The shared pump is evaluated once and is never attributed separately to CH1 or CH2.
                    </p>
                  )}
                </article>
              );
            })() : null}
            {analyses.map((analysis) => {
              const { signals } = analysis;
              const unitIsCurrent = unitHasCurrentTelemetry(signals);
              const currentDiscreteSignal = (signal: BooleanSignal | null) => signal
                ? { ...signal, isFresh: signal.isFresh || unitIsCurrent }
                : null;
              const sequence = deriveOperatingSequence({
                systemOn: currentDiscreteSignal(signals.systemOn),
                cycleRun: currentDiscreteSignal(signals.running),
                pumpOutput: currentDiscreteSignal(signals.pumpOutput),
                solenoidOutput: currentDiscreteSignal(signals.solenoidOutput),
                compressorOutput: currentDiscreteSignal(signals.compressorOutput),
                pumpAmps: signals.pumpAmps,
                compressorAmps: signals.compressorAmps,
                includePump: !siteUsesSharedProcessLoop
              });

              return (
                <article className="operating-sequence__unit" key={analysis.asset.assetId}>
                  <div className="operating-sequence__unit-heading">
                    <div>
                      <span>{analysis.asset.dashboardChannel}</span>
                      <strong>{analysis.asset.displayName}</strong>
                    </div>
                    <small>
                      {sequence.findings.length
                        ? `${sequence.findings.length} item${sequence.findings.length === 1 ? '' : 's'} to review`
                        : 'No mismatch detected'}
                    </small>
                  </div>

                  <div className="operating-sequence__steps">
                    {sequence.steps.map((step, index) => (
                      <div className="operating-sequence__step-wrap" key={step.id}>
                        <div className={`operating-sequence__step is-${step.state}`}>
                          <span className="operating-sequence__step-number">{index + 1}</span>
                          <div>
                            <strong>{step.label}</strong>
                            <small>{step.detail}</small>
                          </div>
                        </div>
                        {index < sequence.steps.length - 1 ? (
                          <span className="operating-sequence__connector" aria-hidden="true">→</span>
                        ) : null}
                      </div>
                    ))}
                  </div>

                  {sequence.findings.length ? (
                    <div className="operating-sequence__findings" role="status">
                      <CircleAlert size={16} aria-hidden="true" />
                      <div>
                        <strong>Sequence needs review</strong>
                        {sequence.findings.map((finding) => <span key={finding}>{finding}</span>)}
                      </div>
                    </div>
                  ) : (
                    <p className="operating-sequence__safe-note">
                      Missing signals remain “Not configured”; the dashboard never guesses an output state.
                    </p>
                  )}
                </article>
              );
            })}
          </div>

          <div className="operating-sequence__legend" aria-label="Operating sequence color legend">
            <span className="is-off">Off</span>
            <span className="is-ready">Enabled / ready</span>
            <span className="is-commanded">PLC commanded</span>
            <span className="is-confirmed">Measured running</span>
            <span className="is-mismatch">Mismatch</span>
            <span className="is-unavailable">Not configured</span>
          </div>
        </section>
      ) : null}

      {view === 'overview' ? (
        <>
      <section className="salinas-dashboard__section">
        <div className="salinas-dashboard__section-heading">
          <div>
            <p className="eyebrow">Live operating units</p>
            <h2>{system.condensers.map((asset) => asset.dashboardChannel).join(' and ')} condenser performance</h2>
          </div>
          <div className="salinas-dashboard__live-refresh-controls">
            <button
              type="button"
              className={`salinas-dashboard__live-button${liveTelemetryActive ? ' is-live' : ''}`}
              onClick={toggleFacilityLiveTelemetry}
              aria-pressed={liveTelemetryActive}
              aria-label={`${liveTelemetryActive ? 'Turn off' : 'Turn on'} live telemetry for the facility`}
              title={
                liveTelemetryActive
                  ? 'Facility live telemetry is on and will turn off automatically within one hour.'
                  : 'Check the dashboard for new pressure, temperature, compressor-amp and pump-amp values every 2 seconds.'
              }
            >
              <small>Facility</small>
              <Mic size={14} aria-hidden="true" />
              <span>Live</span>
            </button>
            <TelemetryRefreshCountdown
              dueAt={liveTelemetryActive ? fastTelemetryRefreshDueAt : telemetryRefreshDueAt}
              intervalMs={liveTelemetryActive ? LIVE_TELEMETRY_REFRESH_MS : DEFAULT_TELEMETRY_REFRESH_MS}
              live={liveTelemetryActive}
            />
          </div>
        </div>

        <div className={`salinas-dashboard__overview-telemetry-status${liveTelemetryActive ? ' is-live' : ''}`}>
          <span className="salinas-dashboard__overview-telemetry-icon" aria-hidden="true">
            <Zap size={15} />
          </span>
          <div>
            <strong>{liveTelemetryActive ? 'Live dashboard checks every 2 seconds' : 'Standard dashboard check every 15 seconds'}</strong>
            <small>
              {siteUsesSharedProcessLoop
                ? 'One shared process temperature and pump current, plus CH1 / CH2 pressure and compressor current'
                : 'Latest PLC pressure, process temperature, compressor amps and pump amps'}
            </small>
          </div>
          <span className={`salinas-dashboard__overview-heartbeat${heartbeatIsCurrent ? ' is-current' : ''}`}>
            <Cpu size={14} />
            {heartbeatIsCurrent ? 'EPIC communicating' : 'Heartbeat pending'}
          </span>
        </div>

        {siteUsesSharedProcessLoop && sharedProcessLoop ? (
          <article className="salinas-dashboard__shared-process-card" aria-label="Shared process loop telemetry">
            <header>
              <div className="salinas-dashboard__unit-index">S</div>
              <div>
                <p className="eyebrow">Cascade process loop</p>
                <h3>Shared pump and process temperature</h3>
                <span>One physical pump and one process-fluid temperature sensor serve both compressor stages.</span>
              </div>
              <span className="salinas-dashboard__shared-process-pill">SHARED</span>
            </header>
            <div className="salinas-dashboard__shared-gauge-grid">
              <TelemetryDial3D
                label="Process temperature"
                value={sharedProcessLoop.temperature?.value ?? null}
                status={sharedProcessLoop.temperatureStatus}
                unit="°F"
                minimum={-50}
                maximum={100}
                detail={signalDetail(sharedProcessLoop.temperature, 'Waiting for shared sensor', telemetry.status === 'error')}
                accent="cyan"
                goal={PROCESS_TEMPERATURE_GOAL}
                zones={PROCESS_TEMPERATURE_ZONES}
                scale={PROCESS_TEMPERATURE_SCALE}
                renderer="glossy-svg"
              />
              <TelemetryDial3D
                label="Pump current"
                value={currentDialValue(siteId, sharedProcessLoop.pumpAmps?.value ?? null)}
                status={sharedProcessLoop.pumpStatus}
                unit="A"
                minimum={0}
                maximum={siteId === 'site-salinas' ? 30 : 120}
                detail={signalDetail(
                  sharedProcessLoop.pumpAmps,
                  siteId === 'site-salinas' && sharedProcessLoop.pumpAmps ? 'Shared CH1 pump' : 'Waiting for shared pump sensor',
                  telemetry.status === 'error'
                )}
                accent="cyan"
                renderer="glossy-svg"
              />
            </div>
          </article>
        ) : null}

        <div className="salinas-dashboard__condenser-grid">
          {analyses.map((analysis, index) => {
            const { asset, signals } = analysis;
            const referenceVariants = analysis.selectedVariants.length
              ? analysis.selectedVariants
              : asset.catalogVariantCandidates
                  .map((candidateId) => variantById.get(candidateId))
                  .filter((variant): variant is CondenserCatalogVariant => Boolean(variant));
            const ampsReference = referenceVariants
              .map((variant) => {
                if (
                  analysis.configuration.voltage === 'unconfirmed' ||
                  analysis.configuration.frequencyHz === 'unconfirmed'
                ) {
                  return null;
                }
                return variant.electricalRatings.find((rating) =>
                  rating.supplyOptions.some(
                    (supply) =>
                      supply.voltage === analysis.configuration.voltage &&
                      supply.frequencyHz === analysis.configuration.frequencyHz
                  )
                )?.compressorRlaA ?? null;
              })
              .filter((value): value is number => value !== null);
            const unitIsCurrent = unitHasCurrentTelemetry(signals);
            const status = signals.running && unitIsCurrent ? signals.running.value : null;
            const highPressureStop = signals.highPressureStop?.value === true &&
              (signals.highPressureStop.isFresh || unitIsCurrent);
            const demoPhase = dialDemoTick * 0.65 + index * 1.2;
            const temperatureIsDemo = localDialDemoEnabled && !signals.temperature;
            const dischargeIsDemo = localDialDemoEnabled && !signals.highPressure;
            const suctionIsDemo = localDialDemoEnabled && !signals.lowPressure;
            const currentIsDemo = localDialDemoEnabled && siteId !== 'site-salinas' && !signals.compressorAmps;
            const temperatureValue = signals.temperature?.value ??
              (temperatureIsDemo ? -38 + Math.sin(demoPhase) * 4 - index * 1.2 : null);
            const dischargeValue = signals.highPressure?.value ??
              (dischargeIsDemo ? 218 + Math.sin(demoPhase + 0.8) * 22 + index * 8 : null);
            const suctionValue = signals.lowPressure?.value ??
              (suctionIsDemo ? 34 + Math.sin(demoPhase + 1.6) * 7 + index * 2 : null);
            const currentValue = currentDialValue(siteId, signals.compressorAmps?.value ?? null) ??
              (currentIsDemo ? 47 + Math.sin(demoPhase + 2.3) * 6 + index * 4 : null);
            const pumpCurrentValue = signals.pumpAmps?.value ?? null;
            const runStateText = highPressureStop
              ? 'High pressure stop'
              : status === true
                ? 'Running'
                : status === false
                  ? 'Stopped'
                  : signals.running
                    ? 'Last state retained'
                  : signals.ambiguousAliasCount
                    ? 'Device mapping pending'
                    : 'Waiting for PLC';

            return (
              <article className="salinas-dashboard__condenser-card" key={asset.assetId}>
                <header>
                  <div className="salinas-dashboard__unit-index">0{index + 1}</div>
                  <div>
                    <p className="eyebrow">{asset.manufacturer} {asset.productFamily}</p>
                    <h3>{asset.displayName}</h3>
                    <span>
                      {asset.nominalHorsepower} HP air-cooled condensing unit
                      {asset.cascadePairId
                        ? ` · Cascade pair ${asset.cascadePairId.match(/(\d+)$/)?.[1] ?? ''} · ${asset.cascadeStageRole === 'process_stage' ? 'Process stage' : 'Cascade stage'}`
                        : asset.equipmentDuty === 'freezer'
                          ? ' · Independent freezer duty'
                        : ''}
                    </span>
                    {pressurePairs.some(p => p.channel === asset.dashboardChannel && p.ke2Address) &&
                      <div><a href={'#ke2-' + asset.dashboardChannel.toLowerCase()}>
                        {asset.dashboardChannel} KE2 Temp + Valve ↓
                      </a></div>}
                    {pressurePairs.some(p => p.channel === asset.dashboardChannel) &&
                      <div><a href={'#suction-' + asset.dashboardChannel.toLowerCase()}>
                        {asset.dashboardChannel} KE2 trends · pressures, temperatures, superheat &amp; valve ↓
                      </a></div>}
                  </div>
                  <span className={`salinas-dashboard__run-state ${highPressureStop ? 'is-alarm' : status === true ? 'is-running' : status === false ? 'is-stopped' : ''}`}>
                    {runStateText}
                  </span>
                </header>

                <div className="salinas-dashboard__gauge-grid">
                  {!siteUsesSharedProcessLoop ? (
                    <TelemetryDial3D label="Process temperature" status={signals.sensorStatus.temperature} value={temperatureValue} unit="°F" minimum={-50} maximum={100} detail={temperatureIsDemo ? 'Local demo signal' : signalDetail(signals.temperature, 'Display range', telemetry.status === 'error')} accent="cyan" demo={temperatureIsDemo} goal={PROCESS_TEMPERATURE_GOAL} zones={PROCESS_TEMPERATURE_ZONES} scale={PROCESS_TEMPERATURE_SCALE} renderer="glossy-svg" />
                  ) : null}
                  <TelemetryDial3D label="High Pressure" status={signals.sensorStatus.highPressure} value={dischargeValue} unit="PSI" minimum={0} maximum={500} detail={dischargeIsDemo ? 'Local demo signal' : signalDetail(signals.highPressure, 'High pressure range', telemetry.status === 'error')} accent="gold" demo={dischargeIsDemo} zones={DISCHARGE_PRESSURE_ZONES} scale={DISCHARGE_PRESSURE_SCALE} renderer="glossy-svg" />
                  <TelemetryDial3D label="Low Pressure" status={signals.sensorStatus.lowPressure} value={suctionValue} unit="PSI" minimum={-14.7} maximum={300} detail={suctionIsDemo ? 'Local demo signal' : signalDetail(signals.lowPressure, 'Low pressure range', telemetry.status === 'error')} accent="violet" demo={suctionIsDemo} zones={SUCTION_PRESSURE_ZONES} scale={SUCTION_PRESSURE_SCALE} renderer="glossy-svg" />
                  <TelemetryDial3D label="Compressor current" status={signals.sensorStatus.compressorAmps} value={currentValue} unit="A" minimum={0} maximum={120} detail={currentIsDemo ? 'Local demo signal' : signalDetail(signals.compressorAmps, ampsReference.length ? `Catalog RLA ${ampsReference.join('-')} A` : 'Current range', telemetry.status === 'error')} accent="lime" demo={currentIsDemo} renderer="glossy-svg" />
                  {!siteUsesSharedProcessLoop ? (
                    <TelemetryDial3D label="Pump current" status={signals.sensorStatus.pumpAmps} value={pumpCurrentValue} unit="A" minimum={0} maximum={120} detail={signalDetail(signals.pumpAmps, 'Awaiting sensor', telemetry.status === 'error')} accent="cyan" renderer="glossy-svg" />
                  ) : null}
                </div>

                <div className="salinas-dashboard__unit-analysis">
                  <div>
                    <span>Entering-air input</span>
                    <strong>{oneDecimalFormatter.format(analysis.ambientTemperatureF)} °F</strong>
                    <small>{analysis.ambientSource.replaceAll('_', ' ')}</small>
                  </div>
                  <div>
                    <span>Suction-table input</span>
                    <strong>{oneDecimalFormatter.format(analysis.suctionTemperatureF)} °F</strong>
                    <small>{suctionSourceLabel(analysis.suctionSource, draft.solvent)}</small>
                  </div>
                  <div>
                    <span>Total compressor runtime</span>
                    <strong>{formatRuntimeMinutes(signals.compressorRuntimeMinutes?.value ?? null)}</strong>
                    <small>PLC accumulated minutes</small>
                  </div>
                  <div>
                    <span>Temperature setpoint</span>
                    <strong>{formatValue(signals.setpoint?.value ?? null, ` ${displayTelemetryUnit(signals.setpoint?.point.unit, { temperature: true }) || '°F'}`, 1)}</strong>
                    <small>{signals.systemOn?.value === false ? 'System disabled' : 'Normal cycle target'}</small>
                  </div>
                  <div className="salinas-dashboard__capacity-result">
                    <span>Catalog capacity estimate</span>
                    <strong>{formatCapacityRange(analysis.capacityRange)}</strong>
                    <small>{analysis.capacityBlockedReason ?? capacityStatusText(analysis.evaluations)}</small>
                  </div>
                </div>

                <footer>
                  <span><Cpu size={15} /> {analysis.selectedVariants.length ? variantName(analysis.selectedVariants[0]) : 'Nameplate model pending'}</span>
                  <span><BookOpen size={15} /> {
                    asset.catalogVariantId || asset.catalogVariantCandidates.length
                      ? `${analysis.catalog.source.publicationNumber} pages ${analysis.evaluations.map(({ variant }) => variant.capacityTable.sourcePage).join(', ') || 'pending'}`
                      : 'Manufacturer source pending'
                  }</span>
                  {signals.ambiguousAliasCount ? <span><CircleAlert size={15} /> Assign a production telemetry device ID</span> : null}
                </footer>
              </article>
            );
          })}
        </div>
      </section>
        </>
      ) : null}

      {pressurePairs.map(profile => (
        <Fragment key={profile.deviceId + profile.channel}>
          {profile.ke2Address && (
            <Ke2DashboardSection circuit={profile} points={telemetry.points} fetchFailed={telemetry.status === 'error'} />
          )}
          <SuctionHistoryPanel profile={profile} />
        </Fragment>
      ))}

      {view === 'overview' && siteId === 'site-golddrop' ? (
        <Ke2DashboardSection points={telemetry.points} fetchFailed={telemetry.status === 'error'} />
      ) : null}

      {view === 'connectivity' ? (
      <section className="salinas-dashboard__performance-summary">
        <div>
          <p className="eyebrow">System estimate</p>
          <h2>{draft.arrangement === 'multiple_parallel_same_system' ? 'Parallel capacity context' : 'Configuration capacity context'}</h2>
          <p>
            Capacity changes with entering-air and suction conditions. This result is derived from the manufacturer
            tables and is not a measurement of process load or condenser heat rejection.
          </p>
        </div>
        <div className="salinas-dashboard__capacity-figure">
          <span>{usesFreshRunStateForCapacity ? 'Active-unit estimate' : 'Configured potential'}</span>
          <strong>{formatCapacityRange(systemCapacityRange)}</strong>
          <b>{formatTonsRange(systemCapacityRange)}</b>
          <small>
            {exactParallelEvaluation
              ? hasCurrentRunStates
                ? exactParallelEvaluation.message
                : exactParallelEvaluation.status === 'ok'
                  ? 'Configured scenario assumes all condensers are active; live run states are not available.'
                  : exactParallelEvaluation.message
              : draft.arrangement === 'multiple_separate_systems' || draft.arrangement === 'multiple_high_side_subcooling'
                ? 'A combined capacity total is intentionally unavailable for this arrangement.'
                : firstCapacityBlock ?? 'Complete the per-unit confirmations to enable the checked calculation.'}
          </small>
        </div>
        <div className="salinas-dashboard__performance-meta">
          <div><span>Arrangement</span><strong>{equipmentRecord.selectionOptions.condenserArrangement.find((option) => option.value === draft.arrangement)?.label}</strong></div>
          <div><span>Model basis</span><strong>{confirmedModelCount} of {analyses.length} models selected in draft</strong></div>
          <div><span>Power calculation</span><strong>Awaiting measured 3-phase kW</strong></div>
        </div>
      </section>
      ) : null}

      <section className="salinas-dashboard__context-grid is-single">
        {view === 'connectivity' ? (
        <article className="salinas-dashboard__panel">
          <div className="salinas-dashboard__panel-heading">
            <span className="salinas-dashboard__panel-icon"><Database size={22} /></span>
            <div><p className="eyebrow">Signal readiness</p><h3>{readyCount} of {readinessRows.length} diagnostic inputs ready</h3></div>
          </div>
          <div className="salinas-dashboard__readiness-list">
            {readinessRows.map((row) => (
              <div key={row.label}>
                <DataStatus available={row.available}>{row.label}</DataStatus>
                <span>{row.unlocks}</span>
              </div>
            ))}
          </div>
        </article>
        ) : null}

        {view === 'specs' ? (
        <article className="salinas-dashboard__panel">
          <div className="salinas-dashboard__panel-heading">
            <span className="salinas-dashboard__panel-icon"><Zap size={22} /></span>
            <div><p className="eyebrow">Electrical reference</p><h3>Nameplate-dependent limits</h3></div>
          </div>
          <div className="salinas-dashboard__electrical-list">
            {analyses.map((analysis) => {
              const variants = analysis.selectedVariants.length
                ? analysis.selectedVariants
                : analysis.asset.catalogVariantCandidates
                    .map((candidateId) => variantById.get(candidateId))
                    .filter((variant): variant is CondenserCatalogVariant => Boolean(variant));
              const ratings =
                analysis.configuration.voltage === 'unconfirmed' ||
                analysis.configuration.frequencyHz === 'unconfirmed'
                  ? []
                  : variants
                      .map((variant) =>
                        variant.electricalRatings.find((candidate) =>
                          candidate.supplyOptions.some(
                            (supply) =>
                              supply.voltage === analysis.configuration.voltage &&
                              supply.frequencyHz === analysis.configuration.frequencyHz
                          )
                        )
                      )
                      .filter((rating): rating is CatalogElectricalRating => Boolean(rating));
              return (
                <div key={analysis.asset.assetId}>
                  <strong>
                    {analysis.asset.displayName} - {analysis.selectedVariants.length
                      ? variantName(analysis.selectedVariants[0])
                      : 'candidate models'}
                  </strong>
                  {ratings.length ? (
                    <span>
                      RLA {formatNumericRange(ratings.map((rating) => rating.compressorRlaA))} A - LRA{' '}
                      {formatNumericRange(ratings.map((rating) => rating.compressorLraA))} A - fan FLA{' '}
                      {formatNumericRange(
                        ratings.flatMap((rating) =>
                          rating.totalCondenserFanFlaA === null ? [] : [rating.totalCondenserFanFlaA]
                        )
                      )} A
                    </span>
                  ) : (
                    <span>Confirm this unit frequency and voltage to load RLA, LRA and fan FLA.</span>
                  )}
                </div>
              );
            })}
          </div>
          <p className="salinas-dashboard__source-note">
            Amperage ratings are not real power. kW, COP and EER stay unavailable until a power meter or a validated manufacturer power map is added.
          </p>
        </article>
        ) : null}
      </section>

      {view === 'specs' ? (
        <>
      <section className="salinas-dashboard__section">
        <div className="salinas-dashboard__section-heading">
          <div>
            <p className="eyebrow">Manufacturer source data</p>
            <h2>Complete R404A cooling tables</h2>
          </div>
          <span className="salinas-dashboard__manual-badge"><BookOpen size={15} /> RU-NG2-0617A</span>
        </div>
        <p className="salinas-dashboard__table-intro">
          All 64 published rating points are retained below. Values are BTU/h at 60 Hz with 20 °F compressor
          superheat. The evaluator interpolates only inside this envelope and never silently extrapolates.
        </p>

        <div className="salinas-dashboard__rating-tables">
          {catalog.modelVariants.map((variant) => (
            <details
              key={variant.catalogVariantId}
              open={analyses.some((analysis) => analysis.configuration.variant === variant.catalogVariantId)}
            >
              <summary>
                <div>
                  <strong>{compressorDisplayName(variant)}</strong>
                  <span>{variant.baseModelPattern} · Manual page {variant.capacityTable.sourcePage}</span>
                </div>
                <span>View 32 points</span>
              </summary>
              <div className="salinas-dashboard__table-scroll">
                <table>
                  <thead>
                    <tr>
                      <th>Ambient / suction</th>
                      {variant.capacityTable.suctionTemperaturesF.map((temperature) => <th key={temperature}>{temperature} °F</th>)}
                    </tr>
                  </thead>
                  <tbody>
                    {variant.capacityTable.rows.map((row) => (
                      <tr key={row.ambientTemperatureF}>
                        <th>{row.ambientTemperatureF} °F</th>
                        {row.capacityBtuPerHour.map((capacity, index) => (
                          <td key={`${row.ambientTemperatureF}-${variant.capacityTable.suctionTemperaturesF[index]}`}>
                            {capacity === null ? '--' : numberFormatter.format(capacity)}
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </details>
          ))}
        </div>
      </section>

      <section className="salinas-dashboard__spec-strip">
        <div><span>Cabinet</span><strong>FD3</strong></div>
        <div><span>Condenser fans</span><strong>2 per unit</strong></div>
        <div><span>Connections</span><strong>2-1/8 in suction · 7/8 in liquid</strong></div>
        <div><span>Dimensions</span><strong>49 x 68-5/16 x 43-7/8 in</strong></div>
        <div><span>Approx. ship weight</span><strong>1,420 lb each</strong></div>
      </section>
        </>
      ) : null}
    </div>
  );
}
