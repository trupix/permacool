export type ConnectionTelemetryPoint = {
  deviceId: string;
  key: string;
  latestValue: unknown;
  latestTimestamp: string;
};

export type ConnectionStageState = 'healthy' | 'fault' | 'stale' | 'unmonitored' | 'checking';

export type ConnectionStage = {
  source?: 'openvpn-session';
  id: 'vpn' | 'strategy' | 'io' | 'pacRead' | 'delivery' | 'website';
  label: string;
  state: ConnectionStageState;
  status: string;
  detail: string;
  observedAt: string | null;
  ioTimes?: { checkedAt: string | null; reportedAt: string | null };
};

export type ControllerConnectionPath = {
  state: 'healthy' | 'fault' | 'stale' | 'incomplete' | 'checking';
  label: string;
  stages: ConnectionStage[];
};

type ResolvedSignal = {
  deviceId: string;
  key: string;
  value: number;
  fresh: boolean;
  timestamp: string;
};

const FUTURE_TOLERANCE_MS = 60_000;
const DEFAULT_MAXIMUM_AGE_MS = 45_000;
export const GOLDDROP_HEALTH_DEVICE = 'epic-golddrop-golddrop-epic-01-4oic';

const signalAliases = {
  heartbeat: ['controller_heartbeat', 'epic_heartbeat', 'heartbeat'],
  pacReadOk: ['node_red_pac_read_ok', 'nodered_pac_read_ok', 'pac_api_read_ok'],
  strategyRunning: ['pac_strategy_running', 'controller_strategy_running', 'strategy_running'],
  ioCommunicationOk: [
    'pac_io_communication_ok',
    'controller_io_communication_ok',
    'controller_io_communication_enabled',
  ],
  ioReady: ['controller_io_ready', 'pac_io_ready', 'io_unit_ready'],
  ioChannelFaultCount: ['io_channel_fault_count', 'pac_io_channel_fault_count']
} as const;

function normalizeKey(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]/g, '');
}

function numericValue(value: unknown): number | null {
  if (typeof value === 'boolean') return value ? 1 : 0;
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function resolveSignal(
  points: ConnectionTelemetryPoint[],
  deviceIds: string[],
  aliases: readonly string[],
  referenceTimestamp: string | null,
  maximumAgeMs: number
): ResolvedSignal | null {
  const scopedIds = new Set(deviceIds.filter(Boolean));
  if (!scopedIds.size) return null;
  const normalizedAliases = new Set(aliases.map(normalizeKey));
  const matches = points
    .filter((point) => scopedIds.has(point.deviceId) && normalizedAliases.has(normalizeKey(point.key)))
    .sort((left, right) => Date.parse(right.latestTimestamp) - Date.parse(left.latestTimestamp));
  if (!matches.length) return null;

  const point = matches[0];
  const value = numericValue(point.latestValue);
  if (value === null) return null;
  const observedAt = Date.parse(point.latestTimestamp);
  const referenceTime = referenceTimestamp ? Date.parse(referenceTimestamp) : Date.now();
  const futureTolerance = point.deviceId === GOLDDROP_HEALTH_DEVICE ? 5_000 : FUTURE_TOLERANCE_MS;
  const fresh = Number.isFinite(observedAt) && Number.isFinite(referenceTime) &&
    referenceTime - observedAt <= maximumAgeMs && observedAt - referenceTime <= futureTolerance;
  return { deviceId: point.deviceId, key: point.key, value, fresh, timestamp: point.latestTimestamp };
}

function booleanStage(
  id: ConnectionStage['id'],
  label: string,
  signal: ResolvedSignal | null,
  healthyStatus: string,
  faultStatus: string,
  unmonitoredDetail: string,
  healthyDetail: string,
  faultDetail: string
): ConnectionStage {
  if (!signal) {
    return { id, label, state: 'unmonitored', status: 'Not monitored', detail: unmonitoredDetail, observedAt: null };
  }
  if (!signal.fresh) {
    return { id, label, state: 'stale', status: 'Stale', detail: 'The last reported check is older than 45 seconds.', observedAt: signal.timestamp };
  }
  if (signal.deviceId === GOLDDROP_HEALTH_DEVICE && ![0, 1].includes(signal.value)) {
    return { id, label, state: 'checking', status: 'Unverified',
      detail: 'Waiting for a valid 0 or 1 report from GoldDrop.', observedAt: signal.timestamp };
  }
  return signal.value !== 0
    ? { id, label, state: 'healthy', status: healthyStatus, detail: healthyDetail, observedAt: signal.timestamp }
    : { id, label, state: 'fault', status: faultStatus, detail: faultDetail, observedAt: signal.timestamp };
}

export function resolveControllerConnectionPath({
  points,
  deviceIds,
  referenceTimestamp,
  feedStatus,
  maximumAgeMs = DEFAULT_MAXIMUM_AGE_MS,
  vpnStatus,
  vpnChecking = false,
  vpnReferenceTimestamp,
  goldDropCheck,
  singleControllerCheck,
  showIoTimes = false
}: {
  points: ConnectionTelemetryPoint[];
  deviceIds: string[];
  referenceTimestamp: string | null;
  feedStatus: 'loading' | 'ready' | 'error';
  maximumAgeMs?: number;
  showIoTimes?: boolean;
  vpnChecking?: boolean;
  vpnReferenceTimestamp?: string;
  goldDropCheck?: { now: string; feedSource: string | null };
  // For a site with unresolved duplicate registrations. Evaluate actual observations
  // against the current clock, never against the age of a cached page or another device.
  singleControllerCheck?: { now: string; feedSource: string | null };
  vpnStatus?: { source: 'openvpn-session'; state: 'connected' | 'disconnected' | 'unknown'; observedAt: string | null };
}): ControllerConnectionPath {
  let scopedDeviceIds = [...new Set(deviceIds.filter(Boolean))];
  let ambiguous = false;
  let latestReceipt: ConnectionTelemetryPoint | undefined;
  const feedTimestamp = referenceTimestamp;
  const goldDrop = !!goldDropCheck || scopedDeviceIds.includes(GOLDDROP_HEALTH_DEVICE);
  if (goldDrop) scopedDeviceIds = scopedDeviceIds.filter(id => id === GOLDDROP_HEALTH_DEVICE);
  if (goldDropCheck) {
    referenceTimestamp = goldDropCheck.now;
    if (!['database', 'saved-database'].includes(goldDropCheck.feedSource ?? '')) points = [];
  }
  if (singleControllerCheck) {
    referenceTimestamp = singleControllerCheck.now;
    const now = Date.parse(referenceTimestamp);
    const registered = new Set(scopedDeviceIds);
    const reports = ['database', 'saved-database'].includes(singleControllerCheck.feedSource ?? '')
      ? points.filter(p => registered.has(p.deviceId) && numericValue(p.latestValue) !== null &&
        Date.parse(p.latestTimestamp) <= now + FUTURE_TOLERANCE_MS)
        .sort((a, b) => Date.parse(b.latestTimestamp) - Date.parse(a.latestTimestamp))
      : [];
    const current = reports.filter(p => now - Date.parse(p.latestTimestamp) <= maximumAgeMs);
    scopedDeviceIds = [...new Set((current.length ? current : reports).map(p => p.deviceId))];
    ambiguous = scopedDeviceIds.length > 1;
    if (ambiguous) scopedDeviceIds = []; // Never assemble a single controller path from competing reporters.
    latestReceipt = reports.find(p => scopedDeviceIds.includes(p.deviceId));
    points = reports;
  }
  const heartbeat = resolveSignal(points, scopedDeviceIds, signalAliases.heartbeat, referenceTimestamp, maximumAgeMs);
  const pacReadOk = resolveSignal(points, scopedDeviceIds, signalAliases.pacReadOk, referenceTimestamp, maximumAgeMs);
  const strategyRunning = resolveSignal(points, scopedDeviceIds, signalAliases.strategyRunning, referenceTimestamp, maximumAgeMs);
  const ioCommunicationOk = resolveSignal(points, scopedDeviceIds, signalAliases.ioCommunicationOk, referenceTimestamp, maximumAgeMs);
  const ioReady = resolveSignal(points, scopedDeviceIds, signalAliases.ioReady, referenceTimestamp, maximumAgeMs);
  const ioChannelFaultCount = resolveSignal(points, scopedDeviceIds, signalAliases.ioChannelFaultCount, referenceTimestamp, maximumAgeMs);

  const vpnTime = vpnStatus?.observedAt ? Date.parse(vpnStatus.observedAt) : NaN;
  const vpnReference = vpnReferenceTimestamp ? Date.parse(vpnReferenceTimestamp) : referenceTimestamp ? Date.parse(referenceTimestamp) : Date.now();
  const vpnFresh = Number.isFinite(vpnTime) && vpnReference - vpnTime <= 60_000 && vpnTime - vpnReference <= 5_000;
  const vpnVerified = vpnStatus?.source === 'openvpn-session' && vpnFresh && ['connected', 'disconnected'].includes(vpnStatus.state);
  const vpn: ConnectionStage = vpnChecking && !vpnStatus ? {
    id: 'vpn', label: 'VPN and EPIC', source: 'openvpn-session',
    state: 'checking', status: 'Checking VPN…',
    detail: 'Waiting for the latest OpenVPN session report.', observedAt: null
  } : {
    id: 'vpn', label: 'VPN and EPIC', source: 'openvpn-session',
    state: !vpnVerified ? 'unmonitored' : vpnStatus?.state === 'connected' ? 'healthy' : 'fault',
    status: !vpnVerified ? (singleControllerCheck ? 'Not monitored' : 'VPN session unverified') : vpnStatus?.state === 'connected' ? 'Connected' : 'Disconnected',
    detail: !vpnVerified ? 'Direct OpenVPN status is missing, stale, or unavailable. PAC reachability is separate.' :
      vpnStatus?.state === 'connected' ? 'OpenVPN confirms active sessions for the authorized PLC identities.' :
      'A successful OpenVPN check found at least one authorized PLC identity disconnected.',
    observedAt: vpnVerified ? vpnStatus!.observedAt : null
  };
  const strategy = booleanStage(
    'strategy',
    'PAC strategy',
    strategyRunning,
    'Running',
    'Stopped',
    'Publish pac_strategy_running from the read-only health flow.',
    'PAC Control reports that the strategy is running.',
    'The controller is reachable, but the PAC strategy reports stopped.'
  );

  let io: ConnectionStage;
  if ((!ioCommunicationOk && !ioReady && !ioChannelFaultCount) ||
      (singleControllerCheck && !ioCommunicationOk && ioReady?.value !== 0 && !(ioChannelFaultCount && ioChannelFaultCount.value > 0))) {
    io = {
      id: 'io',
      label: 'Physical I/O boards',
      state: 'unmonitored',
      status: 'Not monitored',
        detail: 'Publish verified pac_io_communication_ok from the read-only health flow. Channel diagnostics are separate.',
      observedAt: null
    };
  } else if (
    (ioCommunicationOk && !ioCommunicationOk.fresh) ||
    (ioReady && !ioReady.fresh) ||
    (ioChannelFaultCount && !ioChannelFaultCount.fresh)
  ) {
    io = {
      id: 'io',
      label: 'Physical I/O boards',
      state: 'stale',
      status: 'Stale',
      detail: 'The last physical I/O check is older than 45 seconds.',
      observedAt: ioCommunicationOk?.timestamp ?? ioReady?.timestamp ?? ioChannelFaultCount?.timestamp ?? null
    };
    } else if (ioCommunicationOk && ![0, 1].includes(ioCommunicationOk.value)) {
      io = { id: 'io', label: 'Physical I/O boards', state: 'checking', status: 'Unverified',
        detail: 'Waiting for a fresh, completed PAC I/O communication check. Sensor and output health are not implied.',
        observedAt: ioCommunicationOk.timestamp };
    } else {
      const communicationHealthy = ioCommunicationOk?.value === 1;
    const ioUnitReady = ioReady?.value !== 0;
    const channelsHealthy = ioChannelFaultCount ? ioChannelFaultCount.value === 0 : true;
    const healthy = communicationHealthy && ioUnitReady && channelsHealthy;
    io = {
      id: 'io',
      label: 'Physical I/O boards',
      state: healthy ? 'healthy' : 'fault',
      status: healthy ? 'Communicating' : 'Disconnected / faulted',
      detail: healthy
          ? (ioChannelFaultCount
            ? 'PAC reports I/O communication available and zero reported channel faults. This does not prove physical output operation.'
            : (goldDrop && ioCommunicationOk?.key === 'controller_io_communication_ok'
              ? 'Read-only OptoMMP checks confirm the expected slot 0 and 1 modules are present and the aggregate analog scan is advancing. Individual channel health and physical output operation are not verified.'
              : 'PAC reports I/O communication available. Individual sensor/channel faults and physical output operation are not verified by this check.'))
        : `PAC reports ${communicationHealthy ? 'communication enabled' : 'communication unavailable'}, ${ioUnitReady ? 'I/O unit ready' : 'I/O unit not ready'}, and ${ioChannelFaultCount?.value ?? 'unknown'} channel fault(s).`,
      observedAt: ioCommunicationOk?.timestamp ?? ioReady?.timestamp ?? ioChannelFaultCount?.timestamp ?? null
    };
  }

  if (showIoTimes) {
    // Repeated reports carry the same PAC check value. Never substitute the report
    // timestamp, the page clock, or an age calculation for a missing check time.
    const report = ioCommunicationOk?.key === 'pac_io_communication_ok' ? ioCommunicationOk : null;
    const checked = report && points.find(p => p.deviceId === report.deviceId && p.key === 'pac_io_last_checked_unix_s');
    const seconds = checked?.latestValue;
    const checkedMs = typeof seconds === 'number' && Number.isSafeInteger(seconds) && seconds > 0 ? seconds * 1000 : NaN;
    const reportMs = report ? Date.parse(report.timestamp) : NaN;
    io.ioTimes = {
      checkedAt: checked && checkedMs <= Date.parse(checked.latestTimestamp) && checkedMs <= reportMs
        ? new Date(checkedMs).toISOString() : null,
      reportedAt: Number.isFinite(reportMs) ? report!.timestamp : null
    };
    if (io.state === 'stale' && report && !report.fresh) io.detail = 'The last Node-RED I/O report is older than 45 seconds.';
  }

  const pacRead = booleanStage(
    'pacRead',
    'Node-RED PAC read',
    pacReadOk,
    'Reading',
    'Read failed',
    'Publish node_red_pac_read_ok from the read-only health flow.',
    goldDrop ? 'The most recent read-only PAC check succeeded. Sensor quality is checked separately.' :
      'Node-RED can read PAC Control without writing to the strategy.',
    'Node-RED is running but its PAC API read is failing.'
  );

  // A failed probe does not publish a strategy state. Keep its last real
  // timestamp, but never show an older "Running" as a successful new read.
  // A simultaneous or later independent strategy check is still valid.
  if (goldDrop && pacRead.state === 'fault' && pacRead.observedAt && strategyRunning?.fresh &&
      (strategy.state === 'healthy' || strategy.state === 'fault') &&
      Date.parse(pacRead.observedAt) > Date.parse(strategyRunning.timestamp)) {
    strategy.detail = `Last confirmed: ${strategy.status.toLowerCase()}. A newer PAC read failed.`;
    strategy.status = 'Unverified';
    strategy.state = 'checking';
  }

  // Independent I/O and strategy traffic cannot stand in for a stopped
  // GoldDrop heartbeat. Never extend the health window to the 125 s batch rate.
  const deliveryEvidence = goldDrop ? heartbeat : [heartbeat, pacReadOk, strategyRunning, ioCommunicationOk, ioChannelFaultCount]
    .filter((signal): signal is ResolvedSignal => signal !== null)
    .sort((left, right) => Date.parse(right.timestamp) - Date.parse(left.timestamp))[0] ?? null;
  let delivery: ConnectionStage = !deliveryEvidence
    ? {
        id: 'delivery', label: 'Telemetry delivery', state: 'unmonitored', status: 'Not monitored',
        detail: goldDrop ? 'Waiting for the dedicated GoldDrop heartbeat.' :
          'No site-scoped health signal has reached PermaCool yet.', observedAt: null
      }
    : !deliveryEvidence.fresh
      ? {
          id: 'delivery', label: 'Telemetry delivery', state: 'stale', status: 'Stale',
          detail: 'The latest controller health delivery is older than 45 seconds.', observedAt: deliveryEvidence.timestamp
        }
      : {
          id: 'delivery', label: 'Telemetry delivery', state: 'healthy', status: 'Current',
          detail: deliveryEvidence === heartbeat ? 'The dedicated controller heartbeat is current.' : 'A current site-scoped health signal proves Node-RED delivery.',
          observedAt: deliveryEvidence.timestamp
        };

  if (singleControllerCheck && latestReceipt) {
    const fresh = Date.parse(singleControllerCheck.now) - Date.parse(latestReceipt.latestTimestamp) <= maximumAgeMs;
    delivery = { id: 'delivery', label: 'Telemetry delivery', state: fresh ? 'healthy' : 'stale',
      status: fresh ? 'Current' : 'Stale', observedAt: latestReceipt.latestTimestamp,
      detail: fresh ? 'A current reading from this controller reached PermaCool.' : 'The last stored controller reading is older than 45 seconds.' };
  }
  let website: ConnectionStage = feedStatus === 'loading'
    ? {
        id: 'website', label: 'PermaCool website', state: 'checking', status: 'Checking',
        detail: 'The protected telemetry API request is in progress.', observedAt: referenceTimestamp
      }
    : feedStatus === 'error'
      ? {
          id: 'website', label: 'PermaCool website', state: 'fault', status: 'API unavailable',
          detail: 'The authenticated dashboard could not load its telemetry API.', observedAt: referenceTimestamp
        }
      : {
          id: 'website', label: 'PermaCool website', state: 'healthy', status: 'Connected',
          detail: 'The authenticated dashboard loaded the site-scoped telemetry API.', observedAt: referenceTimestamp
        };

  const liveCheck = singleControllerCheck ?? goldDropCheck;
  if (liveCheck) {
    website.observedAt = feedTimestamp;
    if (feedStatus === 'ready' && (liveCheck.feedSource !== 'database' || !feedTimestamp)) {
      website = { ...website, state: 'unmonitored', status: 'Not monitored', observedAt: null,
        detail: 'Waiting for a verified response from the site telemetry API.' };
    } else if (feedStatus === 'ready' && !(Math.abs(Date.parse(liveCheck.now) - Date.parse(feedTimestamp!)) <= maximumAgeMs)) {
      website = { ...website, state: 'stale', status: 'Stale', detail: 'No recent response from the site telemetry API.' };
    }
    if (ambiguous) for (const stage of [strategy, io, pacRead, delivery]) {
      stage.detail = 'Multiple registered devices have readings. A single controller could not be identified; their checks are not combined.';
    }
  }
  const stages = [vpn, strategy, io, pacRead, delivery, website];
  const state = stages.some((stage) => stage.state === 'fault')
    ? 'fault'
    : stages.some((stage) => stage.state === 'stale')
      ? 'stale'
      : stages.some((stage) => stage.state === 'unmonitored')
        ? 'incomplete'
        : stages.some((stage) => stage.state === 'checking')
          ? 'checking'
          : 'healthy';

  return {
    state,
    label: state === 'healthy'
      ? 'Full connection path healthy'
      : state === 'fault'
        ? 'Connection path needs attention'
        : state === 'stale'
          ? 'Connection health is stale'
          : state === 'checking'
            ? 'Checking connection path'
            : 'Connection monitoring is incomplete',
    stages
  };
}
