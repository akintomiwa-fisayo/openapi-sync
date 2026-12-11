import path from "path";
import fs from "fs";
import axios from "axios";
import SwaggerParser from "@apidevtools/swagger-parser";
import { IApiSource, IConfig, ISpecAuth, ValidationResult } from "../types";
import { isJson, isPlainObject, redactUrl, yamlStringToJson } from "../helpers";
import { buildAuthConfig, extractApiUrl, extractApiAuth } from "./spec-auth";
import { SpecFetchError, stripErrorRecovery } from "../errors";
import {
  countSpecOperations,
  loadSpecSnapshot,
  loadVerifiedSnapshotSpec,
  verifySpecPinAndLock,
} from "./lock";
import { diffOpenApiSpecs } from "./diff";
import { mergeApiSourceAuth } from "./state-machine";

import { tryLoadConfig } from "./config-loader";
import { makeLogger } from "../logger";

/**
 * Load and return the raw config object from disk.
 * Shared with index.ts's loadConfig but kept internal here to avoid circular deps.
 * @internal
 */
const loadConfigForValidation = (cliArgs?: Record<string, any>): {
  config: IConfig | null;
  errors: string[];
} => {
  const result = tryLoadConfig(undefined, cliArgs);
  if (!result.config) {
    return {
      config: null,
      errors: [result.error || "No openapi.sync configuration file found."],
    };
  }
  return { config: result.config, errors: [] };
};

/**
 * Validate an individual API spec (URL or local file) without writing any files.
 * Returns the number of endpoints found, or an error string.
 * @internal
 */
const validateSpec = async (
  apiSource: IApiSource,
  apiName: string,
  options?: {
    frozen?: boolean;
    useSnapshot?: boolean;
    failOnBreaking?: boolean;
    config?: IConfig;
  }
): Promise<{
  endpointCount: number;
  error?: string;
  code?: string;
  status?: number;
  url?: string;
  recovery?: string;
  specVersion?: string;
  sha256?: string;
  lockStatus?: "matched" | "drifted" | "unlocked";
  breakingChanges?: number;
}> => {
  let specData: any;
  const apiUrl = extractApiUrl(apiSource);
  const safeApiUrl = redactUrl(apiUrl);
  let spec: any;

  if (options?.useSnapshot) {
    try {
      spec = loadVerifiedSnapshotSpec(apiName, apiSource);
    } catch (err: any) {
      return {
        endpointCount: 0,
        error: err?.message || String(err),
        code: err?.code,
        url: safeApiUrl,
        recovery: err?.recovery,
      };
    }
  } else {
    try {
      const specAuth = extractApiAuth(apiSource);
      const isUrl =
        apiUrl.startsWith("http://") || apiUrl.startsWith("https://");

      if (isUrl) {
        const authConfig = buildAuthConfig(specAuth);
        const response = await axios.get(apiUrl, {
          timeout: 15000,
          maxContentLength: 50 * 1024 * 1024,
          maxBodyLength: 50 * 1024 * 1024,
          ...authConfig,
        });
        specData = response.data;
      } else {
        const filePath = path.isAbsolute(apiUrl)
          ? apiUrl
          : path.join(process.cwd(), apiUrl);
        const content = await fs.promises.readFile(filePath, "utf-8");
        specData = content;
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const isUrl = apiUrl.startsWith("http://") || apiUrl.startsWith("https://");
      if (isUrl) {
        const fetchErr = new SpecFetchError(apiUrl, err);
        return {
          endpointCount: 0,
          error: `Could not fetch/read spec: ${msg}`,
          code: fetchErr.code,
          status: fetchErr.status,
          url: safeApiUrl,
          recovery: fetchErr.recovery,
        };
      }
      return { endpointCount: 0, error: `Could not fetch/read spec: ${msg}` };
    }

    try {
      const source = isJson(specData) ? specData : yamlStringToJson(specData);
      if (!isPlainObject(source)) {
        const hint =
          typeof specData === "string" && /^\s*<(?:!doctype|html)/i.test(specData)
            ? "Received HTML instead of a valid JSON/YAML OpenAPI specification."
            : "Spec content did not parse into a valid JSON or YAML OpenAPI object.";
        return { endpointCount: 0, error: `Could not parse spec: ${hint}` };
      }
      spec = await SwaggerParser.parse(source as any);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return { endpointCount: 0, error: `Could not parse spec: ${msg}` };
    }
  }

  // Count endpoints
  const endpointCount = countSpecOperations(spec);

  // Optional breaking-change check against baseline snapshot (computed even if pin/frozen check fails)
  let breakingChanges: number | undefined;
  let breakingSummary: string | undefined;
  if (options?.failOnBreaking) {
    const baseline = loadSpecSnapshot(apiName);
    if (baseline) {
      const diff = diffOpenApiSpecs(baseline, spec, { config: options.config });
      breakingChanges = diff.breakingCount;
      if (diff.breakingCount > 0) {
        breakingSummary = diff.changes
          .filter((c) => c.severity === "breaking")
          .slice(0, 5)
          .map((c) => c.message)
          .join("; ");
      }
    }
  }

  // Verify explicit config pins (version / sha256) and --frozen lockfile
  let verification: ReturnType<typeof verifySpecPinAndLock>;
  try {
    verification = verifySpecPinAndLock({
      apiName,
      spec,
      apiSource,
      frozen: Boolean(options?.frozen),
    });
  } catch (err: any) {
    const baseError = stripErrorRecovery(err);
    const errorWithDiff =
      breakingChanges !== undefined && breakingChanges > 0 && breakingSummary
        ? `${baseError} (${breakingChanges} breaking change(s): ${breakingSummary})`
        : baseError;
    return {
      endpointCount,
      error: errorWithDiff,
      code: err?.code || "SPEC_PIN_MISMATCH",
      url: safeApiUrl,
      ...(err?.recovery && { recovery: err.recovery }),
      specVersion: err?.actualVersion,
      sha256: err?.actualSha256,
      lockStatus: err?.code === "SPEC_LOCK_MISSING" ? "unlocked" : "drifted",
      ...(breakingChanges !== undefined && { breakingChanges }),
    };
  }

  if (options?.failOnBreaking) {
    if (breakingChanges === undefined) {
      return {
        endpointCount,
        error: `No baseline snapshot found for "${apiName}" to check breaking changes.`,
        code: "SPEC_LOCK_MISSING",
        url: safeApiUrl,
        recovery:
          "Run `npx openapi-sync` locally to record .openapi-sync/snapshots/, then commit it.",
        specVersion: verification.specVersion,
        sha256: verification.sha256,
        lockStatus: verification.lockStatus,
      };
    }

    if (breakingChanges > 0) {
      return {
        endpointCount,
        error: `Detected ${breakingChanges} breaking contract change(s) for "${apiName}": ${breakingSummary}`,
        code: "BREAKING_SPEC_CHANGE",
        url: safeApiUrl,
        recovery:
          "Run `npx openapi-sync diff` to review all breaking changes before updating the client.",
        specVersion: verification.specVersion,
        sha256: verification.sha256,
        lockStatus: verification.lockStatus,
        breakingChanges,
      };
    }
  }

  return {
    endpointCount,
    specVersion: verification.specVersion,
    sha256: verification.sha256,
    lockStatus: verification.lockStatus,
    ...(breakingChanges !== undefined && { breakingChanges }),
  };
};

/**
 * Validate the openapi-sync config and all configured API specs without writing
 * any files to disk.
 *
 * This is the implementation backing {@link ValidateConfig} in `index.ts`.
 * Kept in a separate module to keep the validate path lightweight and to allow
 * future use from the CLI `validate` command without importing the full sync engine.
 *
 * @param {Object} [options]
 * @param {boolean} [options.silent=false] - Suppress console output
 * @returns {Promise<ValidationResult>}
 *
 * @internal
 */
export const validateConfig = async (options?: {
  silent?: boolean;
  auth?: ISpecAuth;
  config?: IConfig;
  cliArgs?: Record<string, any>;
  frozen?: boolean;
  useSnapshot?: boolean;
  failOnBreaking?: boolean;
}): Promise<ValidationResult> => {
  const silent = options?.silent ?? false;
  const log = makeLogger(silent);

  const result: ValidationResult = {
    valid: false,
    apis: {},
    configErrors: [],
  };

  // ── 1. Load and validate config file ──────────────────────────────────────
  let config: IConfig | null = options?.config || null;
  let configErrors: string[] = [];

  if (!config) {
    const loaded = loadConfigForValidation(options?.cliArgs);
    config = loaded.config;
    configErrors = loaded.errors;
  }

  if (configErrors.length > 0) {
    result.configErrors = configErrors;
    log.error(`❌ Config errors:\n${configErrors.map((e) => `  • ${e}`).join("\n")}`);
    return result;
  }

  if (!config) {
    result.configErrors = ["Config loaded but is empty or null."];
    return result;
  }

  // ── 2. Validate required fields ────────────────────────────────────────────
  if (!config.api || Object.keys(config.api).length === 0) {
    result.configErrors.push(
      'Config must have at least one API defined under the "api" key.'
    );
  }

  if (result.configErrors.length > 0) {
    log.error(`❌ Config validation errors:\n${result.configErrors.map((e) => `  • ${e}`).join("\n")}`);
    return result;
  }

  // ── 3. Validate each API spec ──────────────────────────────────────────────
  const apiNames = Object.keys(config.api);
  log.log(`\n🔍 Validating ${apiNames.length} API spec(s)...\n`);

  let allValid = true;

  await Promise.all(
    apiNames.map(async (apiName) => {
      let apiSource = mergeApiSourceAuth(config.api[apiName], options?.auth);
      const apiUrl = extractApiUrl(apiSource);
      log.log(`  🔎 ${apiName}: ${redactUrl(apiUrl)}`);

      const specResult = await validateSpec(apiSource, apiName, {
        frozen: options?.frozen,
        useSnapshot: options?.useSnapshot,
        failOnBreaking: options?.failOnBreaking,
        config: config!,
      });

      if (specResult.error) {
        result.apis[apiName] = {
          valid: false,
          endpointCount: specResult.endpointCount,
          operationCount: specResult.endpointCount,
          error: specResult.error,
          ...(specResult.code && { code: specResult.code }),
          ...(specResult.status !== undefined && { status: specResult.status }),
          ...(specResult.url && { url: specResult.url }),
          ...(specResult.recovery && { recovery: specResult.recovery }),
          ...(specResult.specVersion && { specVersion: specResult.specVersion }),
          ...(specResult.sha256 && { sha256: specResult.sha256 }),
          ...(specResult.lockStatus && { lockStatus: specResult.lockStatus }),
          ...(specResult.breakingChanges !== undefined && { breakingChanges: specResult.breakingChanges }),
        };
        log.error(`  ❌ ${apiName}: ${specResult.error}`);
        if (specResult.recovery) {
          log.warn(`     💡 Recovery: ${specResult.recovery}`);
        }
        allValid = false;
      } else {
        result.apis[apiName] = {
          valid: true,
          endpointCount: specResult.endpointCount,
          operationCount: specResult.endpointCount,
          ...(specResult.specVersion && { specVersion: specResult.specVersion }),
          ...(specResult.sha256 && { sha256: specResult.sha256 }),
          ...(specResult.lockStatus && { lockStatus: specResult.lockStatus }),
          ...(specResult.breakingChanges !== undefined && { breakingChanges: specResult.breakingChanges }),
        };
        const versionTag = specResult.specVersion ? ` v${specResult.specVersion}` : "";
        const lockTag = options?.frozen && specResult.lockStatus === "matched" ? " [locked ✓]" : "";
        log.log(`  ✅ ${apiName}: ${specResult.endpointCount} endpoint(s) found${versionTag}${lockTag}`);
      }
    })
  );

  result.valid = allValid && result.configErrors.length === 0;

  if (result.valid) {
    log.log("\n✅ All checks passed — config and specs are valid.\n");
  } else {
    log.error("\n❌ Validation failed — see errors above.\n");
  }

  return result;
};
