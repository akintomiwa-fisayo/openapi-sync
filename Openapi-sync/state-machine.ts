import fs from "fs";
import path from "path";
import type { AxiosRequestConfig } from "axios";
import type { IApiSource, ISpecAuth } from "../types";

/**
 * Canonical ordered precedence for discovering openapi.sync config files on disk.
 * Shared across `config-loader`, `bin/cli.js`, and `mcp/server.ts` so CLI, SDK,
 * and MCP agents always resolve the exact same configuration file.
 *
 * @public
 */
export const CONFIG_FILE_PRECEDENCE = [
  "openapi.sync.js",
  "openapi.sync.ts",
  "openapi.sync.json",
] as const;

export type ConfigFileName = (typeof CONFIG_FILE_PRECEDENCE)[number];

/**
 * Find the highest-precedence openapi.sync configuration file in `cwd`.
 *
 * @public
 */
export function findConfigFile(cwd: string = process.cwd()): {
  foundPath?: string;
  searched: string[];
} {
  const searched = CONFIG_FILE_PRECEDENCE.map((file) => path.join(cwd, file));
  for (const candidate of searched) {
    if (fs.existsSync(candidate)) {
      return { foundPath: candidate, searched };
    }
  }
  return { foundPath: undefined, searched };
}

/**
 * Explicit execution modes for OpenAPI synchronization.
 * Replaces implicit combinations of `frozen`, `useSnapshot`, `writeFiles`, and `useCache`.
 *
 * - `live`: Fetch live spec, enforce explicit config pins, write generated files,
 *   update `.openapi-sync/cache.json`, `.openapi-sync/lock.json`, and snapshots.
 * - `frozen`: Fetch live spec, enforce config pins and `.openapi-sync/lock.json`
 *   match atomically before writing any files; never mutates cache or lockfile on drift.
 * - `snapshot`: Load and hash-verify `.openapi-sync/snapshots/<api>.json` offline
 *   without touching network, cache, or lockfile.
 * - `inspect`: Read-only discovery (`writeFiles: false`); parses specs without
 *   writing generated files, cache, or lockfile.
 *
 * @public
 */
export type SyncExecutionMode = "live" | "frozen" | "snapshot" | "inspect";

export interface SyncExecutionPlan {
  /** Resolved mutually exclusive execution mode */
  mode: SyncExecutionMode;
  /** Whether specs may be fetched from live URLs / source paths */
  allowNetworkFetch: boolean;
  /** Whether `.openapi-sync/lock.json` must match before proceeding */
  enforceLockfile: boolean;
  /** Whether generated output files (types, endpoints, schemas, clients) are written */
  writeGeneratedFiles: boolean;
  /** Whether `.openapi-sync/lock.json` and `.openapi-sync/snapshots/` should be updated */
  updateLockAndSnapshot: boolean;
  /** Whether `.openapi-sync/cache.json` should be reset/updated during this run */
  usePersistentStateCache: boolean;
  /** Whether all target APIs must be pre-verified before writing any files in multi-API runs */
  preflightVerifyBeforeWrite: boolean;
  /** Whether cached endpoints in `.openapi-sync/endpoints.json` may short-circuit fetching */
  allowEndpointCacheReuse: boolean;
}

/**
 * Resolve boolean sync flags into a single explicit, invariant-preserving execution plan.
 *
 * @public
 */
export function resolveSyncExecutionPlan(options?: {
  frozen?: boolean;
  useSnapshot?: boolean;
  writeFiles?: boolean;
  useCache?: boolean;
}): SyncExecutionPlan {
  const writeFiles = options?.writeFiles !== false;
  const frozen = Boolean(options?.frozen);
  const useSnapshot = Boolean(options?.useSnapshot);
  const useCache = Boolean(options?.useCache);

  if (!writeFiles) {
    return {
      mode: "inspect",
      allowNetworkFetch: !useSnapshot,
      enforceLockfile: frozen || useSnapshot,
      writeGeneratedFiles: false,
      updateLockAndSnapshot: false,
      usePersistentStateCache: false,
      preflightVerifyBeforeWrite: false,
      allowEndpointCacheReuse: useCache && !frozen && !useSnapshot,
    };
  }

  if (useSnapshot) {
    return {
      mode: "snapshot",
      allowNetworkFetch: false,
      enforceLockfile: true,
      writeGeneratedFiles: true,
      updateLockAndSnapshot: false,
      usePersistentStateCache: false,
      preflightVerifyBeforeWrite: false,
      allowEndpointCacheReuse: false,
    };
  }

  if (frozen) {
    return {
      mode: "frozen",
      allowNetworkFetch: true,
      enforceLockfile: true,
      writeGeneratedFiles: true,
      updateLockAndSnapshot: false,
      usePersistentStateCache: false,
      preflightVerifyBeforeWrite: true,
      allowEndpointCacheReuse: false,
    };
  }

  return {
    mode: "live",
    allowNetworkFetch: true,
    enforceLockfile: false,
    writeGeneratedFiles: true,
    updateLockAndSnapshot: true,
    usePersistentStateCache: true,
    preflightVerifyBeforeWrite: false,
    allowEndpointCacheReuse: useCache,
  };
}

/**
 * Attach or override authentication on an `IApiSource` without dropping
 * explicit pinning fields (`version`, `sha256`) or other metadata.
 *
 * @public
 */
export function mergeApiSourceAuth(
  apiSource: IApiSource,
  auth?: ISpecAuth
): IApiSource {
  if (!auth) return apiSource;
  if (typeof apiSource === "string") {
    return { url: apiSource, auth };
  }
  return { ...apiSource, auth };
}

/**
 * Convert an Axios request auth snippet returned by `promptForAuth`
 * (which may contain either `headers` or query `params`) into a valid `ISpecAuth`.
 *
 * @public
 */
export function authConfigToSpecAuth(
  authConfig: Pick<AxiosRequestConfig, "headers" | "params">
): ISpecAuth | undefined {
  const params = authConfig.params as Record<string, string> | undefined;
  if (params && typeof params === "object") {
    const entries = Object.entries(params);
    if (entries.length > 0) {
      const [name, value] = entries[0];
      return {
        type: "apiKey",
        in: "query",
        name,
        value: String(value),
      };
    }
  }

  const headers = authConfig.headers as Record<string, string> | undefined;
  if (headers && typeof headers === "object" && Object.keys(headers).length > 0) {
    return {
      type: "custom",
      headers,
    };
  }

  return undefined;
}

export type ClientTypeResolutionReason =
  | "config-changed"
  | "cli-override"
  | "config-default"
  | "none";

export interface ClientTypeResolution {
  effectiveType?: string;
  reason: ClientTypeResolutionReason;
}

/**
 * Explicit state transition for resolving which client generator type `Init()`
 * should run given the current config value and manifest history.
 *
 * Precedence:
 * 1. If the user explicitly changed `clientGeneration.type` in config since the
 *    last recorded config type -> honor the new config type (`config-changed`).
 * 2. Else if a previous `generate-client --type <X>` recorded a type -> preserve
 *    that explicit override (`cli-override`).
 * 3. Else use `configClientType` (`config-default`), or `none` if unset.
 *
 * @public
 */
export function resolveEffectiveClientType(input: {
  configClientType?: string;
  recordedConfigType?: string;
  lastClientType?: string;
}): ClientTypeResolution {
  const { configClientType, recordedConfigType, lastClientType } = input;

  if (lastClientType) {
    if (
      recordedConfigType &&
      configClientType &&
      configClientType !== recordedConfigType
    ) {
      return { effectiveType: configClientType, reason: "config-changed" };
    }
    return { effectiveType: lastClientType, reason: "cli-override" };
  }

  if (configClientType) {
    return { effectiveType: configClientType, reason: "config-default" };
  }

  return { effectiveType: undefined, reason: "none" };
}

export type AutoSyncState = "idle" | "scheduled" | "running" | "stopped";

export interface AutoSyncEntryStatus {
  state: AutoSyncState;
  intervalMs?: number;
  lastError?: string;
}

/**
 * Managed lifecycle controller for `refetchInterval` auto-sync timers.
 * Prevents overlapping sync runs, catches background rejections cleanly, and
 * exposes explicit `stop(apiName?)` & `getStatus(apiName?)` controls.
 *
 * @internal
 */
export class AutoSyncScheduler {
  private entries = new Map<
    string,
    {
      state: AutoSyncState;
      timer: NodeJS.Timeout | null;
      generation: number;
      intervalMs?: number;
      lastError?: string;
    }
  >();

  schedule(
    apiName: string,
    intervalMs: number,
    task: () => Promise<unknown>,
    onError?: (err: unknown) => void,
    shouldContinue?: () => boolean
  ): void {
    const existing = this.entries.get(apiName);
    if (existing?.timer) {
      clearTimeout(existing.timer);
    }

    const generation = (existing?.generation ?? 0) + 1;
    const entry = {
      state: "scheduled" as AutoSyncState,
      timer: null as NodeJS.Timeout | null,
      generation,
      intervalMs,
      lastError: existing?.lastError,
    };
    this.entries.set(apiName, entry);

    const armTimer = () => {
      const current = this.entries.get(apiName);
      if (!current || current.generation !== generation || current.state === "stopped") {
        return;
      }
      current.state = "scheduled";
      current.timer = setTimeout(async () => {
        const active = this.entries.get(apiName);
        if (!active || active.generation !== generation || active.state === "stopped") {
          return;
        }
        if (active.state === "running") {
          armTimer();
          return;
        }

        active.timer = null;
        active.state = "running";
        try {
          await task();
          active.lastError = undefined;
        } catch (err) {
          active.lastError = err instanceof Error ? err.message : String(err);
          onError?.(err);
        } finally {
          const latest = this.entries.get(apiName);
          if (latest && latest.generation === generation && latest.state !== "stopped") {
            if (shouldContinue && !shouldContinue()) {
              latest.state = "stopped";
            } else {
              armTimer();
            }
          }
        }
      }, intervalMs);
    };

    armTimer();
  }

  stop(apiName?: string): number {
    let stoppedCount = 0;
    const targets = apiName ? [apiName] : Array.from(this.entries.keys());
    for (const key of targets) {
      const entry = this.entries.get(key);
      if (entry) {
        if (entry.timer) {
          clearTimeout(entry.timer);
          entry.timer = null;
        }
        entry.generation += 1;
        entry.state = "stopped";
        stoppedCount++;
      }
    }
    return stoppedCount;
  }

  getStatus(apiName?: string): Record<string, AutoSyncEntryStatus> {
    const out: Record<string, AutoSyncEntryStatus> = {};
    const targets = apiName ? [apiName] : Array.from(this.entries.keys());
    for (const key of targets) {
      const entry = this.entries.get(key);
      if (entry) {
        out[key] = {
          state: entry.state,
          ...(entry.intervalMs !== undefined && { intervalMs: entry.intervalMs }),
          ...(entry.lastError !== undefined && { lastError: entry.lastError }),
        };
      }
    }
    return out;
  }
}
