/**
 * @fileoverview Typed error classes for openapi-sync.
 *
 * Each error class exposes a stable `code` string so that AI agents and
 * programmatic consumers can reliably branch on error type without parsing
 * human-readable messages.
 *
 * When the CLI is invoked with `--json`, errors are serialized to:
 * ```json
 * { "success": false, "error": { "code": "SPEC_FETCH_FAILED", "message": "...", "url": "..." } }
 * ```
 *
 * @public
 */

import { redactUrl } from "./helpers";

/**
 * Base class for all openapi-sync errors.
 *
 * @public
 */
export abstract class OpenApiSyncError extends Error {
  abstract readonly code: string;

  /**
   * Serialize this error to a plain object suitable for JSON output.
   * @returns Plain object with `code`, `message`, and any extra fields.
   */
  toJSON(): Record<string, unknown> {
    return {
      code: this.code,
      message: this.message,
    };
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Configuration errors
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Thrown when no configuration file (`openapi.sync.ts/js/json`) is found
 * in the current working directory.
 *
 * @example
 * // Agent can catch and suggest a fix:
 * catch (e) {
 *   if (e instanceof ConfigNotFoundError) {
 *     // run: npx openapi-sync init --no-interactive --api-name X --api-url Y
 *   }
 * }
 *
 * @public
 */
export class ConfigNotFoundError extends OpenApiSyncError {
  readonly code = "CONFIG_NOT_FOUND" as const;

  constructor(searchedPaths: string[]) {
    super(
      `No openapi-sync config file found. Searched: ${searchedPaths.join(", ")}. ` +
        `Run \`npx openapi-sync init --no-interactive\` to create one.`
    );
    this.name = "ConfigNotFoundError";
  }

  override toJSON() {
    return { ...super.toJSON(), searchedPaths: this.message };
  }
}

/**
 * Thrown when the configuration file exists but fails to parse or export a
 * valid config object.
 *
 * @public
 */
export class ConfigParseError extends OpenApiSyncError {
  readonly code = "CONFIG_PARSE_FAILED" as const;
  readonly configPath: string;

  constructor(configPath: string, cause: unknown) {
    const causeMsg = cause instanceof Error ? cause.message : String(cause);
    super(`Failed to parse config file "${configPath}": ${causeMsg}`);
    this.name = "ConfigParseError";
    this.configPath = configPath;
  }

  override toJSON() {
    return { ...super.toJSON(), configPath: this.configPath };
  }
}

/**
 * Thrown when the config object is missing required fields or contains
 * invalid values (e.g., empty `api` map, unsupported client type).
 *
 * @public
 */
export class ConfigValidationError extends OpenApiSyncError {
  readonly code = "CONFIG_INVALID" as const;
  readonly field: string;

  constructor(field: string, reason: string) {
    super(`Invalid configuration at "${field}": ${reason}`);
    this.name = "ConfigValidationError";
    this.field = field;
  }

  override toJSON() {
    return { ...super.toJSON(), field: this.field };
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Network / spec errors
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Thrown when fetching an OpenAPI spec from a URL fails (network error,
 * timeout, non-2xx response, etc.).
 *
 * @public
 */
export class SpecFetchError extends OpenApiSyncError {
  readonly code = "SPEC_FETCH_FAILED" as const;
  readonly url: string;
  readonly statusCode?: number;
  readonly status?: number;
  readonly recovery?: string;

  constructor(url: string, cause: unknown, statusCode?: number, recovery?: string) {
    const safeUrl = redactUrl(url);
    const causeMsg = cause instanceof Error ? cause.message : String(cause);
    const resolvedStatus =
      statusCode ??
      (cause && typeof cause === "object" && "response" in cause && (cause as any).response?.status
        ? (cause as any).response.status
        : (causeMsg.includes("401") ? 401 : (causeMsg.includes("403") ? 403 : undefined)));

    let defaultRecovery = recovery;
    if (!defaultRecovery && (resolvedStatus === 401 || resolvedStatus === 403)) {
      defaultRecovery =
        "Spec requires authentication. Provide credentials via 'auth' in openapi.sync config (e.g. auth: { type: 'bearer', token: '...' }), CLI flags (--auth-type bearer --auth-token <token> | --auth-type basic | --auth-type apiKey | --auth-type custom), or use --prompt-auth.";
    }

    super(
      `Failed to fetch OpenAPI spec from "${safeUrl}": ${causeMsg}` +
        (resolvedStatus ? ` (HTTP ${resolvedStatus})` : "") +
        (defaultRecovery ? `\nRecovery: ${defaultRecovery}` : "")
    );
    this.name = "SpecFetchError";
    this.url = safeUrl;
    this.statusCode = resolvedStatus;
    this.status = resolvedStatus;
    this.recovery = defaultRecovery;
  }

  override toJSON() {
    return {
      ...super.toJSON(),
      url: this.url,
      ...(this.statusCode !== undefined && { statusCode: this.statusCode }),
      ...(this.status !== undefined && { status: this.status }),
      ...(this.recovery !== undefined && { recovery: this.recovery }),
    };
  }
}

/**
 * Thrown when reading a local OpenAPI spec file fails (file not found,
 * permission denied, etc.).
 *
 * @public
 */
export class SpecReadError extends OpenApiSyncError {
  readonly code = "SPEC_READ_FAILED" as const;
  readonly filePath: string;

  constructor(filePath: string, cause: unknown) {
    const causeMsg = cause instanceof Error ? cause.message : String(cause);
    super(`Failed to read local OpenAPI spec from "${filePath}": ${causeMsg}`);
    this.name = "SpecReadError";
    this.filePath = filePath;
  }

  override toJSON() {
    return { ...super.toJSON(), filePath: this.filePath };
  }
}

/**
 * Thrown when the OpenAPI spec is fetched/read successfully but fails to
 * parse or validate as a valid OpenAPI document.
 *
 * @public
 */
export class SpecParseError extends OpenApiSyncError {
  readonly code = "SPEC_PARSE_FAILED" as const;
  readonly api: string;

  constructor(api: string, cause: unknown) {
    const causeMsg = cause instanceof Error ? cause.message : String(cause);
    super(`Failed to parse OpenAPI spec for API "${api}": ${causeMsg}`);
    this.name = "SpecParseError";
    this.api = api;
  }

  override toJSON() {
    return { ...super.toJSON(), api: this.api };
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Generation errors
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Thrown when writing a generated file to disk fails.
 *
 * @public
 */
export class GenerationError extends OpenApiSyncError {
  readonly code = "GENERATION_FAILED" as const;
  readonly file: string;
  readonly api: string;

  constructor(file: string, api: string, cause: unknown) {
    const causeMsg = cause instanceof Error ? cause.message : String(cause);
    super(`Failed to write generated file "${file}" for API "${api}": ${causeMsg}`);
    this.name = "GenerationError";
    this.file = file;
    this.api = api;
  }

  override toJSON() {
    return { ...super.toJSON(), file: this.file, api: this.api };
  }
}

/**
 * Thrown when an API name specified by the user (e.g. via `--api`) does not
 * exist in the config file.
 *
 * @public
 */
export class UnknownApiError extends OpenApiSyncError {
  readonly code = "UNKNOWN_API" as const;
  readonly requestedApi: string;
  readonly availableApis: string[];

  constructor(requestedApi: string, availableApis: string[]) {
    super(
      `API "${requestedApi}" not found in config. Available APIs: ${availableApis.join(", ")}`
    );
    this.name = "UnknownApiError";
    this.requestedApi = requestedApi;
    this.availableApis = availableApis;
  }

  override toJSON() {
    return {
      ...super.toJSON(),
      requestedApi: this.requestedApi,
      availableApis: this.availableApis,
    };
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Contract pinning & diff errors
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Thrown when a fetched or local OpenAPI spec does not match its pinned
 * version or SHA-256 hash in `.openapi-sync/lock.json` or config.
 *
 * @public
 */
export class SpecPinMismatchError extends OpenApiSyncError {
  readonly code = "SPEC_PIN_MISMATCH" as const;
  readonly api: string;
  readonly expectedSha256?: string;
  readonly actualSha256?: string;
  readonly expectedVersion?: string;
  readonly actualVersion?: string;
  readonly recovery: string;

  constructor(options: {
    api: string;
    message: string;
    expectedSha256?: string;
    actualSha256?: string;
    expectedVersion?: string;
    actualVersion?: string;
    recovery?: string;
  }) {
    const recovery =
      options.recovery ||
      "Run `npx openapi-sync diff` to inspect contract changes, or run `npx openapi-sync` locally to intentionally update .openapi-sync/lock.json.";
    super(`${options.message}\nRecovery: ${recovery}`);
    this.name = "SpecPinMismatchError";
    this.api = options.api;
    this.expectedSha256 = options.expectedSha256;
    this.actualSha256 = options.actualSha256;
    this.expectedVersion = options.expectedVersion;
    this.actualVersion = options.actualVersion;
    this.recovery = recovery;
  }

  override toJSON() {
    return {
      ...super.toJSON(),
      api: this.api,
      ...(this.expectedSha256 !== undefined && { expectedSha256: this.expectedSha256 }),
      ...(this.actualSha256 !== undefined && { actualSha256: this.actualSha256 }),
      ...(this.expectedVersion !== undefined && { expectedVersion: this.expectedVersion }),
      ...(this.actualVersion !== undefined && { actualVersion: this.actualVersion }),
      recovery: this.recovery,
    };
  }
}

/**
 * Thrown in `--frozen` or `--use-snapshot` mode when no lock entry or
 * baseline snapshot exists for an API.
 *
 * @public
 */
export class SpecLockNotFoundError extends OpenApiSyncError {
  readonly code = "SPEC_LOCK_MISSING" as const;
  readonly api: string;
  readonly recovery: string;

  constructor(api: string, message?: string, recovery?: string) {
    const rec =
      recovery ||
      `Run \`npx openapi-sync\` locally to generate .openapi-sync/lock.json and .openapi-sync/snapshots/, then commit them before using --frozen or --use-snapshot.`;
    super(
      `${message || `No lock entry found for API "${api}" in .openapi-sync/lock.json.`}\nRecovery: ${rec}`
    );
    this.name = "SpecLockNotFoundError";
    this.api = api;
    this.recovery = rec;
  }

  override toJSON() {
    return {
      ...super.toJSON(),
      api: this.api,
      recovery: this.recovery,
    };
  }
}

/**
 * Thrown when breaking OpenAPI contract changes are detected in CI check mode.
 *
 * @public
 */
export class BreakingSpecChangeError extends OpenApiSyncError {
  readonly code = "BREAKING_SPEC_CHANGE" as const;
  readonly api: string;
  readonly breakingCount: number;

  constructor(api: string, breakingCount: number, summary?: string) {
    super(
      summary ||
        `Detected ${breakingCount} breaking OpenAPI contract change(s) for API "${api}".`
    );
    this.name = "BreakingSpecChangeError";
    this.api = api;
    this.breakingCount = breakingCount;
  }

  override toJSON() {
    return {
      ...super.toJSON(),
      api: this.api,
      breakingCount: this.breakingCount,
    };
  }
}

/**
 * Remove trailing `\nRecovery: ...` embedded inside error messages when callers
 * surface structured `recovery` / `recommendations` fields separately.
 */
export function stripErrorRecovery(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err);
  const recovery =
    err &&
    typeof err === "object" &&
    "recovery" in err &&
    typeof (err as any).recovery === "string"
      ? (err as any).recovery
      : undefined;
  if (recovery) {
    const suffix = `\nRecovery: ${recovery}`;
    if (raw.endsWith(suffix)) {
      return raw.slice(0, -suffix.length);
    }
  }
  return raw.replace(/\nRecovery:[\s\S]*$/, "");
}
