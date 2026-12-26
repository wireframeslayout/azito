const TIMEOUT_MS = 3000;

/** Whether a hub answers at `url` from this machine. Nothing is sent that is worth anything. */
export async function reachHub(url: string): Promise<boolean> {
  try {
    const answer = await fetch(`${url}/api/health`, { redirect: 'error', signal: AbortSignal.timeout(TIMEOUT_MS) });
    await answer.body?.cancel();
    return answer.ok;
  } catch {
    return false;
  }
}
