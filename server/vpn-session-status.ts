import 'server-only';
import { env } from '@/lib/env';
import { getVercelOidcToken } from '@/lib/vercel-oidc';
import { getOpenVpnSessionsFor } from './openvpn-access-server-client';
import { validVpnSessionStatus, type VpnSessionStatus } from '@/lib/equipment/vpn-session-status';

export async function readVpnSessionStatus(identities: string[]): Promise<VpnSessionStatus> {
  const unknown: VpnSessionStatus = { source: 'openvpn-session', state: 'unknown', observedAt: null };
  if (process.env.VPN_SESSION_MONITORING_ENABLED !== 'true' || !identities.length || identities.length > 32) return unknown;
  const sorted = [...new Set(identities)].sort();
  const token = await getVercelOidcToken();
  if (!token) return unknown;
  // The relay shares one 30s snapshot and waits for refresh on expiry. A second
  // stale-while-revalidate cache here returned expired evidence after idle periods.
  try {
    const result = await getOpenVpnSessionsFor({
      url: env.openVpnProvisioningRelayUrl,
      workloadIdentityAudience: env.gcpProvisioningWorkloadIdentityAudience,
      serviceAccountEmail: env.gcpProvisioningServiceAccountEmail
    }, sorted, token);
    return validVpnSessionStatus({
      source: result.source,
      state: result.sessions.every(session => session.connected) ? 'connected' : 'disconnected',
      observedAt: result.observedAt
    });
  } catch { return unknown; }
}
