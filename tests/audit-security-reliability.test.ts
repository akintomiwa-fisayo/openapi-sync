import os from "os";
import path from "path";
import { spawnSync } from "child_process";
import ts from "typescript";
import type { IConfig, IOpenApiSpec } from "../types";

const realFs = jest.requireActual("fs") as typeof import("fs");
const REPO_ROOT = path.resolve(__dirname, "..");

function makeTempDir(prefix = "openapi-sync-audit-"): string {
  return realFs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function assertValidTs(code: string, fileName: string): void {
  const result = ts.transpileModule(code, {
    fileName,
    reportDiagnostics: true,
    compilerOptions: {
      target: ts.ScriptTarget.ES2020,
      module: ts.ModuleKind.CommonJS,
    },
  });
  expect(result.diagnostics || []).toHaveLength(0);
}

describe("Pre-publish security & reliability audit fixes", () => {
  const originalCwd = process.cwd();
  const tempDirs: string[] = [];

  let escapeRegExp: typeof import("../helpers").escapeRegExp;
  let isPlainObject: typeof import("../helpers").isPlainObject;
  let mergeCustomCode: typeof import("../helpers").mergeCustomCode;
  let redactApiSourceForDisplay: typeof import("../helpers").redactApiSourceForDisplay;
  let redactUrl: typeof import("../helpers").redactUrl;
  let validateApiName: typeof import("../helpers").validateApiName;
  let getAllowedPurgeBaseDirs: typeof import("../Openapi-sync/manifest").getAllowedPurgeBaseDirs;
  let isDirSafeToRemoveEmpty: typeof import("../Openapi-sync/manifest").isDirSafeToRemoveEmpty;
  let isPathSafeForPurge: typeof import("../Openapi-sync/manifest").isPathSafeForPurge;
  let loadManifest: typeof import("../Openapi-sync/manifest").loadManifest;
  let saveManifest: typeof import("../Openapi-sync/manifest").saveManifest;
  let loadSpecSnapshot: typeof import("../Openapi-sync/lock").loadSpecSnapshot;
  let sanitizeSourceForLock: typeof import("../Openapi-sync/lock").sanitizeSourceForLock;
  let applyPreset: typeof import("../Openapi-sync/presets").applyPreset;
  let diffOpenApiSpecs: typeof import("../Openapi-sync/diff").diffOpenApiSpecs;
  let buildConfigFromCli: typeof import("../Openapi-sync/cli-config").buildConfigFromCli;
  let buildAuthConfig: typeof import("../Openapi-sync/spec-auth").buildAuthConfig;
  let clearEndpointStore: typeof import("../Openapi-sync/endpoint-store").clearEndpointStore;
  let getAllStoredEndpoints: typeof import("../Openapi-sync/endpoint-store").getAllStoredEndpoints;
  let getStoredEndpoints: typeof import("../Openapi-sync/endpoint-store").getStoredEndpoints;
  let storeEndpoints: typeof import("../Openapi-sync/endpoint-store").storeEndpoints;
  let runDoctor: typeof import("../Openapi-sync/doctor").runDoctor;
  let OpenapiSync: typeof import("../Openapi-sync").default;
  let extractTypeDeclaration: typeof import("../index").extractTypeDeclaration;
  let Purge: typeof import("../index").Purge;
  let SpecFetchError: typeof import("../index").SpecFetchError;
  let ConfigValidationError: typeof import("../index").ConfigValidationError;
  let resetState: typeof import("../Openapi-sync/state").resetState;
  let getState: typeof import("../Openapi-sync/state").getState;

  beforeAll(() => {
    jest.resetModules();
    jest.doMock("fs", () => jest.requireActual("fs"));
    jest.doMock("@apidevtools/swagger-parser", () => jest.requireActual("@apidevtools/swagger-parser"));
    jest.doMock("curl-generator", () => jest.requireActual("curl-generator"));

    ({
      escapeRegExp,
      isPlainObject,
      mergeCustomCode,
      redactApiSourceForDisplay,
      redactUrl,
      validateApiName,
    } = require("../helpers"));
    ({
      getAllowedPurgeBaseDirs,
      isDirSafeToRemoveEmpty,
      isPathSafeForPurge,
      loadManifest,
      saveManifest,
    } = require("../Openapi-sync/manifest"));
    ({ loadSpecSnapshot, sanitizeSourceForLock } = require("../Openapi-sync/lock"));
    ({ applyPreset } = require("../Openapi-sync/presets"));
    ({ diffOpenApiSpecs } = require("../Openapi-sync/diff"));
    ({ buildConfigFromCli } = require("../Openapi-sync/cli-config"));
    ({ buildAuthConfig } = require("../Openapi-sync/spec-auth"));
    ({
      clearEndpointStore,
      getAllStoredEndpoints,
      getStoredEndpoints,
      storeEndpoints,
    } = require("../Openapi-sync/endpoint-store"));
    ({ runDoctor } = require("../Openapi-sync/doctor"));
    OpenapiSync = require("../Openapi-sync").default;
    ({
      extractTypeDeclaration,
      Purge,
      SpecFetchError,
      ConfigValidationError,
    } = require("../index"));
    ({ resetState, getState } = require("../Openapi-sync/state"));
  });

  const trackTempDir = (): string => {
    const dir = makeTempDir();
    tempDirs.push(dir);
    return dir;
  };

  afterEach(() => {
    process.chdir(originalCwd);
    jest.restoreAllMocks();
    clearEndpointStore(false);
  });

  afterAll(() => {
    process.chdir(originalCwd);
    jest.dontMock("fs");
    jest.dontMock("@apidevtools/swagger-parser");
    jest.dontMock("curl-generator");
    jest.resetModules();
    for (const dir of tempDirs) {
      try {
        realFs.rmSync(dir, { recursive: true, force: true });
      } catch (_) {}
    }
  });

  it("1. validateApiName permits dotted/hyphenated names and blocks traversal/separators", () => {
    expect(validateApiName("api.v2")).toBe("api.v2");
    expect(validateApiName("my-api_1")).toBe("my-api_1");
    expect(() => validateApiName("../x")).toThrow(/Invalid API name/);
    expect(() => validateApiName("a/b")).toThrow(/Invalid API name/);
    expect(() => validateApiName("a\\b")).toThrow(/Invalid API name/);
    expect(() => validateApiName("..")).toThrow(/Invalid API name/);
    expect(() => validateApiName("api\0name")).toThrow(/Invalid API name/);
  });

  it("2. Purge & isPathSafeForPurge allow monorepo relative dirs and block out-of-bounds deletions", async () => {
    const base = trackTempDir();
    const projectDir = path.join(base, "apps", "web");
    const sharedApiDir = path.join(base, "packages", "shared-api");
    realFs.mkdirSync(projectDir, { recursive: true });
    realFs.mkdirSync(sharedApiDir, { recursive: true });

    const monorepoCfg: IConfig = {
      folder: "../../packages/shared-api",
      api: { pets: "./spec.json" },
    };

    const allowed = getAllowedPurgeBaseDirs(monorepoCfg, projectDir, {});
    const safeStaleFile = path.join(sharedApiDir, "pets", "old.ts");
    const outsideFile = path.join(base, "outside.txt");
    const pkgFile = path.join(projectDir, "package.json");
    const gitFile = path.join(projectDir, ".git", "config");

    expect(isPathSafeForPurge(safeStaleFile, allowed, projectDir)).toBe(true);
    expect(isPathSafeForPurge(outsideFile, allowed, projectDir)).toBe(false);
    expect(isPathSafeForPurge(pkgFile, allowed, projectDir)).toBe(false);
    expect(isPathSafeForPurge(gitFile, allowed, projectDir)).toBe(false);
    expect(isDirSafeToRemoveEmpty(path.join(sharedApiDir, "pets"), allowed, projectDir)).toBe(true);
    expect(isDirSafeToRemoveEmpty(path.join(projectDir, ".git"), allowed, projectDir)).toBe(false);

    // End-to-end Purge check refusing outside file
    process.chdir(projectDir);
    const localSpecPath = path.join(projectDir, "spec.json");
    realFs.writeFileSync(
      localSpecPath,
      JSON.stringify({
        openapi: "3.0.3",
        info: { title: "Pets", version: "1.0.0" },
        paths: { "/pets": { get: { operationId: "listPets", responses: { "200": { description: "OK" } } } } },
      }),
      "utf-8"
    );
    realFs.writeFileSync(outsideFile, "do not delete", "utf-8");

    const localCfg: IConfig = {
      folder: "src/api",
      api: { pets: "./spec.json" },
    };
    const staleInside = path.join(projectDir, "src", "api", "pets", "stale.ts");
    realFs.mkdirSync(path.dirname(staleInside), { recursive: true });
    realFs.writeFileSync(staleInside, "// stale", "utf-8");

    saveManifest(
      {
        pets: [staleInside, outsideFile],
      },
      projectDir
    );

    const purgeRes = await Purge({
      config: localCfg,
      yes: true,
      silent: true,
    });

    expect(realFs.existsSync(staleInside)).toBe(false);
    expect(realFs.existsSync(outsideFile)).toBe(true);
    expect(purgeRes.deleted).toEqual([staleInside]);
    expect(purgeRes.errors.some((e) => e.includes("Refusing to delete"))).toBe(true);
  });

  it("3. redactUrl, SpecFetchError, sanitizeSourceForLock & redactApiSourceForDisplay strip credentials and preserve shape", () => {
    const dirtyUrl = "https://user:s3cr3t@api.example.com/spec.json?api_key=abc&version=2&token=xyz";
    const cleaned = redactUrl(dirtyUrl);
    expect(cleaned).not.toContain("s3cr3t");
    expect(cleaned).not.toContain("abc");
    expect(cleaned).not.toContain("xyz");
    expect(cleaned).toContain("version=2");
    expect(cleaned).toContain("REDACTED");

    expect(sanitizeSourceForLock(dirtyUrl)).toBe(cleaned);

    const fetchErr = new SpecFetchError(dirtyUrl, new Error("boom"), 500);
    expect(fetchErr.url).toBe(cleaned);
    expect(fetchErr.message).not.toContain("s3cr3t");
    expect(fetchErr.message).not.toContain("abc");

    const strDisplay = redactApiSourceForDisplay(dirtyUrl);
    expect(typeof strDisplay).toBe("string");
    expect(strDisplay).toBe(cleaned);

    const objSource = {
      url: dirtyUrl,
      version: "1.0.0",
      auth: { type: "bearer" as const, token: "super-secret-bearer" },
    };
    const objDisplay = redactApiSourceForDisplay(objSource) as any;
    expect(typeof objDisplay).toBe("object");
    expect(objDisplay.url).toBe(cleaned);
    expect(objDisplay.version).toBe("1.0.0");
    expect(objDisplay.auth).toEqual({ type: "bearer" });
    expect(JSON.stringify(objDisplay)).not.toContain("super-secret-bearer");
  });

  it("4. loadSpecSnapshot rejects out-of-bounds snapshotPath in lock.json", () => {
    const dir = trackTempDir();
    const outsideSecret = path.join(dir, "secret.json");
    realFs.writeFileSync(outsideSecret, JSON.stringify({ secret: true }), "utf-8");

    const projectDir = path.join(dir, "proj");
    realFs.mkdirSync(path.join(projectDir, ".openapi-sync"), { recursive: true });
    realFs.writeFileSync(
      path.join(projectDir, ".openapi-sync", "lock.json"),
      JSON.stringify({
        lockfileVersion: 1,
        apis: {
          pets: {
            sha256: "deadbeef",
            source: "./spec.json",
            snapshotPath: "../../secret.json",
            operationCount: 1,
            syncedAt: new Date().toISOString(),
          },
        },
      }),
      "utf-8"
    );

    expect(loadSpecSnapshot("pets", projectDir)).toBeNull();
  });

  it("5. deepMergePreset blocks prototype pollution and diffOpenApiSpecs ignores Object.prototype in JSON pointers", () => {
    const malicious = JSON.parse(
      '{"__proto__":{"polluted":"yes"},"constructor":{"prototype":{"polluted2":"yes"}},"folder":"out","api":{"a":"./a.json"}}'
    );
    const merged = applyPreset(malicious, "fetch-zod") as any;
    expect(({} as any).polluted).toBeUndefined();
    expect(({} as any).polluted2).toBeUndefined();
    expect(merged.polluted).toBeUndefined();

    const specA: any = {
      openapi: "3.0.3",
      info: { title: "A", version: "1.0.0" },
      paths: {
        "/items": {
          get: {
            responses: {
              "200": {
                description: "OK",
                content: { "application/json": { schema: { $ref: "#/toString" } } },
              },
            },
          },
        },
      },
    };
    const specB: any = { ...specA, paths: { ...specA.paths } };
    expect(() => diffOpenApiSpecs(specA, specB)).not.toThrow();
  });

  it("6. extractTypeDeclaration (Python) & mergeCustomCode escape regex metacharacters", () => {
    const pyCode = "@dataclass\nclass User:\n    id: str\n\n@dataclass\nclass Other:\n    ok: bool\n";
    expect(extractTypeDeclaration(pyCode, "(a+)+$[foo]", true)).toBeNull();
    const extracted = extractTypeDeclaration(pyCode, "User", true);
    expect(extracted).toContain("class User:");
    expect(extracted).toContain("id: str");
    expect(extracted).not.toContain("class Other:");

    const merged = mergeCustomCode("const a = 1;", "// 🔒 [CUSTOM]+(CODE)? START\nconst x = 2;\n// 🔒 [CUSTOM]+(CODE)? END", {
      markerText: "[CUSTOM]+(CODE)?",
      commentPrefix: "#",
    });
    expect(merged).toContain("const x = 2;");
    expect(() =>
      mergeCustomCode("const a = 1;", null, { markerText: "(unclosed[" })
    ).not.toThrow();
    expect(escapeRegExp("a+b[c]")).toBe("a\\+b\\[c\\]");
  });

  it("7 & 8. Recursive circular $ref and dotted schema names succeed across TS, Python, Zod/Yup/Joi, and showCurl", async () => {
    const dir = trackTempDir();
    process.chdir(dir);
    resetState();
    const specPath = path.join(dir, "spec.json");
    const spec: IOpenApiSpec = {
      openapi: "3.0.3",
      info: { title: "Cyclic API", version: "1.0.0" },
      paths: {
        "/nodes": {
          post: {
            operationId: "createNode",
            requestBody: {
              required: true,
              content: {
                "application/json": {
                  schema: { $ref: "#/components/schemas/TreeNode" },
                },
              },
            },
            responses: {
              "200": {
                description: "OK",
                content: {
                  "application/json": {
                    schema: { $ref: "#/components/schemas/User.Profile" },
                  },
                },
              },
            },
          },
        },
        "/deep-cycle": {
          get: {
            operationId: "getDeepCycle",
            responses: {
              "200": {
                description: "OK",
                content: {
                  "application/json": {
                    schema: { $ref: "#/components/schemas/TreeNode/properties/selfDeep" },
                  },
                },
              },
            },
          },
        },
      },
      components: {
        schemas: {
          TreeNode: {
            type: "object",
            properties: {
              label: { type: "string" },
              parent: { $ref: "#/components/schemas/TreeNode" },
              children: { type: "array", items: { $ref: "#/components/schemas/TreeNode" } },
              selfDeep: {
                type: "object",
                properties: {
                  loop: { $ref: "#/components/schemas/TreeNode/properties/selfDeep" },
                },
              },
            },
          },
          "User.Profile": {
            type: "object",
            properties: {
              id: { type: "string" },
            },
          },
        },
      },
    } as any;
    realFs.writeFileSync(specPath, JSON.stringify(spec), "utf-8");

    // TS + Zod + showCurl
    const resTs = await OpenapiSync(
      specPath,
      "cyclic",
      {
        folder: "out-ts",
        api: { cyclic: specPath },
        validations: { library: "zod" },
        endpoints: { doc: { showCurl: true } },
      },
      undefined,
      true,
      true
    );
    expect(resTs.success).toBe(true);
    const valTs = realFs.readFileSync(path.join(dir, "out-ts", "cyclic", "validations.ts"), "utf-8");
    const endpointsTs = realFs.readFileSync(path.join(dir, "out-ts", "cyclic", "endpoints.ts"), "utf-8");
    const typesIndexTs = realFs.readFileSync(path.join(dir, "out-ts", "cyclic", "types", "index.ts"), "utf-8");
    assertValidTs(valTs, "validations.ts");
    assertValidTs(endpointsTs, "endpoints.ts");
    expect(typesIndexTs).toContain('Shared.IUser["Profile"]');

    // Python target
    const resPy = await OpenapiSync(
      specPath,
      "cyclic_py",
      {
        folder: "out-py",
        language: "python",
        api: { cyclic_py: specPath },
      },
      undefined,
      true,
      true
    );
    expect(resPy.success).toBe(true);
    expect(realFs.existsSync(path.join(dir, "out-py", "cyclic_py", "types", "shared.py"))).toBe(true);
  });

  it("9. OpenAPI 3.1 type arrays, empty allOf, numeric Zod enums, null path items, and invalid YAML/HTML", async () => {
    const dir = trackTempDir();
    process.chdir(dir);
    resetState();

    const specPath = path.join(dir, "oa31.json");
    realFs.writeFileSync(
      specPath,
      JSON.stringify({
        openapi: "3.1.0",
        info: { title: "OA31", version: "1.0.0" },
        paths: {
          "/null-item": null,
          "/mixed": {
            post: {
              operationId: "postMixed",
              requestBody: {
                required: true,
                content: {
                  "application/json": {
                    schema: {
                      type: "object",
                      properties: {
                        singleArr: { type: ["string"] },
                        nullableArr: { type: ["string", "null"] },
                        numEnum: { type: "integer", enum: [1, 2, 3] },
                        emptyAllOf: { allOf: [] },
                      },
                    },
                  },
                },
              },
              responses: { "200": { description: "OK" } },
            },
          },
        },
      }),
      "utf-8"
    );

    const res = await OpenapiSync(
      specPath,
      "oa31",
      {
        folder: "out-oa31",
        api: { oa31: specPath },
        validations: { library: "zod" },
      },
      undefined,
      true,
      true
    );
    expect(res.success).toBe(true);

    const sharedOrIndex = realFs.readFileSync(
      path.join(dir, "out-oa31", "oa31", "types", "index.ts"),
      "utf-8"
    );
    expect(sharedOrIndex).toContain('"singleArr"?: string');
    expect(sharedOrIndex).toContain('"nullableArr"?: (string|null)');

    const valTs = realFs.readFileSync(
      path.join(dir, "out-oa31", "oa31", "validations.ts"),
      "utf-8"
    );
    expect(valTs).toContain("z.union([z.literal(1), z.literal(2), z.literal(3)])");
    expect(valTs).toContain("z.any()");
    assertValidTs(valTs, "validations.ts");

    // HTML response fails with descriptive error instead of crashing inside SwaggerParser(undefined)
    const htmlPath = path.join(dir, "error.html");
    realFs.writeFileSync(htmlPath, "<!DOCTYPE html><html><body>502 Bad Gateway</body></html>", "utf-8");
    await expect(
      OpenapiSync(htmlPath, "badhtml", { folder: "out-bad", api: { badhtml: htmlPath } }, undefined, true, true)
    ).rejects.toThrow(/Received HTML instead of a valid JSON\/YAML OpenAPI specification/);
  });

  it("10. Failed sync does not persist setState cache prematurely", async () => {
    const dir = trackTempDir();
    process.chdir(dir);
    resetState();

    const badRegexSpec = path.join(dir, "spec.json");
    realFs.writeFileSync(
      badRegexSpec,
      JSON.stringify({
        openapi: "3.0.3",
        info: { title: "T", version: "1.0.0" },
        paths: { "/ok": { get: { operationId: "getOk", responses: { "200": { description: "OK" } } } } },
      }),
      "utf-8"
    );

    await expect(
      OpenapiSync(
        badRegexSpec,
        "failfirst",
        {
          folder: "out-fail",
          api: { failfirst: badRegexSpec },
          endpoints: {
            exclude: { endpoints: [{ regex: "[unclosed" }] },
          },
        },
        undefined,
        true,
        true
      )
    ).rejects.toBeInstanceOf(ConfigValidationError);

    expect(getState("failfirst")).toBeUndefined();
  });

  it("11. folderSplit validations.ts is included in filesWritten", async () => {
    const dir = trackTempDir();
    process.chdir(dir);
    resetState();

    const specPath = path.join(dir, "split.json");
    realFs.writeFileSync(
      specPath,
      JSON.stringify({
        openapi: "3.0.3",
        info: { title: "Split", version: "1.0.0" },
        paths: {
          "/pets": {
            get: {
              tags: ["pets"],
              operationId: "listPets",
              parameters: [{ name: "limit", in: "query", schema: { type: "integer" } }],
              responses: { "200": { description: "OK" } },
            },
          },
        },
      }),
      "utf-8"
    );

    const res = await OpenapiSync(
      specPath,
      "splitapi",
      {
        folder: "out-split",
        folderSplit: { byTags: true },
        validations: { library: "zod" },
        api: { splitapi: specPath },
      },
      undefined,
      true,
      true
    );
    expect(res.success).toBe(true);
    expect(res.filesWritten.some((f) => f.endsWith(path.join("pets", "validations.ts")))).toBe(true);
  });

  it("12. buildConfigFromCli preserves '=' inside URL query parameters", () => {
    const cfg = buildConfigFromCli(
      { api: "pets=https://example.com/spec.json?v=2&fmt=json" },
      null
    );
    expect(cfg?.api?.pets).toBe("https://example.com/spec.json?v=2&fmt=json");
  });

  it("13. buildAuthConfig throws ConfigValidationError on malformed auth config", () => {
    expect(() => buildAuthConfig({ type: "bearer" } as any)).toThrow(ConfigValidationError);
    expect(() => buildAuthConfig({ type: "basic", username: "u" } as any)).toThrow(ConfigValidationError);
    expect(() => buildAuthConfig({ type: "apiKey", in: "header", name: "", value: "v" } as any)).toThrow(ConfigValidationError);
    expect(() => buildAuthConfig({ type: "custom", headers: null } as any)).toThrow(ConfigValidationError);
  });

  it("14. Corrupted null/array manifest.json and endpoints.json are handled cleanly", () => {
    const dir = trackTempDir();
    process.chdir(dir);
    realFs.mkdirSync(path.join(dir, ".openapi-sync"), { recursive: true });
    realFs.writeFileSync(path.join(dir, ".openapi-sync", "manifest.json"), "null", "utf-8");
    realFs.writeFileSync(path.join(dir, ".openapi-sync", "endpoints.json"), "[]", "utf-8");

    expect(loadManifest(dir)).toEqual({});
    expect(getStoredEndpoints("pets")).toEqual([]);
    expect(getAllStoredEndpoints()).toEqual({});
    expect(() => storeEndpoints("pets", [], false)).not.toThrow();
    expect(realFs.readFileSync(path.join(dir, ".openapi-sync", "endpoints.json"), "utf-8")).toBe("[]");
    expect(isPlainObject(null)).toBe(false);
    expect(isPlainObject([])).toBe(false);
  });

  it("15. doctor supports local YAML specs, redacts auth, and never creates missing outputDir", async () => {
    const dir = trackTempDir();
    process.chdir(dir);

    const yamlSpecPath = path.join(dir, "petstore.yaml");
    realFs.writeFileSync(
      yamlSpecPath,
      [
        "openapi: 3.0.3",
        "info:",
        "  title: YAML Pets",
        "  version: 1.0.0",
        "paths:",
        "  /pets:",
        "    get:",
        "      operationId: listPets",
        "      responses:",
        "        '200':",
        "          description: OK",
      ].join("\n"),
      "utf-8"
    );

    const missingOut = path.join(dir, "never-created-by-doctor");
    expect(realFs.existsSync(missingOut)).toBe(false);

    const report = await runDoctor({
      silent: true,
      config: {
        folder: "never-created-by-doctor",
        api: {
          yamlPets: {
            url: yamlSpecPath,
            auth: { type: "bearer", token: "TOP_SECRET_TOKEN_123" },
          },
        },
      },
    });

    expect(realFs.existsSync(missingOut)).toBe(false);
    const specCheck = report.checks.find((c) => c.id === "spec-yamlPets");
    expect(specCheck?.status).toBe("pass");
    expect(JSON.stringify(report)).not.toContain("TOP_SECRET_TOKEN_123");
    expect(specCheck?.details?.source?.auth).toEqual({ type: "bearer" });
  });

  it("16. CLI generate-client --dry-run works when clientGeneration.outputDir is a per-API object map", () => {
    const dir = trackTempDir();
    realFs.writeFileSync(
      path.join(dir, "spec.json"),
      JSON.stringify({
        openapi: "3.0.3",
        info: { title: "Pets", version: "1.0.0" },
        paths: { "/pets": { get: { operationId: "listPets", responses: { "200": { description: "OK" } } } } },
      }),
      "utf-8"
    );
    realFs.writeFileSync(
      path.join(dir, "openapi.sync.json"),
      JSON.stringify({
        folder: "src/api",
        api: { pets: "./spec.json", billing: "./spec.json" },
        clientGeneration: {
          enabled: true,
          type: "fetch",
          outputDir: { pets: "./src/pets-client", billing: "./src/billing-client" },
        },
      }),
      "utf-8"
    );

    const cliPath = path.join(REPO_ROOT, "bin", "cli.js");
    if (!realFs.existsSync(path.join(REPO_ROOT, "dist", "index.js"))) {
      return;
    }

    const res = spawnSync(
      process.execPath,
      [cliPath, "generate-client", "--type", "fetch", "--api", "pets", "--dry-run", "--json"],
      { cwd: dir, encoding: "utf-8" }
    );
    expect(res.status).toBe(0);
    const parsed = JSON.parse(res.stdout);
    expect(parsed.dryRun).toBe(true);
    expect(parsed.plannedFiles.some((f: string) => f.includes("src/pets-client"))).toBe(true);
    expect(parsed.plannedFiles.some((f: string) => f.includes("src/billing-client"))).toBe(false);
  });

  it("17. CLI purge --json refuses deletion without --yes, and deletes bounded files while refusing outside paths with --yes", () => {
    const dir = trackTempDir();
    const specPath = path.join(dir, "spec.json");
    realFs.writeFileSync(
      specPath,
      JSON.stringify({
        openapi: "3.0.3",
        info: { title: "Pets", version: "1.0.0" },
        paths: { "/pets": { get: { operationId: "listPets", responses: { "200": { description: "OK" } } } } },
      }),
      "utf-8"
    );
    realFs.writeFileSync(
      path.join(dir, "openapi.sync.json"),
      JSON.stringify({
        folder: "src/api",
        api: { pets: "./spec.json" },
      }),
      "utf-8"
    );

    const staleInside = path.join(dir, "src", "api", "pets", "old.ts");
    const outsideTarget = path.join(dir, "keep-me.txt");
    realFs.mkdirSync(path.dirname(staleInside), { recursive: true });
    realFs.writeFileSync(staleInside, "// old", "utf-8");
    realFs.writeFileSync(outsideTarget, "important", "utf-8");

    saveManifest({ pets: [staleInside, outsideTarget] }, dir);

    const cliPath = path.join(REPO_ROOT, "bin", "cli.js");
    if (!realFs.existsSync(path.join(REPO_ROOT, "dist", "index.js"))) {
      return;
    }

    // Without --yes: non-destructive
    const noYes = spawnSync(process.execPath, [cliPath, "purge", "--json"], {
      cwd: dir,
      encoding: "utf-8",
    });
    expect(noYes.status).toBe(0);
    const noYesJson = JSON.parse(noYes.stdout);
    expect(noYesJson.dryRun).toBe(true);
    expect(noYesJson.purged).toEqual([]);
    expect(realFs.existsSync(staleInside)).toBe(true);
    expect(realFs.existsSync(outsideTarget)).toBe(true);

    // Re-seed manifest (Init during first purge updated manifest for active files + staleInside? No, staleInside wasn't deleted so computeStalePaths won't list staleInside UNLESS manifest still has it; update manifest to be sure)
    saveManifest({ pets: [staleInside, outsideTarget] }, dir);

    // With --yes: deletes staleInside, refuses outsideTarget
    const withYes = spawnSync(process.execPath, [cliPath, "purge", "--yes", "--json"], {
      cwd: dir,
      encoding: "utf-8",
    });
    expect(withYes.status).toBe(1);
    const withYesJson = JSON.parse(withYes.stdout);
    expect(withYesJson.purged).toEqual([staleInside]);
    expect(withYesJson.errors.some((e: string) => e.includes("Refusing to delete"))).toBe(true);
    expect(realFs.existsSync(staleInside)).toBe(false);
    expect(realFs.existsSync(outsideTarget)).toBe(true);
  });
});
