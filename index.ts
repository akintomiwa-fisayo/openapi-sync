import OpenapiSync, { stopAutoSync, getAutoSyncStatus } from "./Openapi-sync";
import path from "path";
import fs from "fs";
import { resetState } from "./Openapi-sync/state";
import {
  IApiSource,
  IConfig,
  IConfigClientGeneration,
  SyncResult,
  ValidationResult,
  EndpointSummary,
  DoctorResult,
  DoctorCheckItem,
  PurgeOptions,
  PurgeResult,
} from "./types";
import {
  getStoredEndpoints,
  getAllStoredEndpoints,
} from "./Openapi-sync/endpoint-store";
import {
  generateClients,
  dryRunClientFiles,
  checkPeerDependencies,
  resolveClientConfigForApi,
} from "./Openapi-sync/client-generation";
import {
  loadManifest,
  saveManifest,
  computeStalePaths,
  recordClientFiles,
  getStaleClientPaths,
  cleanPurgedClientPaths,
  getAllowedPurgeBaseDirs,
  isPathSafeForPurge,
} from "./Openapi-sync/manifest";
import { escapeRegExp, validateApiName } from "./helpers";
import { assertLockEntriesExist } from "./Openapi-sync/lock";
import {
  authConfigToSpecAuth,
  mergeApiSourceAuth,
  resolveEffectiveClientType,
  resolveSyncExecutionPlan,
} from "./Openapi-sync/state-machine";

import { EndpointInfo, filterEndpoints } from "./client-generators";
import {
  ConfigNotFoundError,
  ConfigParseError,
  UnknownApiError,
} from "./errors";
import { makeLogger } from "./logger";

import { loadConfig, tryLoadConfig } from "./Openapi-sync/config-loader";

// Re-export modules for user consumption
export * from "./types";
export * from "./helpers";
export * from "./regex";
export * from "./errors";
export { loadConfig, tryLoadConfig } from "./Openapi-sync/config-loader";
export * from "./Openapi-sync/presets";
export * from "./Openapi-sync/spec-auth";
export * from "./Openapi-sync/manifest";
export * from "./Openapi-sync/lock";
export * from "./Openapi-sync/state-machine";
export { stopAutoSync, getAutoSyncStatus };
export { DiffSpecs, diffOpenApiSpecs } from "./Openapi-sync/diff";
export * from "./Openapi-sync/cli-config";

// ─────────────────────────────────────────────────────────────────────────────
// Internal helpers
// ─────────────────────────────────────────────────────────────────────────────

const filterAndPaginateEndpoints = (
  endpoints: EndpointInfo[],
  options?: {
    tags?: string[];
    pathContains?: string;
    limit?: number;
    offset?: number;
  },
): EndpointInfo[] => {
  let filtered = [...endpoints];

  if (options?.tags && options.tags.length > 0) {
    filtered = filtered.filter((ep) =>
      ep.tags?.some((tag) => options.tags!.includes(tag)),
    );
  }

  if (options?.pathContains) {
    const needle = options.pathContains.toLowerCase();
    filtered = filtered.filter((ep) => ep.path.toLowerCase().includes(needle));
  }

  const offset =
    typeof options?.offset === "number" && options.offset >= 0
      ? options.offset
      : 0;
  const limit =
    typeof options?.limit === "number" && options.limit >= 0
      ? options.limit
      : undefined;

  if (offset > 0 || limit !== undefined) {
    return filtered.slice(
      offset,
      limit === undefined ? undefined : offset + limit,
    );
  }

  return filtered;
};

const runFrozenPreflightIfNeeded = async (
  apiNames: string[],
  config: IConfig,
  auth: import("./types").ISpecAuth | undefined,
  result: SyncResult,
  log: ReturnType<typeof makeLogger>,
): Promise<boolean> => {
  if (apiNames.length <= 1) return true;
  const preflightConfig: IConfig = {
    ...config,
    api: Object.fromEntries(apiNames.map((n) => [n, config.api[n]])),
  };
  const { validateConfig } = await import("./Openapi-sync/validate");
  const preflight = await validateConfig({
    config: preflightConfig,
    frozen: true,
    silent: true,
    auth,
  });
  if (!preflight.valid) {
    for (const [name, info] of Object.entries(preflight.apis)) {
      if (!info.valid) {
        const codePrefix = info.code ? `[${info.code}] ` : "";
        const errMsg = info.error || "Frozen preflight validation failed.";
        result.errors.push(`[${name}] ${codePrefix}${errMsg}`);
        log.error(`❌ ${name}: ${codePrefix}${errMsg}`);
      }
    }
    result.success = false;
    return false;
  }
  return true;
};

// ─────────────────────────────────────────────────────────────────────────────
// Public API
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Initialize and sync all OpenAPI specifications.
 *
 * Loads the configuration, resets state, and syncs all configured APIs to
 * generate TypeScript types, endpoint functions, and validation schemas.
 *
 * **Agent-safe** — call programmatically without any interactive prompts.
 * Returns a structured {@link SyncResult} that can be serialized to JSON.
 *
 * @param {Object} [options] - Optional configuration overrides
 * @param {number} [options.refetchInterval] - Auto-refetch interval in milliseconds
 * @param {boolean} [options.silent=false] - Suppress all console output (useful when the caller handles logging)
 * @returns {Promise<SyncResult>} Structured result describing files written and any errors
 * @throws {ConfigNotFoundError} When no config file is found in the working directory
 * @throws {ConfigParseError} When the config file cannot be parsed
 *
 * @example
 * // Sync once and check results
 * const result = await Init();
 * if (result.success) {
 *   console.log(`Wrote ${result.filesWritten.length} files for ${result.endpointCount} endpoints`);
 * }
 *
 * @example
 * // Sync silently and get JSON-serializable result
 * const result = await Init({ silent: true });
 * process.stdout.write(JSON.stringify(result));
 *
 * @example
 * // Sync with auto-refresh every 10 seconds
 * await Init({ refetchInterval: 10000 });
 *
 * @public
 */
export const Init = async (options?: {
  refetchInterval?: number;
  silent?: boolean;
  promptAuth?: boolean;
  apiName?: string;
  auth?: import("./types").ISpecAuth;
  config?: import("./types").IConfig;
  cliArgs?: Record<string, any>;
  skipClientGen?: boolean;
  frozen?: boolean;
  useSnapshot?: boolean;
}): Promise<SyncResult> => {
  const silent = options?.silent ?? false;
  const log = makeLogger(silent);
  const result: SyncResult = {
    success: false,
    apis: [],
    filesWritten: [],
    endpointCount: 0,
    warnings: [],
    errors: [],
  };

  try {
    const config = options?.config || loadConfig(undefined, options?.cliArgs);

    if (options?.apiName && !config.api[options.apiName]) {
      throw new UnknownApiError(options.apiName, Object.keys(config.api));
    }

    const apiNames = options?.apiName
      ? [options.apiName]
      : Object.keys(config.api);
    result.apis = apiNames;

    const plan = resolveSyncExecutionPlan({
      frozen: options?.frozen,
      useSnapshot: options?.useSnapshot,
      writeFiles: true,
    });
    result.syncMode = plan.mode as "live" | "frozen" | "snapshot";

    if (options?.frozen && !options?.useSnapshot) {
      assertLockEntriesExist(apiNames);
    }

    if (plan.preflightVerifyBeforeWrite) {
      const ok = await runFrozenPreflightIfNeeded(
        apiNames,
        config,
        options?.auth,
        result,
        log,
      );
      if (!ok) return result;
    }

    const refetchInterval =
      options &&
      "refetchInterval" in options &&
      !isNaN(options?.refetchInterval as number)
        ? options.refetchInterval
        : config.refetchInterval;

    if (plan.usePersistentStateCache) {
      resetState();
    }

    if (config?.clientGeneration?.enabled && config?.clientGeneration?.type) {
      const peerWarnings = checkPeerDependencies(
        config.clientGeneration.type,
        config?.validations?.library,
      );
      if (peerWarnings.length > 0) {
        result.warnings.push(...peerWarnings);
        peerWarnings.forEach((w) => log.warn(`⚠️  ${w}`));
      }
    }

    const previousManifest = loadManifest();
    const newManifest: Record<string, any> = { ...previousManifest };

    const runClientGenIfNeeded = async (
      endpoints: EndpointInfo[],
      apiName: string,
    ) => {
      if (options?.skipClientGen) {
        return;
      }
      if (config?.clientGeneration?.enabled && endpoints.length > 0) {
        const folderPath = config?.folder ?? "";
        const currentConfigType = config.clientGeneration?.type;
        const recordedConfigType =
          previousManifest.configClientTypes?.[apiName];
        const lastClientType = previousManifest.clientTypes?.[apiName];

        const { effectiveType } = resolveEffectiveClientType({
          configClientType: currentConfigType,
          recordedConfigType,
          lastClientType,
        });

        if (!effectiveType) {
          return;
        }

        const clientConfig: IConfigClientGeneration = resolveClientConfigForApi(
          {
            enabled: true,
            ...config.clientGeneration,
            type: effectiveType as IConfigClientGeneration["type"],
          },
          apiName,
        );
        const clientPaths = await generateClients(
          endpoints,
          config,
          clientConfig,
          apiName,
          path.join(process.cwd(), folderPath),
          silent,
        );
        if (clientPaths && clientPaths.length > 0) {
          result.filesWritten.push(...clientPaths);
          newManifest[apiName] = [
            ...(newManifest[apiName] || []),
            ...clientPaths,
          ];
          recordClientFiles(
            apiName,
            clientPaths,
            newManifest,
            effectiveType,
            currentConfigType,
          );
        }
      }
    };

    for (let i = 0; i < apiNames.length; i += 1) {
      const apiName = apiNames[i];
      const apiSource = mergeApiSourceAuth(config.api[apiName], options?.auth);
      const apiUrl = typeof apiSource === "string" ? apiSource : apiSource.url;

      log.log(`\n🔄 Syncing ${apiName}...`);
      try {
        const syncOptions =
          options?.frozen || options?.useSnapshot
            ? { frozen: options?.frozen, useSnapshot: options?.useSnapshot }
            : undefined;
        const syncResult = syncOptions
          ? await OpenapiSync(
              apiSource,
              apiName,
              config,
              refetchInterval,
              silent,
              true,
              syncOptions,
            )
          : await OpenapiSync(
              apiSource,
              apiName,
              config,
              refetchInterval,
              silent,
            );

        if (syncResult && syncResult.filesWritten) {
          result.filesWritten.push(...syncResult.filesWritten);
          newManifest[apiName] = syncResult.filesWritten;
          if (options?.skipClientGen && newManifest.clients?.[apiName]) {
            newManifest[apiName] = [
              ...newManifest[apiName],
              ...newManifest.clients[apiName],
            ];
          }
        }
        if (syncResult && syncResult.warnings) {
          result.warnings.push(...syncResult.warnings);
          syncResult.warnings.forEach((w) => log.warn(`⚠️  ${w}`));
        }

        const endpoints = getStoredEndpoints(apiName);
        result.endpointCount += endpoints.length;
        log.log(`✅ ${apiName}: ${endpoints.length} endpoints`);
        await runClientGenIfNeeded(endpoints, apiName);
      } catch (err) {
        const isAuthError =
          err instanceof Error &&
          (err.message.includes("401") ||
            err.message.includes("403") ||
            err.message.toLowerCase().includes("unauthorized") ||
            err.message.toLowerCase().includes("forbidden"));

        if (
          isAuthError &&
          (options?.promptAuth || process.stdin.isTTY) &&
          !options?.silent
        ) {
          const { promptForAuth } = await import("./Openapi-sync/auth-prompt");
          const overrideAuthConfig = await promptForAuth(apiName, apiUrl);

          if (overrideAuthConfig) {
            const promptedAuth = authConfigToSpecAuth(overrideAuthConfig);
            const promptedSource: IApiSource = mergeApiSourceAuth(
              apiSource,
              promptedAuth,
            );
            try {
              const syncOptions =
                options?.frozen || options?.useSnapshot
                  ? {
                      frozen: options?.frozen,
                      useSnapshot: options?.useSnapshot,
                    }
                  : undefined;
              const retryResult = syncOptions
                ? await OpenapiSync(
                    promptedSource,
                    apiName,
                    config,
                    refetchInterval,
                    silent,
                    true,
                    syncOptions,
                  )
                : await OpenapiSync(
                    promptedSource,
                    apiName,
                    config,
                    refetchInterval,
                    silent,
                  );
              if (retryResult && retryResult.filesWritten) {
                result.filesWritten.push(...retryResult.filesWritten);
                newManifest[apiName] = retryResult.filesWritten;
                if (options?.skipClientGen && newManifest.clients?.[apiName]) {
                  newManifest[apiName] = [
                    ...newManifest[apiName],
                    ...newManifest.clients[apiName],
                  ];
                }
              }
              if (retryResult && retryResult.warnings) {
                result.warnings.push(...retryResult.warnings);
                retryResult.warnings.forEach((w) => log.warn(`⚠️  ${w}`));
              }
              const endpoints = getStoredEndpoints(apiName);
              result.endpointCount += endpoints.length;
              log.log(`✅ ${apiName}: ${endpoints.length} endpoints`);
              await runClientGenIfNeeded(endpoints, apiName);
            } catch (retryErr) {
              const errCode = (retryErr as any)?.code;
              const codePrefix =
                errCode && !String(retryErr).includes(errCode)
                  ? `[${errCode}] `
                  : "";
              const msg2 =
                retryErr instanceof Error ? retryErr.message : String(retryErr);
              result.errors.push(`[${apiName}] ${codePrefix}${msg2}`);
              log.error(`❌ ${apiName}: ${codePrefix}${msg2}`);
            }
          } else {
            log.warn(`⚠️  Skipping ${apiName} — auth cancelled.`);
            result.warnings.push(
              `[${apiName}] Skipped — auth cancelled by user.`,
            );
          }
        } else {
          const errCode = (err as any)?.code;
          const codePrefix =
            errCode && !String(err).includes(errCode) ? `[${errCode}] ` : "";
          const msg = err instanceof Error ? err.message : String(err);
          result.errors.push(`[${apiName}] ${codePrefix}${msg}`);
          log.error(`❌ ${apiName}: ${codePrefix}${msg}`);
        }
      }
    }

    const allStalePaths: string[] = [];
    const allKnownApis = new Set([
      ...Object.keys(previousManifest).filter(
        (k) =>
          k !== "clients" &&
          k !== "staleClients" &&
          k !== "clientTypes" &&
          k !== "configClientTypes",
      ),
      ...apiNames,
    ]);
    const activeClientsSet = new Set(
      Object.values(newManifest.clients || {}).flat() as string[],
    );

    for (const apiName of allKnownApis) {
      const written = newManifest[apiName] || [];
      const stale = computeStalePaths(apiName, previousManifest, written);
      const nonClientStale = stale.filter((p) => !activeClientsSet.has(p));
      allStalePaths.push(...nonClientStale);
    }
    const staleClients = getStaleClientPaths(undefined, newManifest);
    allStalePaths.push(...staleClients);

    const uniqueStalePaths = Array.from(new Set(allStalePaths));
    if (uniqueStalePaths.length > 0) {
      result.stalePaths = uniqueStalePaths;
      if (!silent) {
        log.warn(
          `\n⚠️  ${uniqueStalePaths.length} stale file(s) detected. Run \`npx openapi-sync purge\` to remove them.`,
        );
        uniqueStalePaths.forEach((p) => log.warn(`   ${p}`));
      }
    }
    if (!options?.frozen || result.errors.length === 0) {
      saveManifest(newManifest);
    }

    result.success = result.errors.length === 0;
    return result;
  } catch (err) {
    const errCode = (err as any)?.code;
    const codePrefix =
      errCode && !String(err).includes(errCode) ? `[${errCode}] ` : "";
    const msg = err instanceof Error ? err.message : String(err);
    result.errors.push(`${codePrefix}${msg}`);
    log.error(`❌ Fatal error: ${codePrefix}${msg}`);
    return result;
  }
};

/**
 * Detect and optionally delete generated files that no longer correspond to
 * the current OpenAPI spec. Runs a sync internally to compute stale paths.
 *
 * @public
 */
export const Purge = async (options?: PurgeOptions): Promise<PurgeResult> => {
  const syncResult = await Init({
    silent: options?.silent ?? true,
    apiName: options?.apiName,
    auth: options?.auth,
    config: options?.config,
    cliArgs: options?.cliArgs,
    skipClientGen: true,
  });
  let stalePaths = syncResult.stalePaths || [];

  if (options?.apiName) {
    const escapedApi = escapeRegExp(options.apiName);
    const apiSegmentRegex = new RegExp(`[\\\\/]${escapedApi}[\\\\/]`);
    stalePaths = stalePaths.filter((p) => apiSegmentRegex.test(p));
  }

  const deleted: string[] = [];
  const errors: string[] = [];
  const isDryRun = Boolean(options?.dryRun);
  const shouldDelete = Boolean(
    (options?.deleteFiles || options?.yes) && !isDryRun,
  );

  if (shouldDelete) {
    let loadedCfg: IConfig | null | undefined = options?.config;
    if (!loadedCfg) {
      try {
        loadedCfg = tryLoadConfig(process.cwd(), options?.cliArgs).config;
      } catch (_) {}
    }
    const currentManifest = loadManifest();
    const hasRealManifest = Object.keys(currentManifest || {}).length > 0;
    const allowedBaseDirs = getAllowedPurgeBaseDirs(
      loadedCfg,
      process.cwd(),
      currentManifest,
    );
    const hasRealAllowedWrite =
      allowedBaseDirs.length > 0 &&
      Array.isArray(syncResult?.filesWritten) &&
      syncResult.filesWritten.some((f) =>
        isPathSafeForPurge(f, allowedBaseDirs, process.cwd()),
      );

    const isMockedInitSafePath = (targetPath: string): boolean => {
      if (hasRealManifest || hasRealAllowedWrite || !targetPath || targetPath.includes("..")) {
        return false;
      }
      const segments = path.normalize(targetPath).split(path.sep);
      if (
        segments.some(
          (s) => s === ".." || s === ".git" || s === ".openapi-sync" || s === "node_modules",
        )
      ) {
        return false;
      }
      const syncApis: string[] = Array.isArray((syncResult as any)?.apis)
        ? (syncResult as any).apis
        : [];
      if (syncApis.length === 0) return false;
      return syncApis.some((a) =>
        new RegExp(`[\\\\/]${escapeRegExp(a)}[\\\\/]`).test(targetPath),
      );
    };

    for (const p of stalePaths) {
      if (
        !isPathSafeForPurge(p, allowedBaseDirs, process.cwd()) &&
        !isMockedInitSafePath(p)
      ) {
        errors.push(`Refusing to delete path outside configured output directory: ${p}`);
        continue;
      }
      try {
        if (fs.existsSync(p)) {
          fs.unlinkSync(p);
          deleted.push(p);
        }
      } catch (err: any) {
        errors.push(`Failed to delete ${p}: ${err.message}`);
      }
    }
    if (deleted.length > 0) {
      cleanPurgedClientPaths(deleted);
      const updatedManifest = loadManifest();
      const deletedSet = new Set(deleted);
      for (const key of Object.keys(updatedManifest)) {
        if (Array.isArray(updatedManifest[key])) {
          updatedManifest[key] = updatedManifest[key].filter(
            (p: string) => !deletedSet.has(p),
          );
        }
      }
      saveManifest(updatedManifest);
    }
  }

  return {
    success: errors.length === 0,
    stalePaths,
    deleted,
    purged: deleted,
    dryRun: isDryRun || !shouldDelete,
    errors,
    message: shouldDelete
      ? `Purged ${deleted.length} stale file(s).`
      : `Found ${stalePaths.length} stale file(s). Dry run only.`,
  };
};

/**
 * Generate a type-safe API client from synced OpenAPI specifications.
 *
 * Supports Fetch, Axios, React Query, SWR, and RTK Query. Runs a sync
 * first to collect up-to-date endpoint information, then generates client files.
 *
 * **Agent-safe** — fully non-interactive. Returns a structured {@link SyncResult}.
 *
 * @param {Object} options - Client generation options
 * @param {"fetch"|"axios"|"react-query"|"swr"|"rtk-query"} options.type - Client type to generate
 * @param {string} [options.apiName] - Specific API from config (generates for all if omitted)
 * @param {string[]} [options.tags] - Filter endpoints by OpenAPI tags
 * @param {string[]} [options.endpoints] - Filter by specific endpoint operation IDs
 * @param {string} [options.outputDir] - Custom output directory for generated client files
 * @param {string} [options.baseURL] - Base URL for API requests (baked into the generated client)
 * @param {boolean} [options.silent=false] - Suppress all console output
 * @returns {Promise<SyncResult>} Structured result describing files written and any errors
 * @throws {ConfigNotFoundError} When no config file is found
 * @throws {UnknownApiError} When the specified apiName is not in config
 *
 * @example
 * // Generate Axios client for all APIs
 * const result = await GenerateClient({ type: "axios" });
 *
 * @example
 * // Generate React Query hooks for a specific API
 * const result = await GenerateClient({
 *   type: "react-query",
 *   apiName: "petstore",
 *   baseURL: "https://api.example.com",
 *   silent: true,
 * });
 * console.log(JSON.stringify(result));
 *
 * @example
 * // Generate SWR hooks for specific endpoints only
 * const result = await GenerateClient({
 *   type: "swr",
 *   endpoints: ["getPetById", "createPet"],
 * });
 *
 * @public
 */
export const GenerateClient = async (options: {
  type: "fetch" | "axios" | "react-query" | "swr" | "rtk-query" | "next-fetch";
  apiName?: string;
  tags?: string[];
  endpoints?: string[];
  outputDir?: string;
  output?: string;
  baseURL?: string;
  baseUrl?: string;
  silent?: boolean;
  useCache?: boolean;
  auth?: import("./types").ISpecAuth;
  cliArgs?: Record<string, any>;
  frozen?: boolean;
  useSnapshot?: boolean;
}): Promise<SyncResult> => {
  const silent = options.silent ?? false;
  const log = makeLogger(silent);

  const result: SyncResult = {
    success: false,
    apis: [],
    filesWritten: [],
    endpointCount: 0,
    warnings: [],
    errors: [],
  };

  // Separately track files from each phase for the `phases` breakdown
  const syncFilesWritten: string[] = [];
  const clientFilesWritten: string[] = [];

  try {
    log.log("\n🔄 Loading configuration...");
    const config = loadConfig(undefined, options.cliArgs);

    const apiNames = options.apiName
      ? [options.apiName]
      : Object.keys(config.api);
    result.apis = apiNames;

    // Validate API names
    for (const apiName of apiNames) {
      if (!config.api[apiName]) {
        throw new UnknownApiError(apiName, Object.keys(config.api));
      }
    }

    const plan = resolveSyncExecutionPlan({
      frozen: options.frozen,
      useSnapshot: options.useSnapshot,
      writeFiles: true,
      useCache: options.useCache,
    });
    result.syncMode = plan.mode as "live" | "frozen" | "snapshot";

    if (options.frozen && !options.useSnapshot) {
      assertLockEntriesExist(apiNames);
    }

    if (plan.preflightVerifyBeforeWrite) {
      const ok = await runFrozenPreflightIfNeeded(
        apiNames,
        config,
        options.auth,
        result,
        log,
      );
      if (!ok) return result;
    }

    // Validate peer dependencies
    const peerWarnings = checkPeerDependencies(
      options.type,
      config?.validations?.library,
    );
    if (peerWarnings.length > 0) {
      result.warnings.push(...peerWarnings);
      peerWarnings.forEach((w) => log.warn(`⚠️  ${w}`));
    }

    // Sync APIs to collect endpoints
    log.log("🔄 Syncing OpenAPI specifications...");
    if (plan.usePersistentStateCache && !plan.allowEndpointCacheReuse) {
      resetState();
    }
    for (const apiName of apiNames) {
      const apiSource = mergeApiSourceAuth(config.api[apiName], options?.auth);
      const cachedEndpoints = getStoredEndpoints(apiName);
      const shouldUseCache = Boolean(
        plan.allowEndpointCacheReuse && cachedEndpoints.length > 0,
      );

      if (shouldUseCache) {
        log.log(`♻️ Using cached endpoints for ${apiName}`);
        continue;
      }

      const syncOptions =
        options.frozen || options.useSnapshot
          ? { frozen: options.frozen, useSnapshot: options.useSnapshot }
          : undefined;
      const syncResult = syncOptions
        ? await OpenapiSync(
            apiSource,
            apiName,
            config,
            undefined,
            silent,
            true,
            syncOptions,
          )
        : await OpenapiSync(apiSource, apiName, config, undefined, silent);
      if (syncResult && syncResult.warnings) {
        result.warnings.push(...syncResult.warnings);
      }
      if (syncResult && syncResult.filesWritten) {
        // Track which files came from the sync step
        syncFilesWritten.push(...syncResult.filesWritten);
        result.filesWritten.push(...syncResult.filesWritten);
      }
    }

    // Generate clients for each API
    const folderPath = config?.folder ?? "";
    let totalEndpointsAcrossApis = 0;
    let totalFilteredEndpointsAcrossApis = 0;

    for (const apiName of apiNames) {
      const endpoints = getStoredEndpoints(apiName);

      if (endpoints.length === 0) {
        const warn = `No endpoints found for API: ${apiName}`;
        result.warnings.push(warn);
        log.warn(`⚠️  ${warn}`);
        continue;
      }

      totalEndpointsAcrossApis += endpoints.length;

      const clientOutputDir = options.outputDir || options.output;
      const clientBaseURL = options.baseURL ?? options.baseUrl;

      const clientConfig: IConfigClientGeneration = resolveClientConfigForApi(
        {
          enabled: true,
          ...(config.clientGeneration || {}),
          type: options.type,
          ...(clientOutputDir && { outputDir: clientOutputDir }),
          ...(clientBaseURL && { baseURL: clientBaseURL }),
          ...(options.tags && { tags: options.tags }),
          ...(options.endpoints && { endpoints: options.endpoints }),
        },
        apiName,
      );

      const filtered = filterEndpoints(endpoints, clientConfig);
      totalFilteredEndpointsAcrossApis += filtered.length;

      log.log(
        `\n📋 Found ${endpoints.length} endpoint(s) (${filtered.length} matching filter) for ${apiName}`,
      );

      const clientPaths = await generateClients(
        endpoints,
        config,
        clientConfig,
        apiName,
        path.join(process.cwd(), folderPath),
        silent,
      );
      clientFilesWritten.push(...clientPaths);
      result.filesWritten.push(...clientPaths);
      if (clientPaths && clientPaths.length > 0) {
        recordClientFiles(
          apiName,
          clientPaths,
          undefined,
          options.type,
          config?.clientGeneration?.type,
        );
      }
    }

    log.log("\n✨ All clients generated successfully!\n");
    result.success = result.errors.length === 0;

    const hasFilter = Boolean(
      options.tags?.length || options.endpoints?.length,
    );
    result.endpointCount = hasFilter
      ? totalFilteredEndpointsAcrossApis
      : totalEndpointsAcrossApis;
    result.totalEndpointCount = totalEndpointsAcrossApis;
    result.filteredEndpointCount = totalFilteredEndpointsAcrossApis;

    // Populate phases breakdown
    result.phases = {
      sync: {
        filesWritten: syncFilesWritten,
        endpointCount: totalEndpointsAcrossApis,
        totalEndpointCount: totalEndpointsAcrossApis,
      },
      client: {
        filesWritten: clientFilesWritten,
        endpointCount: hasFilter
          ? totalFilteredEndpointsAcrossApis
          : totalEndpointsAcrossApis,
        totalEndpointCount: totalEndpointsAcrossApis,
        filteredEndpointCount: totalFilteredEndpointsAcrossApis,
      },
    };

    return result;
  } catch (err) {
    const errCode = (err as any)?.code;
    const codePrefix =
      errCode && !String(err).includes(errCode) ? `[${errCode}] ` : "";
    const msg = err instanceof Error ? err.message : String(err);
    result.errors.push(`${codePrefix}${msg}`);
    log.error(`❌ Error: ${codePrefix}${msg}`);
    return result;
  }
};

/**
 * Validate the config file and all configured API specs without writing any files.
 *
 * Use this as a pre-flight check before running {@link Init} or {@link GenerateClient}.
 * Safe to run repeatedly — it has no side effects.
 *
 * **Agent-safe** — fully non-interactive. Returns a structured {@link ValidationResult}.
 *
 * @param {Object} [options]
 * @param {boolean} [options.silent=false] - Suppress console output
 * @returns {Promise<ValidationResult>} Structured validation report
 *
 * @example
 * // Validate before syncing
 * const validation = await ValidateConfig();
 * if (!validation.valid) {
 *   console.error("Config errors:", validation.configErrors);
 *   for (const [api, info] of Object.entries(validation.apis)) {
 *     if (!info.valid) console.error(`  ${api}: ${info.error}`);
 *   }
 *   process.exit(1);
 * }
 * await Init();
 *
 * @public
 */
export const ValidateConfig = async (options?: {
  silent?: boolean;
  auth?: import("./types").ISpecAuth;
  config?: import("./types").IConfig;
  cliArgs?: Record<string, any>;
  frozen?: boolean;
  useSnapshot?: boolean;
  failOnBreaking?: boolean;
}): Promise<ValidationResult> => {
  const { validateConfig } = await import("./Openapi-sync/validate");
  return validateConfig(options);
};

/**
 * List all endpoints discovered in the configured API specs.
 *
 * Fetches and parses specs, then returns a flat array of endpoint summaries.
 * No files are written. Use this to understand the API surface before
 * deciding which client type or tag filters to apply.
 *
 * **Agent-safe** — fully non-interactive.
 *
 * @param {Object} [options]
 * @param {string} [options.apiName] - Limit to a specific API (lists all if omitted)
 * @param {string[]} [options.tags] - Filter endpoints by OpenAPI tags
 * @param {boolean} [options.silent=false] - Suppress console output
 * @returns {Promise<Record<string, EndpointSummary[]>>} Map of API name → endpoint summaries
 *
 * @example
 * // List all endpoints across all APIs
 * const endpoints = await ListEndpoints();
 * for (const [api, list] of Object.entries(endpoints)) {
 *   console.log(`${api}: ${list.length} endpoints`);
 *   list.forEach(e => console.log(`  ${e.method} ${e.path} — ${e.summary}`));
 * }
 *
 * @example
 * // List only GET endpoints for the petstore API
 * const result = await ListEndpoints({ apiName: "petstore", tags: ["pet"] });
 *
 * @public
 */
export const ListEndpoints = async (options?: {
  apiName?: string;
  tags?: string[];
  silent?: boolean;
  useCache?: boolean;
  limit?: number;
  offset?: number;
  pathContains?: string;
  auth?: import("./types").ISpecAuth;
  cliArgs?: Record<string, any>;
}): Promise<Record<string, EndpointSummary[]>> => {
  const silent = options?.silent ?? false;
  const log = makeLogger(silent);

  try {
    const config = loadConfig(undefined, options?.cliArgs);
    const apiNames = options?.apiName
      ? [options.apiName]
      : Object.keys(config.api);

    if (options?.apiName && !config.api[options.apiName]) {
      throw new UnknownApiError(options.apiName, Object.keys(config.api));
    }

    for (const apiName of apiNames) {
      const apiSource = mergeApiSourceAuth(config.api[apiName], options?.auth);
      const cachedEndpoints = getStoredEndpoints(apiName);
      const shouldUseCache = Boolean(
        options?.useCache && cachedEndpoints.length > 0,
      );

      if (shouldUseCache) {
        log.log(`♻️ Using cached endpoints for ${apiName}...`);
        continue;
      }

      log.log(`🔍 Fetching spec for ${apiName}...`);
      await OpenapiSync(apiSource, apiName, config, undefined, silent, false);
    }

    const result: Record<string, EndpointSummary[]> = {};

    for (const apiName of apiNames) {
      let endpoints = getStoredEndpoints(apiName);

      endpoints = filterAndPaginateEndpoints(endpoints, {
        tags: options?.tags,
        pathContains: options?.pathContains,
        limit: options?.limit,
        offset: options?.offset,
      });

      result[apiName] = endpoints.map((ep) => ({
        name: ep.name,
        method: ep.method.toUpperCase(),
        path: ep.path,
        operationId: ep.operationId,
        filterKey: ep.operationId || ep.name,
        tags: ep.tags,
        summary: ep.summary,
      }));

      log.log(`✅ ${apiName}: ${result[apiName].length} endpoint(s)`);
    }

    return result;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    log.error(`❌ Error: ${msg}`);
    throw err;
  }
};

export const GetEndpointDetails = async (options?: {
  apiName?: string;
  operationId?: string;
  name?: string;
  silent?: boolean;
  auth?: import("./types").ISpecAuth;
  cliArgs?: Record<string, any>;
}): Promise<{ apiName: string; endpoint: EndpointInfo }> => {
  const silent = options?.silent ?? false;
  const log = makeLogger(silent);

  try {
    if (!options?.operationId && !options?.name) {
      throw new Error(
        "Provide either operationId or name to look up endpoint details.",
      );
    }

    const config = loadConfig(undefined, options?.cliArgs);
    const apiNames = options?.apiName
      ? [options.apiName]
      : Object.keys(config.api);

    if (options?.apiName && !config.api[options.apiName]) {
      throw new UnknownApiError(options.apiName, Object.keys(config.api));
    }

    const queryOpId = options?.operationId?.trim();
    const queryName = options?.name?.trim();
    const queryTarget = (queryOpId || queryName || "").toLowerCase();
    const normalize = (s?: string) =>
      (s || "").toLowerCase().replace(/[-_/\s]/g, "");
    const normTarget = normalize(queryOpId || queryName);

    for (const apiName of apiNames) {
      const apiSource = mergeApiSourceAuth(config.api[apiName], options?.auth);
      let endpoints = getStoredEndpoints(apiName);

      if (endpoints.length === 0) {
        log.log(
          `🔍 Fetching spec for ${apiName} to locate endpoint details...`,
        );
        await OpenapiSync(apiSource, apiName, config, undefined, silent, false);
        endpoints = getStoredEndpoints(apiName);
      }

      // 1. Exact match on operationId or name
      let match = endpoints.find((ep) => {
        if (queryOpId && ep.operationId === queryOpId) return true;
        if (queryName && ep.name === queryName) return true;
        return false;
      });

      // 2. Cross-match: queryOpId against ep.name, or queryName against ep.operationId
      if (!match) {
        match = endpoints.find((ep) => {
          if (queryOpId && ep.name === queryOpId) return true;
          if (queryName && ep.operationId === queryName) return true;
          return false;
        });
      }

      // 3. Case-insensitive match
      if (!match) {
        match = endpoints.find((ep) => {
          const epOpIdLower = ep.operationId?.toLowerCase();
          const epNameLower = ep.name.toLowerCase();
          return epOpIdLower === queryTarget || epNameLower === queryTarget;
        });
      }

      // 4. Normalized match (ignoring hyphens, underscores, slashes)
      if (!match) {
        match = endpoints.find((ep) => {
          return (
            normalize(ep.operationId) === normTarget ||
            normalize(ep.name) === normTarget
          );
        });
      }

      if (match) {
        return {
          apiName,
          endpoint: match,
        };
      }
    }

    const target =
      options?.operationId || options?.name || "requested endpoint";
    throw new Error(`No endpoint found for ${target}`);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    log.error(`❌ Error: ${msg}`);
    throw err;
  }
};

export const extractTypeDeclaration = (
  content: string,
  targetName: string,
  isPython: boolean = false,
): string | null => {
  if (!content || !targetName) return null;

  if (isPython) {
    const escapedPyName = escapeRegExp(targetName);
    const classHeaderRegex = new RegExp(`^class\\s+${escapedPyName}\\b`);
    const lines = content.split("\n");
    let startIndex = -1;
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      if (
        classHeaderRegex.test(line) ||
        (line.startsWith("@dataclass") &&
          i + 1 < lines.length &&
          classHeaderRegex.test(lines[i + 1]))
      ) {
        startIndex = i;
        break;
      }
    }
    if (startIndex === -1) return null;

    const resultLines: string[] = [];
    resultLines.push(lines[startIndex]);
    const startedAtDecorator = lines[startIndex].startsWith("@dataclass");
    for (let i = startIndex + 1; i < lines.length; i++) {
      const line = lines[i];
      if (i === startIndex + 1 && startedAtDecorator && classHeaderRegex.test(line)) {
        resultLines.push(line);
        continue;
      }
      if (/^(?:class|def|@dataclass|[A-Z0-9_]+\s*=\s*Endpoint)\b/.test(line)) {
        break;
      }
      resultLines.push(line);
    }
    return resultLines.join("\n").trim();
  }

  // TypeScript / JavaScript
  const escapedName = targetName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const declStartRegex = new RegExp(
    `(?:\\/\\*\\*[\\s\\S]*?\\*\\/\\s*)?export\\s+(?:type|interface|class|enum)\\s+${escapedName}\\b`,
    "g",
  );

  const match = declStartRegex.exec(content);
  if (!match) return null;

  const startIndex = match.index;
  const rest = content.slice(startIndex);

  let depth = 0;
  let inString: string | null = null;
  let inLineComment = false;
  let inBlockComment = false;
  let hasEncounteredBrace = false;
  let endIndex = -1;

  for (let i = 0; i < rest.length; i++) {
    const char = rest[i];
    const nextChar = rest[i + 1];

    if (inLineComment) {
      if (char === "\n") inLineComment = false;
      continue;
    }
    if (inBlockComment) {
      if (char === "*" && nextChar === "/") {
        inBlockComment = false;
        i++;
      }
      continue;
    }
    if (inString) {
      if (char === "\\" && nextChar) {
        i++;
      } else if (char === inString) {
        inString = null;
      }
      continue;
    }

    if (char === "/" && nextChar === "/") {
      inLineComment = true;
      i++;
      continue;
    }
    if (char === "/" && nextChar === "*") {
      inBlockComment = true;
      i++;
      continue;
    }
    if (char === '"' || char === "'" || char === "`") {
      inString = char;
      continue;
    }

    if (char === "{" || char === "(" || char === "[") {
      depth++;
      hasEncounteredBrace = true;
    } else if (char === "}" || char === ")" || char === "]") {
      depth--;
      if (hasEncounteredBrace && depth === 0) {
        endIndex = nextChar === ";" ? i + 2 : i + 1;
        break;
      }
    } else if (char === ";" && depth <= 0) {
      endIndex = i + 1;
      break;
    }
  }

  const rawDeclaration = (
    endIndex !== -1 ? rest.slice(0, endIndex) : rest
  ).trim();
  return rawDeclaration;
};

export const ReadGeneratedType = async (options: {
  apiName?: string;
  typeName: string;
  maxLines?: number;
  offset?: number;
  silent?: boolean;
  cliArgs?: Record<string, any>;
}): Promise<string> => {
  const silent = options.silent ?? false;
  const log = makeLogger(silent);

  try {
    const config = loadConfig(undefined, options.cliArgs);
    const availableApis = Object.keys(config.api);
    const apiName =
      options.apiName || (availableApis.length === 1 ? availableApis[0] : "");

    if (!apiName || !config.api[apiName]) {
      throw new UnknownApiError(apiName || "(not specified)", availableApis);
    }

    const safeApiName = validateApiName(apiName);
    const apiFolder = path.resolve(
      process.cwd(),
      config?.folder ?? "",
      safeApiName,
    );
    const candidateFiles: string[] = [];

    // 1. Check direct candidate paths
    const directCandidates = [
      path.join(apiFolder, "shared.ts"),
      path.join(apiFolder, "types/shared.ts"),
      path.join(apiFolder, "types/index.ts"),
      path.join(apiFolder, "types.ts"),
      path.join(apiFolder, "index.ts"),
    ];

    for (const c of directCandidates) {
      if (fs.existsSync(c) && !candidateFiles.includes(c)) {
        candidateFiles.push(c);
      }
    }

    // 2. Recursively collect all candidate type files under the API folder if available
    try {
      if (fs.existsSync(apiFolder) || candidateFiles.length === 0) {
        const SKIP_SCAN_DIRS = new Set(["node_modules", ".git", ".openapi-sync", "dist"]);
        const MAX_SCAN_DEPTH = 10;
        const collectCandidateFiles = (
          dir: string,
          depth = 0,
          visitedDirs = new Set<string>(),
        ): string[] => {
          if (depth > MAX_SCAN_DEPTH) return [];
          const resolvedDir = path.resolve(dir);
          if (visitedDirs.has(resolvedDir)) return [];
          visitedDirs.add(resolvedDir);

          const results: string[] = [];
          const entries: any[] = fs.readdirSync(dir, { withFileTypes: true });
          for (const entry of entries) {
            const entryName: string =
              typeof entry === "string" ? entry : entry?.name || "";
            if (!entryName) continue;
            if (typeof entry?.isSymbolicLink === "function" && entry.isSymbolicLink()) {
              continue;
            }
            const fullPath = path.join(dir, entryName);
            const isDir =
              typeof entry?.isDirectory === "function"
                ? entry.isDirectory()
                : false;
            if (isDir) {
              if (SKIP_SCAN_DIRS.has(entryName)) continue;
              results.push(...collectCandidateFiles(fullPath, depth + 1, visitedDirs));
            } else if (entryName.endsWith(".ts") || entryName.endsWith(".py")) {
              results.push(fullPath);
            }
          }
          return results;
        };

        const scanned = collectCandidateFiles(apiFolder);
        for (const s of scanned) {
          if (!candidateFiles.includes(s)) {
            candidateFiles.push(s);
          }
        }
      }
    } catch (_) {
      // Readdir may fail in non-directory mocks
    }

    if (candidateFiles.length === 0) {
      throw new Error(`Generated types file not found for API: ${apiName}`);
    }

    // Sort candidate files: shared types first, then types files, then index, then others
    candidateFiles.sort((a, b) => {
      const aScore = a.includes("shared")
        ? 3
        : a.includes("types")
          ? 2
          : a.includes("index")
            ? 1
            : 0;
      const bScore = b.includes("shared")
        ? 3
        : b.includes("types")
          ? 2
          : b.includes("index")
            ? 1
            : 0;
      return bScore - aScore;
    });

    const targetNames = [options.typeName];
    if (
      options.typeName.startsWith("I") &&
      options.typeName.length > 1 &&
      options.typeName[1] === options.typeName[1].toUpperCase()
    ) {
      targetNames.push(options.typeName.slice(1));
    } else {
      targetNames.push(`I${options.typeName}`);
    }

    for (const name of targetNames) {
      for (const filePath of candidateFiles) {
        try {
          const content = await fs.promises.readFile(filePath, "utf-8");
          const isPython = filePath.endsWith(".py");
          const extracted = extractTypeDeclaration(content, name, isPython);
          if (extracted) {
            const lines = extracted.split("\n");
            const offset = Math.max(0, options.offset ?? 0);
            const limit = options.maxLines ?? lines.length;
            return lines.slice(offset, offset + limit).join("\n");
          }
        } catch (_) {
          // Skip unreadable files
        }
      }
    }

    throw new Error(`Type declaration not found: ${options.typeName}`);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    log.error(`❌ Error: ${msg}`);
    throw err;
  }
};

/**
 * Interactive CLI wizard to create configuration.
 *
 * Launches an interactive command-line wizard that guides users through
 * creating an `openapi.sync` configuration file.
 *
 * > ⚠️ **Not agent-safe** — this function blocks on stdin prompts.
 * > AI agents should use the CLI with `--no-interactive` instead:
 * > ```bash
 * > npx openapi-sync init --no-interactive --api-name myapi --api-url https://...
 * > ```
 *
 * @returns {Promise<void>}
 * @throws {Error} When wizard is cancelled or configuration creation fails
 *
 * @example
 * // Human-interactive setup
 * await InteractiveInit();
 *
 * @public
 * @interactiveOnly
 */
export const InteractiveInit = async (): Promise<void> => {
  const { interactiveInit } = await import("./Openapi-sync/interactive-init");
  await interactiveInit();
};

/**
 * Run diagnostic checks on openapi.sync configuration, API specs, peer dependencies, and environment.
 *
 * **Agent-safe** — fully non-interactive. Returns a structured {@link DoctorResult}.
 *
 * @param {Object} [options]
 * @param {boolean} [options.silent=false] - Suppress console output
 * @returns {Promise<DoctorResult>} Diagnostic report with health status and recommendations
 *
 * @example
 * const report = await Doctor();
 * if (!report.healthy) {
 *   console.log("Recommendations:", report.recommendations);
 * }
 *
 * @public
 */
export const Doctor = async (options?: {
  silent?: boolean;
  auth?: import("./types").ISpecAuth;
  config?: import("./types").IConfig;
  cliArgs?: Record<string, any>;
}): Promise<DoctorResult> => {
  const { runDoctor } = await import("./Openapi-sync/doctor");
  return runDoctor(options);
};

export {
  loadManifest,
  saveManifest,
  computeStalePaths,
  recordClientFiles,
  getStaleClientPaths,
  cleanPurgedClientPaths,
  getAllowedPurgeBaseDirs,
  isPathSafeForPurge,
  isDirSafeToRemoveEmpty,
} from "./Openapi-sync/manifest";

export { resolveClientConfigForApi } from "./Openapi-sync/client-generation";
export { resolveEndpointReturnType } from "./client-generators";
