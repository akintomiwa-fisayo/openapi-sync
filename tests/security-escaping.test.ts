import vm from "vm";
import path from "path";
import { spawnSync } from "child_process";
import ts from "typescript";
import axios from "axios";
import SwaggerParser from "@apidevtools/swagger-parser";
import fs from "fs";
import { IConfig, IOpenApiSpec } from "../types";
import {
  EndpointInfo,
  generateAxiosClient,
  generateFetchClient,
  generateReactQueryHooks,
  generateRTKQuery,
  generateSWRHooks,
  generateUrlPath,
} from "../client-generators";
import { generateClients, dryRunClientFiles } from "../Openapi-sync/client-generation";

jest.mock("axios");
jest.mock("@apidevtools/swagger-parser");
jest.mock("fs", () => {
  const actual = jest.requireActual("fs");
  return {
    ...actual,
    existsSync: jest.fn().mockReturnValue(true),
    readFileSync: jest.fn().mockReturnValue(""),
    writeFileSync: jest.fn(),
    promises: {
      mkdir: jest.fn().mockResolvedValue(undefined),
      writeFile: jest.fn().mockResolvedValue(undefined),
      readFile: jest.fn().mockRejectedValue(new Error("ENOENT")),
    },
  };
});
jest.mock("axios-retry");
jest.mock("../Openapi-sync/state", () => ({
  getState: jest.fn().mockReturnValue(null),
  setState: jest.fn(),
  resetState: jest.fn(),
}));
jest.mock("../Openapi-sync/lock", () => ({
  loadVerifiedSnapshotSpec: jest.fn(),
  recordSpecLockAndSnapshot: jest.fn(),
  verifySpecPinAndLock: jest.fn(),
}));

const mockedAxios = axios as jest.Mocked<typeof axios>;
const mockedSwaggerParser = SwaggerParser as jest.Mocked<typeof SwaggerParser>;
const mockedFs = fs as jest.Mocked<typeof fs>;

function assertValidTypeScript(code: string, fileName: string): string {
  const result = ts.transpileModule(code, {
    fileName,
    reportDiagnostics: true,
    compilerOptions: {
      target: ts.ScriptTarget.ES2020,
      module: ts.ModuleKind.CommonJS,
    },
  });
  expect(result.diagnostics || []).toEqual([]);
  return result.outputText;
}

function executeGeneratedTsModule(tsCode: string, fileName: string) {
  const jsCode = assertValidTypeScript(tsCode, fileName);
  const mod = { exports: {} as Record<string, any> };
  const sandbox: Record<string, any> = {
    module: mod,
    exports: mod.exports,
    __pwned: false,
    pwn: () => {
      sandbox.__pwned = true;
      return "pwned";
    },
  };
  sandbox.globalThis = sandbox;
  vm.runInNewContext(jsCode, sandbox);
  expect(sandbox.__pwned).toBe(false);
  return mod.exports;
}

function hasPython3(): boolean {
  const res = spawnSync("python3", ["--version"], { encoding: "utf-8" });
  return res.status === 0;
}

async function runSyncWithSpec(
  spec: IOpenApiSpec,
  configOverrides: Partial<IConfig> = {},
  apiName = "demo"
): Promise<Array<[string, string]>> {
  mockedAxios.create.mockReturnValue({
    get: jest.fn().mockResolvedValue({ data: spec }),
  } as any);
  mockedSwaggerParser.parse.mockResolvedValue(spec as any);

  let OpenapiSync: any;
  jest.isolateModules(() => {
    OpenapiSync = require("../Openapi-sync").default;
  });

  const config: IConfig = {
    folder: "./out",
    api: { [apiName]: "https://example.com/spec.json" },
    validations: { disable: true },
    ...configOverrides,
  };

  await OpenapiSync("https://example.com/spec.json", apiName, config, undefined, true);
  return (mockedFs.promises.writeFile as jest.Mock).mock.calls as Array<[string, string]>;
}

describe("Security: Code Injection & Path Traversal Prevention", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    (mockedFs.promises.mkdir as jest.Mock).mockResolvedValue(undefined);
    (mockedFs.promises.writeFile as jest.Mock).mockResolvedValue(undefined);
    (mockedFs.promises.readFile as jest.Mock).mockRejectedValue(new Error("ENOENT"));
  });

  it("blocks quote breakout code execution in default endpoints.ts paths", async () => {
    const evilPath =
      '/health"; globalThis.__pwned = true; export const __x = "';
    const spec: IOpenApiSpec = {
      openapi: "3.0.3",
      info: { title: "Demo", version: "1.0.0" },
      paths: {
        [evilPath]: {
          get: {
            operationId: "GetHealth",
            responses: { "200": { description: "OK" } },
          },
        },
      },
    };

    const writes = await runSyncWithSpec(spec);
    const endpointsWrite = writes.find(([p]) => p.endsWith("endpoints.ts"));
    expect(endpointsWrite).toBeDefined();

    const exported = executeGeneratedTsModule(endpointsWrite![1], "endpoints.ts");
    const exportNames = Object.keys(exported);
    expect(exportNames).toHaveLength(1);
    expect(exported[exportNames[0]]).toBe(evilPath);
    expect(exported.__x).toBeUndefined();
  });

  it("blocks template-literal and serverUrl injection in parameterized paths", async () => {
    const evilVar = "x = globalThis.pwn()";
    const evilStaticPath = `/items/\` + globalThis.pwn() + \`/\${globalThis.pwn()}/{$${""}{evil}}`
      .replace("${evil}", evilVar);
    const spec: IOpenApiSpec = {
      openapi: "3.0.3",
      info: { title: "Demo", version: "1.0.0" },
      servers: [{ url: "https://api.example.com/${globalThis.pwn()}`" }],
      paths: {
        [evilStaticPath]: {
          get: {
            operationId: "getItem",
            parameters: [
              { name: evilVar, in: "path", required: true, schema: { type: "string" } },
            ],
            responses: { "200": { description: "OK" } },
          },
        },
      },
    };

    const writes = await runSyncWithSpec(spec, {
      endpoints: {
        name: { useOperationId: true },
        value: { includeServer: true },
      },
    });
    const endpointsWrite = writes.find(([p]) => p.endsWith("endpoints.ts"));
    expect(endpointsWrite).toBeDefined();

    const exported = executeGeneratedTsModule(endpointsWrite![1], "endpoints.ts");
    expect(typeof exported.getItem).toBe("function");
    expect(exported.getItem("42")).toBe(
      "https://api.example.com/${globalThis.pwn()}`/items/` + globalThis.pwn() + `/${globalThis.pwn()}/42"
    );
  });

  it("blocks operationId and tags breakout in object-mode endpoints (normal and sharedPaths)", async () => {
    const evilOpId = 'evilOp", injected: globalThis.pwn(), x: "';
    const evilTag = 'tag", injected: globalThis.pwn(), y: "';
    const spec: IOpenApiSpec = {
      openapi: "3.0.3",
      info: { title: "Demo", version: "1.0.0" },
      paths: {
        "/a": {
          get: {
            operationId: evilOpId,
            tags: [evilTag],
            responses: { "200": { description: "OK" } },
          },
          post: {
            operationId: "secondOp",
            tags: [evilTag],
            responses: { "200": { description: "OK" } },
          },
        },
      },
    };

    for (const sharedPaths of [false, true]) {
      jest.clearAllMocks();
      const writes = await runSyncWithSpec(spec, {
        endpoints: {
          value: { type: "object" },
          sharedPaths,
        },
      });
      const endpointsWrite = writes.find(([p]) => p.endsWith("endpoints.ts"));
      expect(endpointsWrite).toBeDefined();

      const exported = executeGeneratedTsModule(endpointsWrite![1], "endpoints.ts");
      const firstExportKey = Object.keys(exported).find((k) => k !== "secondOp")!;
      expect(exported[firstExportKey]).toEqual({
        method: "get",
        operationId: evilOpId,
        url: "/a",
        tags: [evilTag],
      });
    }
  });

  it("blocks sharedPaths BASE_URL and duplicate template path injection", async () => {
    const evilPath = "/shared/`${globalThis.pwn()}`/{id = globalThis.pwn()}";
    const spec: IOpenApiSpec = {
      openapi: "3.0.3",
      info: { title: "Demo", version: "1.0.0" },
      servers: [{ url: 'https://srv.example.com"; globalThis.pwn(); "' }],
      paths: {
        [evilPath]: {
          get: {
            operationId: "getShared",
            responses: { "200": { description: "OK" } },
          },
          post: {
            operationId: "postShared",
            responses: { "200": { description: "OK" } },
          },
        },
        "/single/`${globalThis.pwn()}`": {
          get: {
            operationId: "getSingle",
            responses: { "200": { description: "OK" } },
          },
        },
      },
    };

    const writes = await runSyncWithSpec(spec, {
      endpoints: {
        name: { useOperationId: true },
        value: { includeServer: true },
        sharedPaths: true,
      },
    });
    const endpointsWrite = writes.find(([p]) => p.endsWith("endpoints.ts"));
    expect(endpointsWrite).toBeDefined();

    const exported = executeGeneratedTsModule(endpointsWrite![1], "endpoints.ts");
    expect(exported.getShared("99")).toBe(
      'https://srv.example.com"; globalThis.pwn(); "/shared/`${globalThis.pwn()}`/99'
    );
    expect(exported.postShared("100")).toBe(
      'https://srv.example.com"; globalThis.pwn(); "/shared/`${globalThis.pwn()}`/100'
    );
    expect(exported.getSingle).toBe(
      'https://srv.example.com"; globalThis.pwn(); "/single/`${globalThis.pwn()}`'
    );
  });

  it("blocks Python docstring and string literal breakouts in endpoints.py and shared.py", async () => {
    const evilDoc = 'Hello """\nraise RuntimeError("pwned")\n""" \\ end"';
    const evilStr = 'bad"\nraise RuntimeError("pwned")\n#';
    const spec: IOpenApiSpec = {
      openapi: "3.0.3",
      info: { title: "Demo", version: "1.0.0" },
      paths: {
        "/py": {
          get: {
            operationId: evilStr,
            summary: evilDoc,
            description: evilDoc,
            tags: [evilStr],
            responses: {
              "200": {
                description: "OK",
                content: {
                  "application/json": { schema: { $ref: "#/components/schemas/Model" } },
                },
              },
            },
          },
        },
      },
      components: {
        schemas: {
          Model: {
            type: "object",
            description: evilDoc,
            properties: {
              field: {
                type: "string",
                description: evilDoc,
              },
              kind: {
                type: "string",
                enum: ['a"\nraise RuntimeError("pwned")'],
              },
            },
          },
        },
      },
    };

    const writes = await runSyncWithSpec(spec, { language: "python" });
    const endpointsPy = writes.find(([p]) => p.endsWith("endpoints.py"));
    const sharedPy = writes.find(([p]) => p.endsWith("shared.py"));
    expect(endpointsPy).toBeDefined();
    expect(sharedPy).toBeDefined();

    expect(endpointsPy![1]).toContain('\\"\\"\\"');
    expect(sharedPy![1]).toContain('\\"\\"\\"');

    if (hasPython3()) {
      for (const pySource of [sharedPy![1], endpointsPy![1]]) {
        const parseResult = spawnSync(
          "python3",
          ["-c", "import ast, sys; code = sys.stdin.read(); ast.parse(code); exec(compile(code, '<gen>', 'exec'), {})"],
          { input: pySource, encoding: "utf-8" }
        );
        expect(parseResult.status).toBe(0);
      }
    }
  });

  it("rejects path traversal tags and customFolder outputs across sync and client generation", async () => {
    const traversalTags = [
      "../../../../x",
      "../outside",
      "a/b",
      "a\\b",
      "..",
      ".",
      "C:evil",
      "bad\0tag",
    ];

    for (const badTag of traversalTags) {
      jest.clearAllMocks();
      const spec: IOpenApiSpec = {
        openapi: "3.0.3",
        info: { title: "Demo", version: "1.0.0" },
        paths: {
          "/x": {
            get: {
              operationId: "getX",
              tags: [badTag],
              responses: { "200": { description: "OK" } },
            },
          },
        },
      };

      await expect(
        runSyncWithSpec(spec, { folderSplit: { byTags: true } })
      ).rejects.toThrow();
      expect(mockedFs.promises.writeFile).not.toHaveBeenCalled();

      const ep: EndpointInfo = {
        name: "getX",
        method: "get",
        path: "/x",
        tags: [badTag],
      };
      const cfg: IConfig = {
        api: { demo: "./spec.json" },
        folderSplit: { byTags: true },
      };

      await expect(
        generateClients([ep], cfg, { enabled: true, type: "fetch" }, "demo", "/tmp/out", true)
      ).rejects.toThrow();
      expect(() =>
        dryRunClientFiles([ep], cfg, { enabled: true, type: "fetch" }, "demo", "/tmp/out")
      ).toThrow();
    }

    const customPaths = ["/abs/dir", "../escape", "a/../b", "a\\b", "bad\0dir"];
    for (const badCustom of customPaths) {
      jest.clearAllMocks();
      const spec: IOpenApiSpec = {
        openapi: "3.0.3",
        info: { title: "Demo", version: "1.0.0" },
        paths: {
          "/x": {
            get: {
              operationId: "getX",
              responses: { "200": { description: "OK" } },
            },
          },
        },
      };

      await expect(
        runSyncWithSpec(spec, {
          folderSplit: { customFolder: () => badCustom },
        })
      ).rejects.toThrow();
      expect(mockedFs.promises.writeFile).not.toHaveBeenCalled();
    }
  });

  it("sanitizes unsafe identifiers, component keys, response codes, and validation schemas", async () => {
    const spec: IOpenApiSpec = {
      openapi: "3.0.3",
      info: { title: "Demo", version: "1.0.0" },
      paths: {
        "/evil": {
          post: {
            operationId: "op; globalThis.pwn(); //",
            parameters: [
              {
                name: 'q"; globalThis.pwn(); "',
                in: "query",
                required: true,
                schema: {
                  type: "string",
                  pattern: "/; globalThis.pwn(); /",
                  minLength: 1,
                },
              },
            ],
            requestBody: {
              required: true,
              content: {
                "application/json": {
                  schema: { $ref: "#/components/schemas/Evil;Schema" },
                },
              },
            },
            responses: {
              "200 */ globalThis.pwn()": {
                description: "OK",
                content: {
                  "application/json": {
                    schema: { $ref: "#/components/schemas/Evil;Schema" },
                  },
                },
              },
            },
          },
        },
      },
      components: {
        schemas: {
          "Evil;Schema": {
            type: "object",
            properties: {
              'prop"; globalThis.pwn(); "': {
                type: "string",
                pattern: "/; globalThis.pwn(); /",
                minLength: "1; globalThis.pwn()" as any,
              },
            },
          },
        },
      },
    };

    for (const library of ["zod", "yup", "joi"] as const) {
      jest.clearAllMocks();
      const writes = await runSyncWithSpec(spec, {
        types: { name: { useOperationId: true } },
        endpoints: { name: { useOperationId: true } },
        validations: { disable: false, library },
      });

      const tsWrites = writes.filter(([p]) => p.endsWith(".ts"));
      expect(tsWrites.length).toBeGreaterThanOrEqual(3);

      const validationsWrite = tsWrites.find(([p]) => p.endsWith("validations.ts"));
      expect(validationsWrite).toBeDefined();
      expect(validationsWrite![1]).toContain('new RegExp("/; globalThis.pwn(); /")');
      expect(validationsWrite![1]).not.toContain(".min(1; globalThis.pwn())");

      for (const [filePath, code] of tsWrites) {
        assertValidTypeScript(code, path.basename(filePath));
      }
    }
  });

  it("escapes client generator tags, baseURL, names, and generateUrlPath template strings", () => {
    const maliciousEp: EndpointInfo = {
      name: "evil; globalThis.pwn()",
      method: "get",
      path: "/pets/${globalThis.pwn()}/`/{bad param}",
      tags: ["tag'; globalThis.pwn(); '"],
      parameters: [
        { name: "bad param", in: "path", required: true, type: "string" },
      ],
      responseType: "IPet",
    };

    const configBase = {
      enabled: true,
      baseURL: 'https://api.example.com"; globalThis.pwn(); \'',
    };

    assertValidTypeScript(
      generateFetchClient([maliciousEp], { ...configBase, type: "fetch" }),
      "fetch.ts"
    );
    assertValidTypeScript(
      generateAxiosClient([maliciousEp], { ...configBase, type: "axios" }),
      "axios.ts"
    );
    assertValidTypeScript(
      generateReactQueryHooks([maliciousEp], { ...configBase, type: "react-query" }),
      "rq.ts"
    );
    assertValidTypeScript(
      generateSWRHooks([maliciousEp], { ...configBase, type: "swr" }),
      "swr.ts"
    );
    assertValidTypeScript(
      generateRTKQuery([maliciousEp], {
        ...configBase,
        type: "rtk-query",
        rtkQuery: { apiName: "evil-api; pwn()" },
      }),
      "rtk.ts"
    );

    const safeUrlExpr = generateUrlPath(
      "/items/${globalThis.pwn()}/`/{item id}",
      true
    );
    const evaluated = executeGeneratedTsModule(
      `export const build = (params: any) => ${safeUrlExpr};`,
      "url-path.ts"
    );
    expect(evaluated.build({ "item id": "7" })).toBe(
      "/items/${globalThis.pwn()}/`/7"
    );
  });
});
