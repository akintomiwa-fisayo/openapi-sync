import { spawnSync, spawn } from "child_process";
import os from "os";
import path from "path";
import {
  AutoSyncScheduler,
  CONFIG_FILE_PRECEDENCE,
  authConfigToSpecAuth,
  findConfigFile,
  mergeApiSourceAuth,
  resolveEffectiveClientType,
  resolveSyncExecutionPlan,
} from "../Openapi-sync/state-machine";
import { getManifestPath } from "../Openapi-sync/manifest";
import {
  loadProjectEnvironment,
  resetEnvLoadState,
} from "../Openapi-sync/spec-auth";

const realFs = jest.requireActual("fs") as typeof import("fs");

const rootDir = path.resolve(__dirname, "..");
const cliPath = path.join(rootDir, "bin/cli.js");
const mcpPath = path.join(rootDir, "bin/mcp.js");

function makeSpec(title: string, version: string, endpointPath: string, opId: string) {
  return {
    openapi: "3.0.0",
    info: { title, version },
    paths: {
      [endpointPath]: {
        get: {
          operationId: opId,
          responses: {
            "200": {
              description: "OK",
              content: {
                "application/json": {
                  schema: {
                    type: "object",
                    properties: { id: { type: "string" } },
                    required: ["id"],
                  },
                },
              },
            },
          },
        },
      },
    },
  };
}

function runCli(args: string[], cwd: string) {
  return spawnSync(process.execPath, [cliPath, ...args], {
    cwd,
    encoding: "utf-8",
    timeout: 30000,
  });
}

describe("Explicit State Machines (UX / DX / AX elevation)", () => {
  describe("SyncExecutionPlan state matrix", () => {
    it("resolves live mode by default", () => {
      const plan = resolveSyncExecutionPlan();
      expect(plan).toEqual({
        mode: "live",
        allowNetworkFetch: true,
        enforceLockfile: false,
        writeGeneratedFiles: true,
        updateLockAndSnapshot: true,
        usePersistentStateCache: true,
        preflightVerifyBeforeWrite: false,
        allowEndpointCacheReuse: false,
      });
    });

    it("resolves frozen mode without mutating cache or lockfile", () => {
      const plan = resolveSyncExecutionPlan({ frozen: true, useCache: true });
      expect(plan.mode).toBe("frozen");
      expect(plan.enforceLockfile).toBe(true);
      expect(plan.preflightVerifyBeforeWrite).toBe(true);
      expect(plan.usePersistentStateCache).toBe(false);
      expect(plan.updateLockAndSnapshot).toBe(false);
      expect(plan.allowEndpointCacheReuse).toBe(false);
    });

    it("resolves snapshot mode offline even when combined with frozen/useCache", () => {
      const plan = resolveSyncExecutionPlan({
        frozen: true,
        useSnapshot: true,
        useCache: true,
      });
      expect(plan.mode).toBe("snapshot");
      expect(plan.allowNetworkFetch).toBe(false);
      expect(plan.enforceLockfile).toBe(true);
      expect(plan.usePersistentStateCache).toBe(false);
      expect(plan.updateLockAndSnapshot).toBe(false);
      expect(plan.allowEndpointCacheReuse).toBe(false);
    });

    it("resolves inspect mode when writeFiles is false", () => {
      const plan = resolveSyncExecutionPlan({ writeFiles: false, useCache: true });
      expect(plan.mode).toBe("inspect");
      expect(plan.writeGeneratedFiles).toBe(false);
      expect(plan.updateLockAndSnapshot).toBe(false);
      expect(plan.usePersistentStateCache).toBe(false);
      expect(plan.allowEndpointCacheReuse).toBe(true);
    });
  });

  describe("Auth override transitions & pin preservation", () => {
    it("mergeApiSourceAuth preserves version and sha256 pins on object sources", () => {
      const pinnedSource = {
        url: "https://api.example.com/openapi.json",
        version: "1.2.3",
        sha256: "abcdef123456",
      };
      const merged = mergeApiSourceAuth(pinnedSource, {
        type: "bearer",
        token: "secret",
      });
      expect(merged).toEqual({
        url: "https://api.example.com/openapi.json",
        version: "1.2.3",
        sha256: "abcdef123456",
        auth: { type: "bearer", token: "secret" },
      });
    });

    it("authConfigToSpecAuth converts query-param API keys without dropping params", () => {
      const querySpecAuth = authConfigToSpecAuth({
        params: { api_key: "top-secret" },
      });
      expect(querySpecAuth).toEqual({
        type: "apiKey",
        in: "query",
        name: "api_key",
        value: "top-secret",
      });

      const headerSpecAuth = authConfigToSpecAuth({
        headers: { Authorization: "Bearer tok" },
      });
      expect(headerSpecAuth).toEqual({
        type: "custom",
        headers: { Authorization: "Bearer tok" },
      });
    });
  });

  describe("Client type resolution state machine", () => {
    it("resolves config-default, cli-override, config-changed, and none cleanly", () => {
      expect(
        resolveEffectiveClientType({ configClientType: "fetch" })
      ).toEqual({ effectiveType: "fetch", reason: "config-default" });

      expect(
        resolveEffectiveClientType({
          configClientType: "fetch",
          recordedConfigType: "fetch",
          lastClientType: "react-query",
        })
      ).toEqual({ effectiveType: "react-query", reason: "cli-override" });

      expect(
        resolveEffectiveClientType({
          configClientType: "axios",
          recordedConfigType: "fetch",
          lastClientType: "react-query",
        })
      ).toEqual({ effectiveType: "axios", reason: "config-changed" });

      expect(resolveEffectiveClientType({})).toEqual({
        effectiveType: undefined,
        reason: "none",
      });
    });
  });

  describe("AutoSyncScheduler lifecycle", () => {
    it("transitions scheduled -> running -> stopped and catches tick errors", async () => {
      const scheduler = new AutoSyncScheduler();
      const errors: unknown[] = [];
      let runs = 0;

      scheduler.schedule(
        "orders",
        20,
        async () => {
          runs++;
          if (runs === 1) {
            throw new Error("transient network blip");
          }
        },
        (err) => errors.push(err)
      );

      expect(scheduler.getStatus("orders").orders.state).toBe("scheduled");

      await new Promise((r) => setTimeout(r, 75));
      const stopped = scheduler.stop("orders");
      expect(stopped).toBe(1);
      expect(scheduler.getStatus("orders").orders.state).toBe("stopped");
      expect(runs).toBeGreaterThanOrEqual(1);
      expect(errors.length).toBe(1);

      const runsAfterStop = runs;
      await new Promise((r) => setTimeout(r, 50));
      expect(runs).toBe(runsAfterStop);
    });
  });

  describe("Dynamic project-context paths & per-cwd env loading", () => {
    it("getManifestPath resolves dynamically per cwd", () => {
      const p1 = getManifestPath("/project-alpha");
      const p2 = getManifestPath("/project-beta");
      expect(p1).toContain("project-alpha");
      expect(p2).toContain("project-beta");
      expect(p1).not.toBe(p2);
    });

    it("loadProjectEnvironment loads .env files independently per directory", () => {
      const mockedFs = require("fs");
      const origExists = mockedFs.existsSync;
      const origRead = mockedFs.readFileSync;
      const origLoadEnv = (process as any).loadEnvFile;
      delete process.env.TEST_DIR_A_VAR;
      delete process.env.TEST_DIR_B_VAR;

      const tmpA = realFs.mkdtempSync(path.join(os.tmpdir(), "oas-env-a-"));
      const tmpB = realFs.mkdtempSync(path.join(os.tmpdir(), "oas-env-b-"));
      realFs.writeFileSync(path.join(tmpA, ".env"), "TEST_DIR_A_VAR=alpha\n");
      realFs.writeFileSync(path.join(tmpB, ".env"), "TEST_DIR_B_VAR=beta\n");

      try {
        mockedFs.existsSync.mockImplementation((p: any) => realFs.existsSync(p));
        mockedFs.readFileSync.mockImplementation((p: any, enc?: any) =>
          realFs.readFileSync(p, enc)
        );
        (process as any).loadEnvFile = undefined;
        resetEnvLoadState();

        loadProjectEnvironment(tmpA);
        expect(process.env.TEST_DIR_A_VAR).toBe("alpha");

        loadProjectEnvironment(tmpB);
        expect(process.env.TEST_DIR_B_VAR).toBe("beta");
      } finally {
        (process as any).loadEnvFile = origLoadEnv;
        mockedFs.existsSync = origExists;
        mockedFs.readFileSync = origRead;
        delete process.env.TEST_DIR_A_VAR;
        delete process.env.TEST_DIR_B_VAR;
        resetEnvLoadState();
        realFs.rmSync(tmpA, { recursive: true, force: true });
        realFs.rmSync(tmpB, { recursive: true, force: true });
      }
    });

    it("CONFIG_FILE_PRECEDENCE is [.js, .ts, .json]", () => {
      expect(CONFIG_FILE_PRECEDENCE).toEqual([
        "openapi.sync.js",
        "openapi.sync.ts",
        "openapi.sync.json",
      ]);
      const mockedFs = require("fs");
      mockedFs.existsSync.mockImplementation((p: any) =>
        String(p).endsWith("openapi.sync.js") || String(p).endsWith("openapi.sync.ts")
      );
      const found = findConfigFile("/virtual-project");
      expect(found.foundPath).toBe(path.join("/virtual-project", "openapi.sync.js"));
    });
  });

  describe("CLI & MCP End-to-End State Invariants", () => {
    let tmpDir: string;

    beforeEach(() => {
      tmpDir = realFs.mkdtempSync(path.join(os.tmpdir(), "openapi-sync-sm-e2e-"));
    });

    afterEach(() => {
      if (tmpDir && realFs.existsSync(tmpDir)) {
        realFs.rmSync(tmpDir, { recursive: true, force: true });
      }
    });

    it("multi-API --frozen fails atomically without writing API #1 or wiping cache.json", () => {
      const usersSpecPath = path.join(tmpDir, "users.json");
      const ordersSpecPath = path.join(tmpDir, "orders.json");
      realFs.writeFileSync(
        usersSpecPath,
        JSON.stringify(makeSpec("Users", "1.0.0", "/users", "listUsers"), null, 2)
      );
      realFs.writeFileSync(
        ordersSpecPath,
        JSON.stringify(makeSpec("Orders", "1.0.0", "/orders", "listOrders"), null, 2)
      );
      realFs.writeFileSync(
        path.join(tmpDir, "openapi.sync.json"),
        JSON.stringify(
          {
            folder: "./src/api",
            api: {
              users: "./users.json",
              orders: "./orders.json",
            },
          },
          null,
          2
        )
      );

      // 1. Live sync creates files, cache.json, lock.json, and snapshots
      const liveRes = runCli(["--json"], tmpDir);
      expect(liveRes.status).toBe(0);
      const liveJson = JSON.parse(liveRes.stdout);
      expect(liveJson.success).toBe(true);
      expect(liveJson.syncMode).toBe("live");

      const cachePath = path.join(tmpDir, ".openapi-sync", "cache.json");
      const usersEndpointsPath = path.join(tmpDir, "src", "api", "users", "endpoints.ts");
      const cacheBefore = realFs.readFileSync(cachePath, "utf-8");
      expect(cacheBefore).not.toBe("{}");

      // Sentinel edit to prove API #1 (users) is NOT overwritten when API #2 (orders) fails frozen preflight
      const sentinel = "\n// SENTINEL_UNTOUCHED\n";
      realFs.appendFileSync(usersEndpointsPath, sentinel);
      const usersBefore = realFs.readFileSync(usersEndpointsPath, "utf-8");

      // 2. Drift ONLY API #2 (orders)
      realFs.writeFileSync(
        ordersSpecPath,
        JSON.stringify(makeSpec("Orders", "2.0.0", "/v2/orders", "listOrdersV2"), null, 2)
      );

      const frozenRes = runCli(["--frozen", "--json"], tmpDir);
      expect(frozenRes.status).toBe(1);
      const frozenJson = JSON.parse(frozenRes.stdout);
      expect(frozenJson.success).toBe(false);
      expect(frozenJson.syncMode).toBe("frozen");
      expect(frozenJson.errors.some((e: string) => e.includes("SPEC_PIN_MISMATCH"))).toBe(true);

      // Atomic invariants: cache.json NOT wiped, users/endpoints.ts NOT rewritten
      expect(realFs.readFileSync(cachePath, "utf-8")).toBe(cacheBefore);
      expect(realFs.readFileSync(usersEndpointsPath, "utf-8")).toBe(usersBefore);

      // 3. Snapshot mode reports syncMode: "snapshot" and succeeds offline
      const snapRes = runCli(["--use-snapshot", "--json"], tmpDir);
      expect(snapRes.status).toBe(0);
      const snapJson = JSON.parse(snapRes.stdout);
      expect(snapJson.success).toBe(true);
      expect(snapJson.syncMode).toBe("snapshot");
      expect(realFs.readFileSync(cachePath, "utf-8")).toBe(cacheBefore);
    });

    it("CLI --auth-token override does not bypass explicit config version pin", () => {
      const specPath = path.join(tmpDir, "spec.json");
      realFs.writeFileSync(
        specPath,
        JSON.stringify(makeSpec("Pinned", "2.0.0", "/items", "listItems"), null, 2)
      );
      realFs.writeFileSync(
        path.join(tmpDir, "openapi.sync.json"),
        JSON.stringify(
          {
            folder: "./src/api",
            api: {
              items: {
                url: "./spec.json",
                version: "1.0.0",
              },
            },
          },
          null,
          2
        )
      );

      const valRes = runCli(
        ["validate", "--auth-type", "bearer", "--auth-token", "dummy-token", "--json"],
        tmpDir
      );
      expect(valRes.status).toBe(1);
      const valJson = JSON.parse(valRes.stdout);
      expect(valJson.valid).toBe(false);
      expect(valJson.apis.items.code).toBe("SPEC_PIN_MISMATCH");
    });

    it("MCP openapi_sync_read_config uses the exact same .js > .ts > .json precedence as CLI", async () => {
      realFs.writeFileSync(
        path.join(tmpDir, "openapi.sync.js"),
        'module.exports = { folder: "./js-out", api: { a: "./a.json" } };\n'
      );
      realFs.writeFileSync(
        path.join(tmpDir, "openapi.sync.ts"),
        'export default { folder: "./ts-out", api: { a: "./a.json" } };\n'
      );

      const child = spawn(process.execPath, [mcpPath], {
        cwd: tmpDir,
        stdio: ["pipe", "pipe", "pipe"],
      });

      const response = await new Promise<any>((resolve, reject) => {
        let buffer = "";
        const timer = setTimeout(() => {
          child.kill();
          reject(new Error("MCP stdio timeout"));
        }, 15000);

        child.stdout.on("data", (chunk: Buffer) => {
          buffer += chunk.toString("utf-8");
          const lines = buffer.split("\n");
          buffer = lines.pop() || "";
          for (const line of lines) {
            if (!line.trim()) continue;
            try {
              const msg = JSON.parse(line);
              if (msg.id === 1) {
                child.stdin.write(
                  JSON.stringify({
                    jsonrpc: "2.0",
                    id: 2,
                    method: "tools/call",
                    params: { name: "openapi_sync_read_config", arguments: {} },
                  }) + "\n"
                );
              } else if (msg.id === 2) {
                clearTimeout(timer);
                child.kill();
                resolve(msg);
              }
            } catch (_) {}
          }
        });

        child.stdin.write(
          JSON.stringify({
            jsonrpc: "2.0",
            id: 1,
            method: "initialize",
            params: {
              protocolVersion: "2024-11-05",
              capabilities: {},
              clientInfo: { name: "state-machine-test", version: "1.0.0" },
            },
          }) + "\n"
        );
      });

      const payload = JSON.parse(response.result.content[0].text);
      expect(payload.found).toBe(true);
      expect(payload.file).toBe("openapi.sync.js");
    });

    it("MCP openapi_sync_validate uses gate-aware isError (false on plain inspect, true on frozen/failOnBreaking failure)", async () => {
      const specPath = path.join(tmpDir, "spec.json");
      realFs.writeFileSync(
        specPath,
        JSON.stringify(makeSpec("Items", "1.0.0", "/items", "listItems"), null, 2)
      );
      realFs.writeFileSync(
        path.join(tmpDir, "openapi.sync.json"),
        JSON.stringify({ folder: "./src/api", api: { items: "./spec.json" } }, null, 2)
      );

      // Sync v1.0.0 to record lockfile + snapshot, then mutate spec to breaking v2.0.0
      expect(runCli(["--json"], tmpDir).status).toBe(0);
      realFs.writeFileSync(
        specPath,
        JSON.stringify(makeSpec("Items", "2.0.0", "/v2/items", "listItemsV2"), null, 2)
      );

      // Also write an invalid explicit pin in config? Actually let's test BOTH:
      // id=2: plain validate on missing spec via apiFile -> valid: false, isError unset
      // id=3: frozen validate on drifted spec -> valid: false, isError: true
      const child = spawn(process.execPath, [mcpPath], {
        cwd: tmpDir,
        stdio: ["pipe", "pipe", "pipe"],
      });

      const responses = await new Promise<Record<number, any>>((resolve, reject) => {
        let buffer = "";
        const out: Record<number, any> = {};
        const timer = setTimeout(() => {
          child.kill();
          reject(new Error("MCP stdio timeout"));
        }, 15000);

        child.stdout.on("data", (chunk: Buffer) => {
          buffer += chunk.toString("utf-8");
          const lines = buffer.split("\n");
          buffer = lines.pop() || "";
          for (const line of lines) {
            if (!line.trim()) continue;
            try {
              const msg = JSON.parse(line);
              if (msg.id === 1) {
                child.stdin.write(
                  JSON.stringify({
                    jsonrpc: "2.0",
                    id: 2,
                    method: "tools/call",
                    params: {
                      name: "openapi_sync_validate",
                      arguments: { apiFile: "./does-not-exist.json", apiName: "missing" },
                    },
                  }) + "\n"
                );
                child.stdin.write(
                  JSON.stringify({
                    jsonrpc: "2.0",
                    id: 3,
                    method: "tools/call",
                    params: {
                      name: "openapi_sync_validate",
                      arguments: { frozen: true, failOnBreaking: true },
                    },
                  }) + "\n"
                );
              } else if (msg.id === 2 || msg.id === 3) {
                out[msg.id] = msg;
                if (out[2] && out[3]) {
                  clearTimeout(timer);
                  child.kill();
                  resolve(out);
                }
              }
            } catch (_) {}
          }
        });

        child.stdin.write(
          JSON.stringify({
            jsonrpc: "2.0",
            id: 1,
            method: "initialize",
            params: {
              protocolVersion: "2024-11-05",
              capabilities: {},
              clientInfo: { name: "validate-gate-test", version: "1.0.0" },
            },
          }) + "\n"
        );
      });

      const plainPayload = JSON.parse(responses[2].result.content[0].text);
      expect(plainPayload.valid).toBe(false);
      expect(responses[2].result.isError).toBeUndefined();

      const gatedPayload = JSON.parse(responses[3].result.content[0].text);
      expect(gatedPayload.valid).toBe(false);
      expect(gatedPayload.apis.items.code).toBe("SPEC_PIN_MISMATCH");
      expect(gatedPayload.apis.items.breakingChanges).toBeGreaterThanOrEqual(1);
      expect(responses[3].result.isError).toBe(true);
    });
  });
});
