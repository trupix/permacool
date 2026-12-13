// Only the first, read-only device check can be replayed here. A long pool
// wait has already used the request's retry budget; never loop on overload.
export async function initialLookup<T>(read: (phase: 'device_lookup' | 'device_lookup_retry') => Promise<T>) {
  const started = performance.now();
  try {
    return await read('device_lookup');
  } catch (error) {
    const failure = error as { code?: unknown; errorCode?: unknown } | null;
    const code = failure?.code ?? failure?.errorCode;
    const transient = code == null
      ? error instanceof Error && /can't reach database server/i.test(error.message)
      : ['P1001', 'P1002', 'P1017', 'P2024'].includes(String(code));
    if (!transient || performance.now() - started >= 6000) throw error;
    await new Promise(resolve => setTimeout(resolve, 250 + Math.random() * 350));
    return read('device_lookup_retry');
  }
}
