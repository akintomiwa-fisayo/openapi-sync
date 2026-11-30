import { execSync, spawn, spawnSync } from "child_process";
import path from "path";
import os from "os";
import {
  canonicalizeSpec,
  computeSpecHash,
  loadLockFile,
  loadSpecSnapshot,
  recordSpecLockAndSnapshot,
  verifySpecPinAndLock,
} from "../Openapi-sync/lock";
import { diffOpenApiSpecs, DiffSpecs } from "../Openapi-sync/diff";
import { SpecLockNotFoundError, SpecPinMismatchError } from "../errors";

const realFs = jest.requireActual("fs") as typeof import("fs");

const rootDir = path.resolve(__dirname, "..");
const cliPath = path.join(rootDir, "bin/cli.js");
const mcpPath = path.join(rootDir, "bin/mcp.js");

const baseSpec = {
  openapi: "3.0.0",
  info: { title: "Orders API", version: "1.0.0" },
  servers: [{ url: "https://api.example.com/v1" }],
  paths: {
    "/orders": {
      get: {
        operationId: "listOrders",
        tags: ["orders"],
        parameters: [
          {
            name: "status",
            in: "query",
            required: false,
            schema: { type: "string", maxLength: 50 },
          },
        ],
        responses: {
          "200": {
            description: "OK",
            content: {
              "application/json": {
                schema: {
                  type: "array",
                  items: { $ref: "#/components/schemas/Order" },
                },
              },
            },
          },
        },
      },
      post: {
        operationId: "createOrder",
        tags: ["orders"],
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: { $ref: "#/components/schemas/CreateOrderDTO" },
            },
          },
        },
        responses: {
          "201": {
            description: "Created",
            content: {
              "application/json": {
                schema: { $ref: "#/components/schemas/Order" },
              },
            },
          },
        },
      },
    },
    "/orders/{orderId}": {
      get: {
        operationId: "getOrderById",
        tags: ["orders"],
        parameters: [
          {
            name: "orderId",
            in: "path",
            required: true,
            schema: { type: "string" },
          },
        ],
        responses: {
          "200": {
            description: "OK",
            content: {
              "application/json": {
                schema: { $ref: "#/components/schemas/Order" },
              },
            },
          },
        },
      },
    },
  },
  components: {
    schemas: {
      Order: {
        type: "object",
        required: ["id", "total", "status"],
        properties: {
          id: { type: "string" },
          total: { type: "number" },
          status: { type: "string", enum: ["pending", "paid"] },
          parent: { $ref: "#/components/schemas/Order" },
        },
      },
      CreateOrderDTO: {
        type: "object",
        required: ["item"],
        properties: {
          item: { type: "string", minLength: 2, maxLength: 100 },
          note: { type: "string" },
        },
      },
    },
  },
};

function runCli(args: string[], cwd: string) {
  return spawnSync(process.execPath, [cliPath, ...args], {
    cwd,
    encoding: "utf-8",
    maxBuffer: 1024 * 1024 * 10,
  });
}

describe("Spec Lockfile, Pinning (--frozen / --use-snapshot), & Breaking-Change Diff", () => {
  beforeAll(() => {
    execSync("npm run build", { cwd: rootDir, stdio: "pipe" });
  });

  describe("Canonical Hashing & Lockfile Verification", () => {
    it("computes identical SHA-256 regardless of object key order", () => {
      const specA = {
        openapi: "3.0.0",
        info: { title: "A", version: "1.0.0" },
        paths: { "/x": { get: { responses: { "200": { description: "ok" } } } } },
      };
      const specB = {
        paths: { "/x": { get: { responses: { "200": { description: "ok" } } } } },
        info: { version: "1.0.0", title: "A" },
        openapi: "3.0.0",
      };

      expect(canonicalizeSpec(specA)).toEqual(canonicalizeSpec(specB));
      expect(computeSpecHash(specA)).toBe(computeSpecHash(specB));
    });

    it("throws SpecLockNotFoundError in frozen mode when no lock entry exists", () => {
      const tmpDir = realFs.mkdtempSync(path.join(os.tmpdir(), "openapi-sync-lock-"));
      try {
        expect(() =>
          verifySpecPinAndLock({
            apiName: "orders",
            spec: baseSpec as any,
            apiSource: "https://api.example.com/openapi.json",
            frozen: true,
            cwd: tmpDir,
          })
        ).toThrow(SpecLockNotFoundError);
      } finally {
        realFs.rmSync(tmpDir, { recursive: true, force: true });
      }
    });

    it("enforces explicit config version and sha256 pins even when not frozen", () => {
      const tmpDir = realFs.mkdtempSync(path.join(os.tmpdir(), "openapi-sync-pin-"));
      try {
        expect(() =>
          verifySpecPinAndLock({
            apiName: "orders",
            spec: baseSpec as any,
            apiSource: {
              url: "https://api.example.com/openapi.json",
              version: "2.0.0",
            },
            frozen: false,
            cwd: tmpDir,
          })
        ).toThrow(SpecPinMismatchError);

        expect(() =>
          verifySpecPinAndLock({
            apiName: "orders",
            spec: baseSpec as any,
            apiSource: {
              url: "https://api.example.com/openapi.json",
              sha256: "0000deadbeef",
            },
            frozen: false,
            cwd: tmpDir,
          })
        ).toThrow(SpecPinMismatchError);
      } finally {
        realFs.rmSync(tmpDir, { recursive: true, force: true });
      }
    });
  });

  describe("diffOpenApiSpecs Breaking vs Non-Breaking Classification", () => {
    it("reports identical when specs match even with different key ordering", () => {
      const reordered = JSON.parse(JSON.stringify(baseSpec));
      reordered.info = { version: "1.0.0", title: "Orders API" };

      const diff = diffOpenApiSpecs(baseSpec, reordered);
      expect(diff.identical).toBe(true);
      expect(diff.breakingCount).toBe(0);
      expect(diff.nonBreakingCount).toBe(0);
      expect(diff.changes).toEqual([]);
    });

    it("classifies additive non-breaking changes accurately", () => {
      const nonBreakingSpec = JSON.parse(JSON.stringify(baseSpec));
      nonBreakingSpec.info.version = "1.1.0";
      // Add new endpoint
      nonBreakingSpec.paths["/health"] = {
        get: {
          operationId: "getHealth",
          responses: { "200": { description: "OK" } },
        },
      };
      // Add optional query param
      nonBreakingSpec.paths["/orders"].get.parameters.push({
        name: "limit",
        in: "query",
        required: false,
        schema: { type: "integer" },
      });
      // Add optional response property and even required response property
      nonBreakingSpec.components.schemas.Order.properties.createdAt = { type: "string" };
      nonBreakingSpec.components.schemas.Order.required.push("createdAt");
      // Add optional request property
      nonBreakingSpec.components.schemas.CreateOrderDTO.properties.coupon = { type: "string" };
      // Relax request maxLength
      nonBreakingSpec.components.schemas.CreateOrderDTO.properties.item.maxLength = 200;

      const diff = diffOpenApiSpecs(baseSpec, nonBreakingSpec);
      expect(diff.identical).toBe(false);
      expect(diff.breakingCount).toBe(0);
      expect(diff.nonBreakingCount).toBeGreaterThanOrEqual(4);
      expect(diff.changes.some((c) => c.code === "ENDPOINT_ADDED")).toBe(true);
      expect(diff.changes.some((c) => c.code === "OPTIONAL_PARAM_ADDED")).toBe(true);
      expect(diff.changes.some((c) => c.code === "OPTIONAL_PROPERTY_ADDED")).toBe(true);
      expect(diff.changes.some((c) => c.code === "CONSTRAINT_RELAXED")).toBe(true);
    });

    it("flags breaking contract changes across endpoints, params, DTOs, responses, nullability, and Zod constraints", () => {
      const breakingSpec = JSON.parse(JSON.stringify(baseSpec));
      breakingSpec.info.version = "2.0.0";
      // 1. Server URL changed
      breakingSpec.servers[0].url = "https://api.example.com/v2";
      // 2. Endpoint removed
      delete breakingSpec.paths["/orders/{orderId}"];
      // 3. OperationId renamed
      breakingSpec.paths["/orders"].get.operationId = "fetchAllOrders";
      // 4. Query param became required + tightened maxLength
      breakingSpec.paths["/orders"].get.parameters[0].required = true;
      breakingSpec.paths["/orders"].get.parameters[0].schema.maxLength = 20;
      // 5. Required query param added
      breakingSpec.paths["/orders"].get.parameters.push({
        name: "tenantId",
        in: "query",
        required: true,
        schema: { type: "string" },
      });
      // 6. Request DTO: new required property, tightened minLength, existing optional made required
      breakingSpec.components.schemas.CreateOrderDTO.properties.quantity = { type: "integer" };
      breakingSpec.components.schemas.CreateOrderDTO.required.push("quantity", "note");
      breakingSpec.components.schemas.CreateOrderDTO.properties.item.minLength = 5;
      // 7. Response: property removed, property made optional, type changed, nullable added, enum value added
      delete breakingSpec.components.schemas.Order.properties.total;
      breakingSpec.components.schemas.Order.required = ["id"];
      breakingSpec.components.schemas.Order.properties.id.type = "integer";
      breakingSpec.components.schemas.Order.properties.status.nullable = true;
      breakingSpec.components.schemas.Order.properties.status.enum.push("cancelled");

      const diff = diffOpenApiSpecs(baseSpec, breakingSpec);
      expect(diff.identical).toBe(false);
      expect(diff.breakingCount).toBeGreaterThanOrEqual(10);

      const codes = new Set(
        diff.changes.filter((c) => c.severity === "breaking").map((c) => c.code)
      );
      expect(codes.has("SERVER_URL_CHANGED")).toBe(true);
      expect(codes.has("ENDPOINT_REMOVED")).toBe(true);
      expect(codes.has("OPERATION_ID_CHANGED")).toBe(true);
      expect(codes.has("PARAM_MADE_REQUIRED")).toBe(true);
      expect(codes.has("REQUIRED_PARAM_ADDED")).toBe(true);
      expect(codes.has("REQUIRED_PROPERTY_ADDED")).toBe(true);
      expect(codes.has("PROPERTY_MADE_REQUIRED")).toBe(true);
      expect(codes.has("CONSTRAINT_TIGHTENED")).toBe(true);
      expect(codes.has("PROPERTY_REMOVED")).toBe(true);
      expect(codes.has("PROPERTY_MADE_OPTIONAL")).toBe(true);
      expect(codes.has("TYPE_CHANGED")).toBe(true);
      expect(codes.has("RESPONSE_BECAME_NULLABLE")).toBe(true);
      expect(codes.has("ENUM_VALUE_ADDED")).toBe(true);
    });
  });

  describe("CLI End-to-End: Lockfile, --frozen, --use-snapshot, validate, diff, doctor", () => {
    let tmpDir: string;
    let specPath: string;

    beforeEach(() => {
      tmpDir = realFs.mkdtempSync(path.join(os.tmpdir(), "openapi-sync-e2e-lock-"));
      specPath = path.join(tmpDir, "spec.json");
      realFs.writeFileSync(specPath, JSON.stringify(baseSpec, null, 2));
      realFs.writeFileSync(
        path.join(tmpDir, "openapi.sync.json"),
        JSON.stringify(
          {
            folder: "./src/api",
            preset: "fetch-zod",
            api: { orders: "./spec.json" },
          },
          null,
          2
        )
      );
    });

    afterEach(() => {
      realFs.rmSync(tmpDir, { recursive: true, force: true });
    });

    it("sync creates .openapi-sync/lock.json & snapshot; --frozen succeeds when unchanged and fails when spec drifts without modifying files", () => {
      // 1. Initial sync writes generated files + lockfile + snapshot
      const syncRes = runCli(["--json"], tmpDir);
      expect(syncRes.status).toBe(0);
      const syncPayload = JSON.parse(syncRes.stdout);
      expect(syncPayload.success).toBe(true);

      const lockPath = path.join(tmpDir, ".openapi-sync", "lock.json");
      const snapPath = path.join(tmpDir, ".openapi-sync", "snapshots", "orders.json");
      expect(realFs.existsSync(lockPath)).toBe(true);
      expect(realFs.existsSync(snapPath)).toBe(true);

      const lock = JSON.parse(realFs.readFileSync(lockPath, "utf-8"));
      expect(lock.lockfileVersion).toBe(1);
      expect(lock.apis.orders.specVersion).toBe("1.0.0");
      expect(lock.apis.orders.sha256).toBe(computeSpecHash(baseSpec));
      expect(lock.apis.orders.snapshotPath).toBe(".openapi-sync/snapshots/orders.json");

      // 2. validate --frozen and sync --frozen pass when unchanged
      const valPass = runCli(["validate", "--frozen", "--json"], tmpDir);
      expect(valPass.status).toBe(0);
      const valPassJson = JSON.parse(valPass.stdout);
      expect(valPassJson.valid).toBe(true);
      expect(valPassJson.apis.orders.lockStatus).toBe("matched");

      const frozenPass = runCli(["--frozen", "--json"], tmpDir);
      expect(frozenPass.status).toBe(0);

      // 3. Mutate the upstream spec with a breaking change
      const typesPath = path.join(tmpDir, "src", "api", "orders", "types", "shared.ts");
      const typesBeforeDrift = realFs.readFileSync(typesPath, "utf-8");

      const driftedSpec = JSON.parse(JSON.stringify(baseSpec));
      driftedSpec.info.version = "2.0.0";
      delete driftedSpec.paths["/orders/{orderId}"];
      realFs.writeFileSync(specPath, JSON.stringify(driftedSpec, null, 2));

      // 4. --frozen sync & generate-client --frozen & validate --frozen MUST fail and NOT touch files
      const frozenFail = runCli(["--frozen", "--json"], tmpDir);
      expect(frozenFail.status).toBe(1);
      const frozenFailJson = JSON.parse(frozenFail.stdout);
      expect(frozenFailJson.success).toBe(false);
      expect(frozenFailJson.errors[0]).toContain("SPEC_PIN_MISMATCH");

      // Generated types & lockfile must remain untouched
      expect(realFs.readFileSync(typesPath, "utf-8")).toBe(typesBeforeDrift);
      const lockAfterFail = JSON.parse(realFs.readFileSync(lockPath, "utf-8"));
      expect(lockAfterFail.apis.orders.specVersion).toBe("1.0.0");

      const clientFrozenFail = runCli(
        ["generate-client", "--type", "fetch", "--frozen", "--json"],
        tmpDir
      );
      expect(clientFrozenFail.status).toBe(1);
      expect(JSON.parse(clientFrozenFail.stdout).errors[0]).toContain("SPEC_PIN_MISMATCH");

      const valFrozenFail = runCli(["validate", "--frozen", "--json"], tmpDir);
      expect(valFrozenFail.status).toBe(1);
      const valFailJson = JSON.parse(valFrozenFail.stdout);
      expect(valFailJson.valid).toBe(false);
      expect(valFailJson.apis.orders.code).toBe("SPEC_PIN_MISMATCH");
      expect(valFailJson.apis.orders.lockStatus).toBe("drifted");
      expect(valFailJson.apis.orders.error).not.toContain("Recovery:");
      expect(valFailJson.apis.orders.recovery).toContain("openapi-sync diff");

      const valFrozenBreaking = runCli(
        ["validate", "--frozen", "--fail-on-breaking", "--json"],
        tmpDir
      );
      expect(valFrozenBreaking.status).toBe(1);
      const valFrozenBreakingJson = JSON.parse(valFrozenBreaking.stdout);
      expect(valFrozenBreakingJson.apis.orders.code).toBe("SPEC_PIN_MISMATCH");
      expect(valFrozenBreakingJson.apis.orders.breakingChanges).toBeGreaterThanOrEqual(1);
      expect(valFrozenBreakingJson.apis.orders.error).not.toContain("Recovery:");

      // 5. diff --fail-on-breaking detects the removed endpoint and exits 1
      const diffRes = runCli(["diff", "--fail-on-breaking", "--json"], tmpDir);
      expect(diffRes.status).toBe(1);
      const diffJson = JSON.parse(diffRes.stdout);
      expect(diffJson.success).toBe(false);
      expect(diffJson.hasBreakingChanges).toBe(true);
      expect(diffJson.totalBreaking).toBeGreaterThanOrEqual(1);
      expect(
        diffJson.apis.orders.changes.some((c: any) => c.code === "ENDPOINT_REMOVED")
      ).toBe(true);

      // 6. --use-snapshot still builds deterministically from the committed v1.0.0 snapshot even if spec.json was deleted or drifted
      realFs.unlinkSync(specPath);
      const snapSyncRes = runCli(["--use-snapshot", "--json"], tmpDir);
      expect(snapSyncRes.status).toBe(0);
      expect(JSON.parse(snapSyncRes.stdout).success).toBe(true);
      expect(realFs.readFileSync(typesPath, "utf-8")).toBe(typesBeforeDrift);
    });

    it("diff --from --to works standalone without a config file", () => {
      const emptyDir = realFs.mkdtempSync(path.join(os.tmpdir(), "openapi-sync-diff-standalone-"));
      try {
        const oldPath = path.join(emptyDir, "old.json");
        const newPath = path.join(emptyDir, "new.json");
        realFs.writeFileSync(oldPath, JSON.stringify(baseSpec, null, 2));

        const nonBreaking = JSON.parse(JSON.stringify(baseSpec));
        nonBreaking.paths["/ping"] = {
          get: { operationId: "ping", responses: { "200": { description: "pong" } } },
        };
        realFs.writeFileSync(newPath, JSON.stringify(nonBreaking, null, 2));

        const okRes = runCli(
          ["diff", "--from", oldPath, "--to", newPath, "--fail-on-breaking", "--json"],
          emptyDir
        );
        expect(okRes.status).toBe(0);
        const okJson = JSON.parse(okRes.stdout);
        expect(okJson.success).toBe(true);
        expect(okJson.hasBreakingChanges).toBe(false);
        expect(okJson.totalNonBreaking).toBe(1);
      } finally {
        realFs.rmSync(emptyDir, { recursive: true, force: true });
      }
    });

    it("doctor reports spec-lock status pass when matched and warn when drifted", () => {
      runCli(["--json"], tmpDir);

      const docOk = runCli(["doctor", "--json"], tmpDir);
      expect(docOk.status).toBe(0);
      const docOkJson = JSON.parse(docOk.stdout);
      const lockCheckOk = docOkJson.checks.find((c: any) => c.id === "spec-lock");
      expect(lockCheckOk).toBeDefined();
      expect(lockCheckOk.status).toBe("pass");

      // Drift spec
      const drifted = JSON.parse(JSON.stringify(baseSpec));
      drifted.info.version = "1.0.1";
      realFs.writeFileSync(specPath, JSON.stringify(drifted, null, 2));

      const docWarn = runCli(["doctor", "--json"], tmpDir);
      expect(docWarn.status).toBe(0);
      const docWarnJson = JSON.parse(docWarn.stdout);
      const lockCheckWarn = docWarnJson.checks.find((c: any) => c.id === "spec-lock");
      expect(lockCheckWarn).toBeDefined();
      expect(lockCheckWarn.status).toBe("warn");
    });
  });

  describe("MCP Tool Parity: openapi_sync_diff and frozen/useSnapshot schemas", () => {
    it("MCP server exposes openapi_sync_diff and frozen/useSnapshot options over stdio", (done) => {
      const proc = spawn(process.execPath, [mcpPath], {
        cwd: rootDir,
        stdio: ["pipe", "pipe", "pipe"],
      });

      let buffer = "";
      proc.stdout.on("data", (chunk) => {
        buffer += chunk.toString();
        for (const line of buffer.split("\n")) {
          if (!line.trim()) continue;
          try {
            const msg = JSON.parse(line.trim());
            if (msg.id === 2 && msg.result?.tools) {
              const tools = msg.result.tools;
              const diffTool = tools.find((t: any) => t.name === "openapi_sync_diff");
              expect(diffTool).toBeDefined();
              expect(diffTool.inputSchema.properties.from).toBeDefined();
              expect(diffTool.inputSchema.properties.to).toBeDefined();
              expect(diffTool.inputSchema.properties.failOnBreaking).toBeDefined();

              const valTool = tools.find((t: any) => t.name === "openapi_sync_validate");
              expect(valTool.inputSchema.properties.frozen).toBeDefined();
              expect(valTool.inputSchema.properties.useSnapshot).toBeDefined();
              expect(valTool.inputSchema.properties.failOnBreaking).toBeDefined();

              const syncTool = tools.find((t: any) => t.name === "openapi_sync_sync");
              expect(syncTool.inputSchema.properties.frozen).toBeDefined();
              expect(syncTool.inputSchema.properties.useSnapshot).toBeDefined();

              const genTool = tools.find((t: any) => t.name === "openapi_sync_generate_client");
              expect(genTool.inputSchema.properties.frozen).toBeDefined();
              expect(genTool.inputSchema.properties.useSnapshot).toBeDefined();

              proc.kill();
              done();
            }
          } catch (_) {}
        }
      });

      const initReq =
        JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "initialize",
          params: {
            protocolVersion: "2024-11-05",
            capabilities: {},
            clientInfo: { name: "test", version: "1.0.0" },
          },
        }) + "\n";
      const initializedNotif =
        JSON.stringify({
          jsonrpc: "2.0",
          method: "notifications/initialized",
        }) + "\n";
      const listReq =
        JSON.stringify({
          jsonrpc: "2.0",
          id: 2,
          method: "tools/list",
          params: {},
        }) + "\n";

      proc.stdin.write(initReq + initializedNotif + listReq);
    });
  });
});
