import fs from "fs";
import path from "path";
import axios from "axios";
import SwaggerParser from "@apidevtools/swagger-parser";
import { DoctorResult, DoctorCheckItem, IConfig } from "../types";
import { makeLogger } from "../logger";
import { checkPeerDependencies } from "./client-generation";
import { getCachePath } from "./state";
import { tryLoadConfig } from "./config-loader";
import { buildAuthConfig, extractApiUrl, extractApiAuth } from "./spec-auth";
import { countSpecOperations, verifySpecPinAndLock } from "./lock";
import { stripErrorRecovery } from "../errors";
import {
  isJson,
  isPlainObject,
  redactApiSourceForDisplay,
  redactUrl,
  yamlStringToJson,
} from "../helpers";

/**
 * Diagnostic health check for OpenAPI Sync project setup.
 *
 * Validates:
 * 1. Configuration file existence and syntax
 * 2. API spec accessibility and endpoint count
 * 3. Required peer dependencies for clients and validation libraries
 * 4. Cache status and storage
 * 5. Output directory permissions
 *
 * **Agent-safe** — returns structured DoctorResult.
 *
 * @param {Object} [options]
 * @param {boolean} [options.silent=false] - Suppress console output
 * @returns {Promise<DoctorResult>} Structured diagnostic report
 * @public
 */
export const runDoctor = async (options?: {
  silent?: boolean;
  auth?: import("../types").ISpecAuth;
  config?: import("../types").IConfig;
  cliArgs?: Record<string, any>;
}): Promise<DoctorResult> => {
  const cwd = process.cwd();
  const silent = options?.silent ?? false;
  const log = makeLogger(silent);

  const checks: DoctorCheckItem[] = [];
  const recommendations: string[] = [];

  log.log("\n🩺 Running OpenAPI Sync Doctor...\n");

  // 1. Config Check
  const configResult = options?.config
    ? { config: options.config, foundPath: "[In-Memory Config]" }
    : tryLoadConfig(undefined, options?.cliArgs);
  const foundConfigPath = configResult.foundPath;
  const loadedConfig = configResult.config;

  if (!foundConfigPath) {
    checks.push({
      id: "config-file",
      name: "Configuration File",
      status: "fail",
      message: "No openapi.sync configuration file found in working directory.",
      details: { error: configResult.error },
    });
    recommendations.push("Run 'npx openapi-sync init' to create a configuration file.");
  } else if (!loadedConfig) {
    checks.push({
      id: "config-file",
      name: "Configuration File",
      status: "fail",
      message: configResult.error || `Failed to parse ${path.basename(foundConfigPath)}.`,
      details: { configFile: foundConfigPath, error: configResult.error },
    });
    recommendations.push("Fix syntax or type errors in your openapi.sync config file.");
  } else if (!loadedConfig.api || Object.keys(loadedConfig.api).length === 0) {
    checks.push({
      id: "config-file",
      name: "Configuration File",
      status: "fail",
      message: `Configuration at ${path.basename(foundConfigPath)} has no 'api' definitions.`,
      details: { configFile: foundConfigPath },
    });
    recommendations.push("Define at least one API under the 'api' block in your configuration.");
  } else {
    const apiCount = Object.keys(loadedConfig.api).length;
    checks.push({
      id: "config-file",
      name: "Configuration File",
      status: "pass",
      message: `Found valid configuration: ${path.basename(foundConfigPath)} (${apiCount} API${apiCount === 1 ? "" : "s"} configured).`,
      details: { configFile: foundConfigPath, apis: Object.keys(loadedConfig.api) },
    });
  }

  // 1b. Preset Check
  if (loadedConfig && loadedConfig.preset) {
    checks.push({
      id: "preset",
      name: "Active Preset",
      status: "pass",
      message: `Preset "${loadedConfig.preset}" is active.`,
      details: { preset: loadedConfig.preset },
    });
  }

  // 1c. Folder Nesting Check
  if (loadedConfig && loadedConfig.folder && loadedConfig.api) {
    const folderBase = path.basename(loadedConfig.folder);
    const isTagSplit = Boolean(loadedConfig.folderSplit?.byTags);
    if (!isTagSplit) {
      for (const apiName of Object.keys(loadedConfig.api)) {
        if (folderBase.toLowerCase() === apiName.toLowerCase()) {
          checks.push({
            id: "folder-nesting",
            name: "Output Folder Structure",
            status: "warn",
            message: `Config folder '${loadedConfig.folder}' matches API name '${apiName}'. Output will be written to '${path.join(loadedConfig.folder, apiName)}'.`,
            details: {
              folder: loadedConfig.folder,
              apiName,
              resolvedPath: path.join(loadedConfig.folder, apiName),
            },
          });
          recommendations.push(
            `If you prefer flat output for '${apiName}', set 'folder' to '${path.dirname(loadedConfig.folder) === "." ? "" : path.dirname(loadedConfig.folder)}'.`
          );
        }
      }
    }
  }

  // 2. Spec Connectivity & Validation Check
  const lockObservations: Array<{
    apiName: string;
    lockStatus: "matched" | "drifted" | "unlocked";
    specVersion?: string;
    sha256: string;
    lockedVersion?: string;
    lockedSha256?: string;
  }> = [];

  if (loadedConfig && loadedConfig.api) {
    for (const [apiName, apiSource] of Object.entries(loadedConfig.api)) {
      try {
        const apiUrl = extractApiUrl(apiSource);
        const specAuth = options?.auth || extractApiAuth(apiSource);
        let specData: any;
        if (apiUrl.startsWith("http://") || apiUrl.startsWith("https://")) {
          const authConfig = buildAuthConfig(specAuth);
          const res = await axios.get(apiUrl, {
            timeout: 10000,
            maxContentLength: 50 * 1024 * 1024,
            maxBodyLength: 50 * 1024 * 1024,
            ...authConfig,
          });
          specData = res.data;
        } else {
          const localPath = path.isAbsolute(apiUrl) ? apiUrl : path.join(cwd, apiUrl);
          if (!fs.existsSync(localPath)) {
            throw new Error(`Local file not found: ${localPath}`);
          }
          specData = fs.readFileSync(localPath, "utf-8");
        }

        const normalized = isJson(specData) ? specData : yamlStringToJson(specData);
        if (!isPlainObject(normalized)) {
          throw new Error(
            typeof specData === "string" && /^\s*<(?:!doctype|html)/i.test(specData)
              ? "Received HTML instead of a valid JSON/YAML OpenAPI specification."
              : "Spec content did not parse into a valid JSON or YAML OpenAPI object."
          );
        }

        const parsed: any = await SwaggerParser.parse(normalized as any);
        const opCount = countSpecOperations(parsed);

        const verification = verifySpecPinAndLock({
          apiName,
          spec: parsed,
          apiSource,
          frozen: false,
        });

        lockObservations.push({
          apiName,
          lockStatus: verification.lockStatus,
          specVersion: verification.specVersion,
          sha256: verification.sha256,
          lockedVersion: verification.lockEntry?.specVersion,
          lockedSha256: verification.lockEntry?.sha256,
        });

        checks.push({
          id: `spec-${apiName}`,
          name: `API Spec: ${apiName}`,
          status: "pass",
          message: `Reachable and valid (${opCount} operations found${verification.specVersion ? `, v${verification.specVersion}` : ""}).`,
          details: {
            apiName,
            source: redactApiSourceForDisplay(apiSource),
            operationCount: opCount,
            specVersion: verification.specVersion,
            sha256: verification.sha256,
            lockStatus: verification.lockStatus,
          },
        });
      } catch (err: any) {
        const status = err.statusCode || err.status || err?.response?.status;
        const isAuthErr =
          status === 401 ||
          status === 403 ||
          (typeof err?.message === "string" && (err.message.includes("401") || err.message.includes("403")));
        const isPinErr = err?.code === "SPEC_PIN_MISMATCH";
        const cleanErrorMsg = stripErrorRecovery(err);

        checks.push({
          id: `spec-${apiName}`,
          name: `API Spec: ${apiName}`,
          status: "fail",
          message: `Spec error: ${cleanErrorMsg}`,
          details: {
            apiName,
            source: redactApiSourceForDisplay(apiSource),
            error: cleanErrorMsg,
            ...(isPinErr && {
              code: err.code,
              expectedVersion: err.expectedVersion,
              actualVersion: err.actualVersion,
              expectedSha256: err.expectedSha256,
              actualSha256: err.actualSha256,
              recovery: err.recovery,
            }),
            ...(isAuthErr && {
              code: "SPEC_FETCH_FAILED",
              status: status || 401,
              recovery:
                "Spec requires authentication. Provide credentials via 'auth' in config, CLI flags (--auth-type bearer --auth-token <token> | --auth-type basic | --auth-type apiKey | --auth-type custom), or use --prompt-auth.",
            }),
          },
        });

        if (isPinErr) {
          recommendations.push(
            err.recovery ||
              `Spec pin mismatch for '${apiName}'. Run 'npx openapi-sync diff' to inspect contract changes.`
          );
        } else if (isAuthErr) {
          recommendations.push(
            `Spec for '${apiName}' returned HTTP ${status || 401} Unauthorized. Provide credentials via 'auth' in config, CLI flags (--auth-type bearer --auth-token <token>), or use --prompt-auth.`
          );
        } else {
          recommendations.push(
            `Verify network access or schema validity for ${apiName} at ${redactUrl(extractApiUrl(apiSource))}.`
          );
        }
      }
    }

    if (lockObservations.length > 0) {
      const drifted = lockObservations.filter((o) => o.lockStatus === "drifted");
      const unlocked = lockObservations.filter((o) => o.lockStatus === "unlocked");

      if (drifted.length > 0) {
        const summary = drifted
          .map(
            (d) =>
              `${d.apiName} (${d.lockedVersion || d.lockedSha256?.slice(0, 8)} -> ${d.specVersion || d.sha256.slice(0, 8)})`
          )
          .join(", ");
        checks.push({
          id: "spec-lock",
          name: "Spec Pinning & Lockfile",
          status: "warn",
          message: `Spec drift detected vs .openapi-sync/lock.json: ${summary}.`,
          details: { drifted, unlocked },
        });
        recommendations.push(
          "Run 'npx openapi-sync diff' to check for breaking changes, then run 'npx openapi-sync' in a PR to review and update .openapi-sync/lock.json."
        );
      } else if (unlocked.length > 0) {
        checks.push({
          id: "spec-lock",
          name: "Spec Pinning & Lockfile",
          status: "warn",
          message: `No lockfile entry in .openapi-sync/lock.json for: ${unlocked.map((u) => u.apiName).join(", ")}.`,
          details: { unlocked },
        });
        recommendations.push(
          "Run 'npx openapi-sync' and commit .openapi-sync/lock.json + .openapi-sync/snapshots/ so CI can enforce '--frozen' and detect breaking changes."
        );
      } else {
        checks.push({
          id: "spec-lock",
          name: "Spec Pinning & Lockfile",
          status: "pass",
          message: `All ${lockObservations.length} API spec(s) match .openapi-sync/lock.json.`,
          details: { matched: lockObservations },
        });
      }
    }
  }

  // 3. Peer Dependencies Check
  const clientType = loadedConfig?.clientGeneration?.type;
  const validationLib = loadedConfig?.validations?.library;
  const peerWarnings = checkPeerDependencies(clientType, validationLib);

  if (peerWarnings.length === 0) {
    checks.push({
      id: "peer-dependencies",
      name: "Peer Dependencies",
      status: "pass",
      message: "All required peer dependencies for client/validation generation are installed.",
      details: { clientType, validationLibrary: validationLib },
    });
  } else {
    checks.push({
      id: "peer-dependencies",
      name: "Peer Dependencies",
      status: "warn",
      message: `Missing peer dependencies: ${peerWarnings.length} warning(s).`,
      details: { warnings: peerWarnings },
    });
    peerWarnings.forEach((w) => recommendations.push(w));
  }

  // 4. Cache Check
  const cachePath = getCachePath();
  const cacheExists = fs.existsSync(cachePath);
  let cacheSize = 0;
  if (cacheExists) {
    try {
      const stats = fs.statSync(cachePath);
      cacheSize = stats.size;
    } catch (_) {}
  }

  checks.push({
    id: "cache-storage",
    name: "Persistent Cache",
    status: "pass",
    message: cacheExists
      ? `Cache active at .openapi-sync/cache.json (${Math.round(cacheSize / 1024)} KB).`
      : "Cache initialized at .openapi-sync/cache.json (clean).",
    details: { cachePath, exists: cacheExists, sizeBytes: cacheSize },
  });

  // 5. Output Directory Check (read-only: never create missing dirs during diagnostics)
  const outputDir = path.join(cwd, loadedConfig?.folder ?? "");
  try {
    const dirExists = fs.existsSync(outputDir);
    if (dirExists) {
      fs.accessSync(outputDir, fs.constants.W_OK);
    } else {
      let ancestor = path.dirname(path.resolve(outputDir));
      while (ancestor && !fs.existsSync(ancestor)) {
        const parent = path.dirname(ancestor);
        if (parent === ancestor) break;
        ancestor = parent;
      }
      if (!ancestor || !fs.existsSync(ancestor)) {
        throw new Error(`No writable parent directory found for ${outputDir}`);
      }
      fs.accessSync(ancestor, fs.constants.W_OK);
    }
    const displayOutputDir = path.relative(cwd, outputDir) || outputDir;
    checks.push({
      id: "output-directory",
      name: "Output Directory",
      status: "pass",
      message: dirExists
        ? `Output directory writable: ${displayOutputDir}`
        : `Output directory writable (not created yet): ${displayOutputDir}`,
      details: { outputDir, exists: dirExists },
    });
  } catch (err: any) {
    checks.push({
      id: "output-directory",
      name: "Output Directory",
      status: "fail",
      message: `Output directory not writable: ${err.message}`,
      details: { outputDir, error: err.message },
    });
    recommendations.push(`Ensure directory '${outputDir}' exists and is writable.`);
  }

  const healthy = checks.every((c) => c.status !== "fail");

  // Format log output
  checks.forEach((c) => {
    const icon = c.status === "pass" ? "✅" : c.status === "warn" ? "⚠️ " : "❌";
    log.log(`${icon} [${c.name}] ${c.message}`);
  });

  if (recommendations.length > 0) {
    log.log("\n💡 Recommendations:");
    recommendations.forEach((r, i) => log.log(`   ${i + 1}. ${r}`));
  }

  log.log(healthy ? "\n✨ Doctor check passed! Project is healthy.\n" : "\n❌ Doctor check found issues.\n");

  return {
    healthy,
    checks,
    recommendations,
  };
};
