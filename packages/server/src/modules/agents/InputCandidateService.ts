import type { AgentRegistry } from './registry';
import type { TransportFactory } from '../servers/transport/TransportFactory';
import {
  InputCatalogError,
  applyInputCatalogOverlay,
  buildInputDefinitions,
  type IInputCatalog,
  type InputCandidate,
  type InputCatalogOverlay,
  type InputCatalogTarget,
} from './InputCatalog';

export const INPUT_CATALOG_SUCCESS_TTL_MS = 5 * 60_000;
export const INPUT_CATALOG_FAILURE_TTL_MS = 30_000;
export const INPUT_CATALOG_MAX_ENTRIES = 100;
/** A `refresh=true` right after the last launch of the same set does not start the harness again. */
export const INPUT_CATALOG_REFRESH_COOLDOWN_MS = 5_000;

export interface InputCandidateServiceDeps {
  registry: AgentRegistry;
  transportFactory: TransportFactory;
  /** Command definitions of a harness (`ChatCommandLoader`), applied as overrides (or added, on a harness without `/`). */
  overlaysFor(harness: string): readonly InputCatalogOverlay[];
  /** Test seam for the clock; the wall clock when omitted. */
  now?: () => number;
}

export interface InputCandidatesResult {
  candidates: InputCandidate[];
  state: 'ready' | 'unavailable';
  reason?: string;
}

type CachedOutcome =
  | { ok: true; candidates: InputCandidate[] }
  | { ok: false; reason: string };

interface CacheEntry {
  outcome: CachedOutcome;
  expiresAt: number;
  /** When the harness run that produced `outcome` was started (the refresh cooldown counts from here). */
  lastStartedAt: number;
}

export class InputCandidateService {
  private readonly cache = new Map<string, CacheEntry>();
  private readonly inflight = new Map<string, Promise<CachedOutcome>>();
  private readonly catalogs = new Map<string, IInputCatalog | null>();
  private readonly now: () => number;

  constructor(private readonly deps: InputCandidateServiceDeps) {
    this.now = deps.now ?? Date.now;
  }

  async list(harness: string, target: InputCatalogTarget, options: { refresh?: boolean } = {}): Promise<InputCandidatesResult> {
    const key = JSON.stringify([harness, target.server.name, target.cwd, target.configDir, target.surface]);
    const outcome = await this.fetchOutcome(key, harness, target, options.refresh === true);
    const overlays = this.deps.overlaysFor(harness);
    if (outcome.ok) {
      const appendCommands = this.catalogFor(harness)?.appendsFileCommands === true;
      return { candidates: applyInputCatalogOverlay(outcome.candidates, overlays, appendCommands), state: 'ready' };
    }
    return { candidates: buildInputDefinitions(overlays), state: 'unavailable', reason: outcome.reason };
  }

  /** The answer when the harness is not run at all (an untrusted or unresolvable folder): definitions only. Never cached. */
  unavailable(harness: string | null, reason: string): InputCandidatesResult {
    const overlays = harness === null ? [] : this.deps.overlaysFor(harness);
    return { candidates: buildInputDefinitions(overlays), state: 'unavailable', reason };
  }

  private validEntry(key: string, now: number): CacheEntry | undefined {
    const entry = this.cache.get(key);
    if (!entry) return undefined;
    if (entry.expiresAt <= now) {
      this.cache.delete(key);
      return undefined;
    }
    return entry;
  }

  private touch(key: string, entry: CacheEntry): void {
    this.cache.delete(key);
    this.cache.set(key, entry);
  }

  private store(key: string, entry: CacheEntry): void {
    this.cache.delete(key);
    this.cache.set(key, entry);
    while (this.cache.size > INPUT_CATALOG_MAX_ENTRIES) {
      const oldest = this.cache.keys().next().value;
      if (oldest === undefined) break;
      this.cache.delete(oldest);
    }
  }

  private async fetchOutcome(key: string, harness: string, target: InputCatalogTarget, refresh: boolean): Promise<CachedOutcome> {
    const now = this.now();
    const entry = this.validEntry(key, now);
    if (entry) {
      const coolingDown = now - entry.lastStartedAt < INPUT_CATALOG_REFRESH_COOLDOWN_MS;
      if (!refresh || coolingDown) {
        this.touch(key, entry);
        return entry.outcome;
      }
    }
    const pending = this.inflight.get(key);
    if (pending) return pending;

    const startedAt = now;
    const promise = this.query(harness, target)
      .then((outcome) => {
        const ttl = outcome.ok ? INPUT_CATALOG_SUCCESS_TTL_MS : INPUT_CATALOG_FAILURE_TTL_MS;
        this.store(key, { outcome, expiresAt: this.now() + ttl, lastStartedAt: startedAt });
        return outcome;
      })
      .finally(() => { this.inflight.delete(key); });
    this.inflight.set(key, promise);
    return promise;
  }

  private async query(harness: string, target: InputCatalogTarget): Promise<CachedOutcome> {
    const catalog = this.catalogFor(harness);
    if (!catalog) return { ok: false, reason: 'unsupported_harness' };
    try {
      return { ok: true, candidates: await catalog.list(target) };
    } catch (err) {
      const reason = err instanceof InputCatalogError ? err.reason : 'failed';
      // The reason only: a response body can carry account information.
      console.warn(`[input-candidates] ${harness} catalog unavailable: ${reason}`);
      return { ok: false, reason };
    }
  }

  private catalogFor(harness: string): IInputCatalog | null {
    if (this.catalogs.has(harness)) return this.catalogs.get(harness) ?? null;
    const provider = this.deps.registry.tryGet(harness);
    const catalog = provider?.createInputCatalog?.({ transportFactory: this.deps.transportFactory }) ?? null;
    this.catalogs.set(harness, catalog);
    return catalog;
  }
}
