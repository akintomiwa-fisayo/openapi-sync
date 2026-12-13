import fs from "fs";
import path from "path";
import { IConfig } from "../types";
import {
  assertPathWithinAnyBase,
  canonicalizePath,
  isPlainObject,
  validateApiName,
} from "../helpers";

export function getManifestPath(cwd: string = process.cwd()): string {
  return path.join(cwd, ".openapi-sync", "manifest.json");
}

export type ManifestData = Record<string, any> & {
  clients?: Record<string, string[]>;
  staleClients?: Record<string, string[]>;
  clientTypes?: Record<string, string>;
  configClientTypes?: Record<string, string>;
};

const MANIFEST_META_KEYS = new Set([
  "clients",
  "staleClients",
  "clientTypes",
  "configClientTypes",
  "clientMeta",
]);
const FORBIDDEN_PURGE_SEGMENTS = new Set([".git", ".openapi-sync", "node_modules"]);

/** Load the current manifest from disk. Returns {} if not found or invalid. */
export function loadManifest(cwd: string = process.cwd()): ManifestData {
  const manifestPath = getManifestPath(cwd);
  try {
    if (fs.existsSync(manifestPath)) {
      const parsed = JSON.parse(fs.readFileSync(manifestPath, "utf-8"));
      if (isPlainObject(parsed)) {
        return parsed;
      }
    }
  } catch (_) {}
  return {};
}

/**
 * Compute all resolved base directories inside which purge is permitted to delete files.
 * Includes configured output folders (including monorepo relative dirs like "../shared/api"),
 * per-API output dirs, and client generation outputDirs, while never returning cwd itself.
 */
export function getAllowedPurgeBaseDirs(
  config: IConfig | null | undefined,
  cwd: string = process.cwd(),
  manifest?: ManifestData
): string[] {
  const resolvedCwd = canonicalizePath(cwd);
  const allowed = new Set<string>();
  const configFolder = typeof config?.folder === "string" ? config.folder : "";

  const tryAddDir = (candidate: string | undefined) => {
    if (!candidate || typeof candidate !== "string" || candidate.trim() === "") return;
    const resolved = canonicalizePath(path.resolve(resolvedCwd, candidate));
    if (resolved !== resolvedCwd) {
      allowed.add(resolved);
    }
  };

  if (configFolder.trim() !== "") {
    tryAddDir(configFolder);
  }

  for (const apiName of Object.keys(config?.api || {})) {
    try {
      const safeApi = validateApiName(apiName);
      tryAddDir(path.join(configFolder, safeApi));
    } catch (_) {}
  }

  const outDirCfg = config?.clientGeneration?.outputDir;
  if (typeof outDirCfg === "string") {
    tryAddDir(outDirCfg);
  } else if (isPlainObject(outDirCfg)) {
    for (const dirVal of Object.values(outDirCfg)) {
      if (typeof dirVal === "string") {
        tryAddDir(dirVal);
      }
    }
  }

  if (manifest && isPlainObject(manifest)) {
    for (const key of Object.keys(manifest)) {
      if (MANIFEST_META_KEYS.has(key) || key.startsWith(".") || key === "node_modules") {
        continue;
      }
      try {
        const safeApi = validateApiName(key);
        tryAddDir(path.join(configFolder, safeApi));
      } catch (_) {}
    }
  }

  return Array.from(allowed);
}

/**
 * Return true iff `targetPath` is strictly contained within `allowedBaseDirs`
 * and does not touch protected directories (.git, .openapi-sync, node_modules).
 */
export function isPathSafeForPurge(
  targetPath: string,
  allowedBaseDirs: string[],
  cwd: string = process.cwd()
): boolean {
  if (!targetPath || allowedBaseDirs.length === 0) return false;
  const resolvedCwd = canonicalizePath(cwd);
  const resolvedTarget = canonicalizePath(path.resolve(resolvedCwd, targetPath));
  if (resolvedTarget === resolvedCwd) return false;

  const targetSegments = resolvedTarget.split(path.sep);
  if (targetSegments.some((seg) => FORBIDDEN_PURGE_SEGMENTS.has(seg))) {
    return false;
  }

  try {
    assertPathWithinAnyBase(allowedBaseDirs, resolvedTarget, "purge target");
    return true;
  } catch (_) {
    return false;
  }
}

/**
 * Return true iff `dirPath` is safe to remove as an empty directory after purging files.
 */
export function isDirSafeToRemoveEmpty(
  dirPath: string,
  allowedBaseDirs: string[],
  cwd: string = process.cwd()
): boolean {
  if (!dirPath || allowedBaseDirs.length === 0) return false;
  const resolvedCwd = canonicalizePath(cwd);
  const resolvedDir = canonicalizePath(path.resolve(resolvedCwd, dirPath));
  if (resolvedDir === resolvedCwd) return false;

  const dirSegments = resolvedDir.split(path.sep);
  if (dirSegments.some((seg) => FORBIDDEN_PURGE_SEGMENTS.has(seg))) {
    return false;
  }

  if (isPathSafeForPurge(resolvedDir, allowedBaseDirs, cwd)) {
    return true;
  }

  return allowedBaseDirs.some((base) => canonicalizePath(base) === resolvedDir);
}

/** Save updated manifest to disk. */
export function saveManifest(manifest: ManifestData, cwd: string = process.cwd()): void {
  const manifestPath = getManifestPath(cwd);
  try {
    const dir = path.dirname(manifestPath);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2));
  } catch (_) {}
}

/**
 * Compute stale file paths for a given API:
 * stale = files in previous manifest for this API that are NOT in the current sync's written files.
 */
export function computeStalePaths(
  apiName: string,
  previousManifest: Record<string, any>,
  currentlyWritten: string[]
): string[] {
  const previous = Array.isArray(previousManifest[apiName]) ? previousManifest[apiName] : [];
  const currentSet = new Set(currentlyWritten);
  return previous.filter((p: string) => !currentSet.has(p));
}

/**
 * Record generated client files for an API in the manifest,
 * marking any previously generated client files that are no longer generated as stale.
 */
export function recordClientFiles(
  apiName: string,
  clientFiles: string[],
  manifest?: ManifestData,
  clientType?: string,
  configClientType?: string
): ManifestData {
  const currentManifest = manifest || loadManifest();
  if (!currentManifest.clients) {
    currentManifest.clients = {};
  }
  if (!currentManifest.staleClients) {
    currentManifest.staleClients = {};
  }
  if (!currentManifest.clientTypes) {
    currentManifest.clientTypes = {};
  }
  if (!currentManifest.configClientTypes) {
    currentManifest.configClientTypes = {};
  }
  if (clientType) {
    currentManifest.clientTypes[apiName] = clientType;
  }
  if (configClientType) {
    currentManifest.configClientTypes[apiName] = configClientType;
  }

  const prevClients: string[] = currentManifest.clients[apiName] || [];
  const newlyStale = prevClients.filter((f: string) => !clientFiles.includes(f));

  currentManifest.clients[apiName] = clientFiles;

  const existingStale: string[] = currentManifest.staleClients[apiName] || [];
  currentManifest.staleClients[apiName] = Array.from(
    new Set([...existingStale, ...newlyStale])
  ).filter((f: string) => !clientFiles.includes(f));

  if (!manifest) {
    saveManifest(currentManifest);
  }
  return currentManifest;
}

/**
 * Get all stale client file paths for an API (or across all APIs) that currently exist on disk.
 */
export function getStaleClientPaths(
  apiName?: string,
  manifest?: ManifestData
): string[] {
  const currentManifest = manifest || loadManifest();
  const staleMap = currentManifest.staleClients || {};
  const activeMap = currentManifest.clients || {};

  const apisToCheck = apiName ? [apiName] : Object.keys(staleMap);
  const stalePaths: string[] = [];

  for (const api of apisToCheck) {
    const list = staleMap[api] || [];
    const active = new Set(activeMap[api] || []);
    for (const filePath of list) {
      if (!active.has(filePath)) {
        try {
          if (fs.existsSync(filePath)) {
            stalePaths.push(filePath);
          }
        } catch (_) {}
      }
    }
  }

  return Array.from(new Set(stalePaths));
}

/**
 * Remove deleted paths from staleClients and file lists in the manifest.
 */
export function cleanPurgedClientPaths(
  purgedPaths: string[],
  manifest?: ManifestData
): ManifestData {
  const currentManifest = manifest || loadManifest();
  const purgedSet = new Set(purgedPaths);

  if (currentManifest.staleClients) {
    for (const api of Object.keys(currentManifest.staleClients)) {
      currentManifest.staleClients[api] = (currentManifest.staleClients[api] || []).filter(
        (p: string) => !purgedSet.has(p)
      );
    }
  }

  for (const key of Object.keys(currentManifest)) {
    if (Array.isArray(currentManifest[key])) {
      currentManifest[key] = currentManifest[key].filter((p: string) => !purgedSet.has(p));
    }
  }

  saveManifest(currentManifest);
  return currentManifest;
}

