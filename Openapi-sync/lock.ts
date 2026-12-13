import crypto from "crypto";
import fs from "fs";
import path from "path";
import { IApiSource, IOpenApiSpec, SpecLockEntry, SpecLockFile } from "../types";
import { SpecLockNotFoundError, SpecPinMismatchError } from "../errors";
import { assertPathWithinBase, isPlainObject, redactUrl } from "../helpers";
import { extractApiSha256, extractApiUrl, extractApiVersion } from "./spec-auth";

const HTTP_METHODS = ["get", "post", "put", "delete", "patch", "options", "head", "trace"];

function normalizeObjectTree(
  value: unknown,
  sortKeys: boolean,
  seen: WeakSet<object> = new WeakSet()
): unknown {
  if (Array.isArray(value)) {
    return value.map((item) => normalizeObjectTree(item, sortKeys, seen));
  }
  if (value && typeof value === "object") {
    if (seen.has(value)) {
      return null;
    }
    seen.add(value);
    const record = value as Record<string, unknown>;
    const result: Record<string, unknown> = {};
    const keys = sortKeys ? Object.keys(record).sort() : Object.keys(record);
    for (const key of keys) {
      if (record[key] !== undefined) {
        result[key] = normalizeObjectTree(record[key], sortKeys, seen);
      }
    }
    seen.delete(value);
    return result;
  }
  return value;
}

/**
 * Recursively sort object keys to produce a canonical structure independent
 * of JSON key order or YAML/JSON whitespace formatting.
 */
export function canonicalizeSpec(value: unknown, seen: WeakSet<object> = new WeakSet()): unknown {
  return normalizeObjectTree(value, true, seen);
}

/**
 * Compute a deterministic SHA-256 hex digest of a parsed OpenAPI spec.
 */
export function computeSpecHash(spec: IOpenApiSpec | Record<string, any>): string {
  const canonical = JSON.stringify(canonicalizeSpec(spec));
  return crypto.createHash("sha256").update(canonical, "utf-8").digest("hex");
}

/**
 * Count HTTP operations declared in an OpenAPI spec's `paths` object.
 */
export function countSpecOperations(spec: Record<string, any> | null | undefined): number {
  let count = 0;
  const paths = spec?.paths;
  if (!paths || typeof paths !== "object") return 0;

  for (const pathItem of Object.values(paths) as any[]) {
    if (pathItem && typeof pathItem === "object") {
      for (const method of HTTP_METHODS) {
        if (pathItem[method]) count++;
      }
    }
  }
  return count;
}

/**
 * Extract portable metadata from a parsed OpenAPI spec.
 */
export function extractSpecMetadata(spec: Record<string, any> | null | undefined): {
  specVersion?: string;
  openapiVersion?: string;
  title?: string;
  operationCount: number;
} {
  const rawInfoVersion = spec?.info?.version;
  const rawOpenapiVersion = spec?.openapi ?? spec?.swagger;
  const rawTitle = spec?.info?.title;

  return {
    ...(rawInfoVersion !== undefined && rawInfoVersion !== null && String(rawInfoVersion).trim() !== ""
      ? { specVersion: String(rawInfoVersion) }
      : {}),
    ...(rawOpenapiVersion !== undefined && rawOpenapiVersion !== null
      ? { openapiVersion: String(rawOpenapiVersion) }
      : {}),
    ...(rawTitle !== undefined && rawTitle !== null && String(rawTitle).trim() !== ""
      ? { title: String(rawTitle) }
      : {}),
    operationCount: countSpecOperations(spec),
  };
}

/**
 * Normalize a spec source URL or file path for portable storage in lock.json.
 * Strips URL userinfo (username/password) if present and normalizes local paths
 * relative to `cwd` when inside the project directory.
 */
export function sanitizeSourceForLock(source: string, cwd: string = process.cwd()): string {
  if (!source) return source;
  if (source.startsWith("http://") || source.startsWith("https://")) {
    return redactUrl(source);
  }

  const resolved = path.isAbsolute(source) ? source : path.resolve(cwd, source);
  const rel = path.relative(cwd, resolved);
  if (rel && !rel.startsWith("..") && !path.isAbsolute(rel)) {
    return rel.split(path.sep).join("/");
  }
  return source.split(path.sep).join("/");
}

function sanitizeApiFileName(apiName: string): string {
  return (apiName || "api").replace(/[^a-zA-Z0-9._-]/g, "_") || "api";
}

export function getLockFilePath(cwd: string = process.cwd()): string {
  return path.join(cwd, ".openapi-sync", "lock.json");
}

export function getSnapshotsDir(cwd: string = process.cwd()): string {
  return path.join(cwd, ".openapi-sync", "snapshots");
}

export function getRelativeSnapshotPath(apiName: string): string {
  return `.openapi-sync/snapshots/${sanitizeApiFileName(apiName)}.json`;
}

export function getSnapshotFilePath(apiName: string, cwd: string = process.cwd()): string {
  return path.join(getSnapshotsDir(cwd), `${sanitizeApiFileName(apiName)}.json`);
}

/**
 * Load `.openapi-sync/lock.json` from disk. Returns an empty lockfile if missing or unreadable.
 */
export function loadLockFile(cwd: string = process.cwd()): SpecLockFile {
  const lockPath = getLockFilePath(cwd);
  try {
    if (fs.existsSync(lockPath)) {
      const parsed = JSON.parse(fs.readFileSync(lockPath, "utf-8"));
      if (isPlainObject(parsed) && isPlainObject(parsed.apis)) {
        return {
          lockfileVersion: 1,
          apis: parsed.apis,
        };
      }
    }
  } catch (_) {}
  return { lockfileVersion: 1, apis: {} };
}

/**
 * Save `.openapi-sync/lock.json` to disk.
 */
export function saveLockFile(lock: SpecLockFile, cwd: string = process.cwd()): void {
  const lockPath = getLockFilePath(cwd);
  try {
    const dir = path.dirname(lockPath);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    fs.writeFileSync(lockPath, JSON.stringify(lock, null, 2) + "\n", "utf-8");
  } catch (_) {}
}

/**
 * Load a pinned spec snapshot for `apiName`, checking `lock.json` for a custom
 * snapshotPath first and falling back to `.openapi-sync/snapshots/<apiName>.json`.
 */
export function loadSpecSnapshot(
  apiName: string,
  cwd: string = process.cwd()
): IOpenApiSpec | null {
  const lock = loadLockFile(cwd);
  const lockEntry = lock.apis[apiName];
  const candidatePaths: string[] = [];

  if (lockEntry?.snapshotPath && typeof lockEntry.snapshotPath === "string") {
    try {
      const safeCustomPath = assertPathWithinBase(
        path.join(cwd, ".openapi-sync"),
        path.resolve(cwd, lockEntry.snapshotPath),
        "lockfile snapshotPath"
      );
      candidatePaths.push(safeCustomPath);
    } catch (_) {
      // Ignore out-of-bounds snapshotPath entries and fall back to canonical path
    }
  }
  candidatePaths.push(getSnapshotFilePath(apiName, cwd));

  for (const snapPath of candidatePaths) {
    try {
      if (fs.existsSync(snapPath)) {
        const raw = fs.readFileSync(snapPath, "utf-8");
        const parsed = JSON.parse(raw);
        if (isPlainObject(parsed)) {
          return parsed as IOpenApiSpec;
        }
      }
    } catch (_) {}
  }

  return null;
}

/**
 * Save a JSON snapshot of the parsed OpenAPI spec preserving original key order
 * so `--use-snapshot` reproduces byte-identical generated code while `lock.json`
 * tracks canonical SHA-256 hashes.
 */
export function saveSpecSnapshot(
  apiName: string,
  spec: IOpenApiSpec | Record<string, any>,
  cwd: string = process.cwd()
): string {
  const snapPath = getSnapshotFilePath(apiName, cwd);
  try {
    const dir = path.dirname(snapPath);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    fs.writeFileSync(
      snapPath,
      JSON.stringify(normalizeObjectTree(spec, false), null, 2) + "\n",
      "utf-8"
    );
  } catch (_) {}
  return getRelativeSnapshotPath(apiName);
}

/**
 * Record both the spec snapshot and lock entry in `.openapi-sync/lock.json`
 * after a successful sync.
 */
export function recordSpecLockAndSnapshot(
  apiName: string,
  spec: IOpenApiSpec | Record<string, any>,
  apiSource: IApiSource,
  operationCount?: number,
  cwd: string = process.cwd()
): SpecLockEntry {
  const meta = extractSpecMetadata(spec);
  const sha256 = computeSpecHash(spec);
  const snapshotPath = saveSpecSnapshot(apiName, spec, cwd);
  const entry: SpecLockEntry = {
    ...(meta.specVersion !== undefined && { specVersion: meta.specVersion }),
    ...(meta.openapiVersion !== undefined && { openapiVersion: meta.openapiVersion }),
    ...(meta.title !== undefined && { title: meta.title }),
    sha256,
    source: sanitizeSourceForLock(extractApiUrl(apiSource), cwd),
    snapshotPath,
    operationCount: operationCount ?? meta.operationCount,
    syncedAt: new Date().toISOString(),
  };

  const lock = loadLockFile(cwd);
  lock.apis[apiName] = entry;
  saveLockFile(lock, cwd);
  return entry;
}

export type LockVerificationResult = {
  sha256: string;
  specVersion?: string;
  lockStatus: "matched" | "drifted" | "unlocked";
  lockEntry?: SpecLockEntry;
};

/**
 * Verify a parsed spec against explicit config pins (`version`, `sha256`) and
 * optionally `.openapi-sync/lock.json` (`frozen: true`).
 *
 * Explicit config pins are ALWAYS enforced. Lockfile mismatches or missing lock
 * entries throw `SpecPinMismatchError` / `SpecLockNotFoundError` when `frozen` is true.
 */
export function verifySpecPinAndLock(options: {
  apiName: string;
  spec: IOpenApiSpec | Record<string, any>;
  apiSource: IApiSource;
  frozen?: boolean;
  cwd?: string;
}): LockVerificationResult {
  const cwd = options.cwd || process.cwd();
  const { apiName, spec, apiSource, frozen = false } = options;

  const actualSha256 = computeSpecHash(spec);
  const actualVersion = extractSpecMetadata(spec).specVersion;

  // 1. Always enforce explicit config-level pins (version / sha256 on apiSource)
  const pinnedVersion = extractApiVersion(apiSource);
  const pinnedSha256 = extractApiSha256(apiSource);

  if (pinnedVersion !== undefined && actualVersion !== pinnedVersion) {
    throw new SpecPinMismatchError({
      api: apiName,
      expectedVersion: pinnedVersion,
      actualVersion,
      actualSha256,
      message: `Spec version mismatch for "${apiName}": expected pinned version "${pinnedVersion}", got "${actualVersion ?? "(none)"}".`,
      recovery:
        "Update the pinned `version` in your openapi.sync config after reviewing changes with `npx openapi-sync diff`.",
    });
  }

  if (
    pinnedSha256 !== undefined &&
    actualSha256.toLowerCase() !== pinnedSha256.trim().toLowerCase()
  ) {
    throw new SpecPinMismatchError({
      api: apiName,
      expectedSha256: pinnedSha256,
      actualSha256,
      actualVersion,
      message: `Spec SHA-256 mismatch for "${apiName}": expected "${pinnedSha256}", got "${actualSha256}".`,
      recovery:
        "Update the pinned `sha256` in your openapi.sync config after reviewing changes with `npx openapi-sync diff`.",
    });
  }

  // 2. Compare against .openapi-sync/lock.json
  const lock = loadLockFile(cwd);
  const lockEntry = lock.apis[apiName];

  if (!lockEntry) {
    if (frozen) {
      throw new SpecLockNotFoundError(apiName);
    }
    return {
      sha256: actualSha256,
      specVersion: actualVersion,
      lockStatus: "unlocked",
    };
  }

  const versionChanged = Boolean(
    lockEntry.specVersion && actualVersion !== lockEntry.specVersion
  );
  const hashChanged = lockEntry.sha256 !== actualSha256;

  if (hashChanged || versionChanged) {
    if (frozen) {
      const versionDetail = versionChanged
        ? ` (version: locked "${lockEntry.specVersion}" -> fetched "${actualVersion ?? "(none)"}")`
        : "";
      throw new SpecPinMismatchError({
        api: apiName,
        expectedSha256: lockEntry.sha256,
        actualSha256,
        expectedVersion: lockEntry.specVersion,
        actualVersion,
        message:
          `OpenAPI spec for "${apiName}" drifted from .openapi-sync/lock.json${versionDetail}. ` +
          `Expected SHA-256 ${lockEntry.sha256.slice(0, 12)}..., got ${actualSha256.slice(0, 12)}....`,
      });
    }

    return {
      sha256: actualSha256,
      specVersion: actualVersion,
      lockStatus: "drifted",
      lockEntry,
    };
  }

  return {
    sha256: actualSha256,
    specVersion: actualVersion,
    lockStatus: "matched",
    lockEntry,
  };
}

/**
 * Ensure lock entries exist for all target APIs before starting a `--frozen` sync.
 */
export function assertLockEntriesExist(
  apiNames: string[],
  cwd: string = process.cwd()
): void {
  const lock = loadLockFile(cwd);
  for (const apiName of apiNames) {
    if (!lock.apis[apiName]) {
      throw new SpecLockNotFoundError(apiName);
    }
  }
}

/**
 * Load and verify a stored snapshot for `--use-snapshot` deterministic builds.
 */
export function loadVerifiedSnapshotSpec(
  apiName: string,
  apiSource: IApiSource,
  cwd: string = process.cwd()
): IOpenApiSpec {
  const snapshot = loadSpecSnapshot(apiName, cwd);
  if (!snapshot) {
    throw new SpecLockNotFoundError(
      apiName,
      `No baseline snapshot found for API "${apiName}" at ${getRelativeSnapshotPath(apiName)}.`,
      "Run `npx openapi-sync` locally to record .openapi-sync/lock.json and .openapi-sync/snapshots/, then commit them."
    );
  }

  const lock = loadLockFile(cwd);
  const lockEntry = lock.apis[apiName];
  const actualSha256 = computeSpecHash(snapshot);

  if (lockEntry && lockEntry.sha256 !== actualSha256) {
    throw new SpecPinMismatchError({
      api: apiName,
      expectedSha256: lockEntry.sha256,
      actualSha256,
      expectedVersion: lockEntry.specVersion,
      actualVersion: extractSpecMetadata(snapshot).specVersion,
      message: `Stored snapshot for "${apiName}" does not match SHA-256 in .openapi-sync/lock.json.`,
      recovery:
        "Re-run `npx openapi-sync` to refresh both the lockfile and snapshot consistently.",
    });
  }

  // Also enforce explicit config pins if provided
  verifySpecPinAndLock({ apiName, spec: snapshot, apiSource, frozen: false, cwd });

  return snapshot;
}
