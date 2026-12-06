import ts from "typescript";
import {
  EndpointInfo,
  filterEndpoints,
  generateFetchClient,
  generateAxiosClient,
  generateReactQueryHooks,
  generateSWRHooks,
  generateRTKQuery,
  resolveEndpointReturnType,
} from "../client-generators";
import { IConfigClientGeneration } from "../types";

describe("Client Generation", () => {
  const mockEndpoints: EndpointInfo[] = [
    {
      name: "getPetById",
      method: "get",
      path: "/pet/{petId}",
      summary: "Find pet by ID",
      operationId: "getPetById",
      tags: ["pet"],
      parameters: [
        {
          name: "petId",
          in: "path",
          required: true,
          type: "string",
        },
      ],
      responses: {
        "200": {
          type: "IPetResponse",
        },
      },
      queryType: "IGetPetByIdQuery",
      responseType: "IPetResponse",
    },
    {
      name: "createPet",
      method: "post",
      path: "/pet",
      summary: "Create a new pet",
      operationId: "createPet",
      tags: ["pet"],
      requestBody: {
        type: "ICreatePetDTO",
        required: true,
      },
      responses: {
        "201": {
          type: "IPetResponse",
        },
      },
      dtoType: "ICreatePetDTO",
      responseType: "IPetResponse",
    },
    {
      name: "getUsers",
      method: "get",
      path: "/users",
      summary: "Get all users",
      operationId: "getUsers",
      tags: ["user"],
      responses: {
        "200": {
          type: "IUserListResponse",
        },
      },
      responseType: "IUserListResponse",
    },
  ];

  describe("filterEndpoints", () => {
    it("should return all endpoints when no filters are specified", () => {
      const config: IConfigClientGeneration = { enabled: true };
      const filtered = filterEndpoints(mockEndpoints, config);
      expect(filtered).toHaveLength(3);
    });

    it("should filter endpoints by tags", () => {
      const config: IConfigClientGeneration = {
        enabled: true,
        tags: ["pet"],
      };
      const filtered = filterEndpoints(mockEndpoints, config);
      expect(filtered).toHaveLength(2);
      expect(filtered.every((e) => e.tags?.includes("pet"))).toBe(true);
    });

    it("should filter endpoints by endpoint names", () => {
      const config: IConfigClientGeneration = {
        enabled: true,
        endpoints: ["getPetById"],
      };
      const filtered = filterEndpoints(mockEndpoints, config);
      expect(filtered).toHaveLength(1);
      expect(filtered[0].name).toBe("getPetById");
    });

    it("should combine tag and endpoint filters", () => {
      const config: IConfigClientGeneration = {
        enabled: true,
        tags: ["pet"],
        endpoints: ["getPetById"],
      };
      const filtered = filterEndpoints(mockEndpoints, config);
      expect(filtered).toHaveLength(1);
      expect(filtered[0].name).toBe("getPetById");
      expect(filtered[0].tags).toContain("pet");
    });
  });

  describe("generateFetchClient", () => {
    it("should generate a fetch client with basic endpoints", () => {
      const config: IConfigClientGeneration = {
        enabled: true,
        type: "fetch",
        baseURL: "https://api.example.com",
      };
      const client = generateFetchClient([mockEndpoints[0]], config);

      expect(client).toContain("Generated Fetch API Client");
      expect(client).toContain("export interface ApiConfig");
      expect(client).toContain("export async function getPetById");
      expect(client).toContain("async function fetchAPI");
      expect(client).toContain('baseURL: "https://api.example.com"');
    });

    it("should include auth configuration when specified", () => {
      const config: IConfigClientGeneration = {
        enabled: true,
        type: "fetch",
        auth: {
          type: "bearer",
          in: "header",
        },
      };
      const client = generateFetchClient([mockEndpoints[0]], config);

      expect(client).toContain("auth?: {");
      expect(client).toContain("token?: string;");
      expect(client).toContain("Authorization");
      expect(client).toContain("Bearer");
    });

    it("should include error handling when configured", () => {
      const config: IConfigClientGeneration = {
        enabled: true,
        type: "fetch",
        errorHandling: {
          generateErrorClasses: true,
        },
      };
      const client = generateFetchClient([mockEndpoints[0]], config);

      expect(client).toContain("export class ApiError extends Error");
      expect(client).toContain("statusCode: number");
    });

    it("should generate functions with path parameters", () => {
      const config: IConfigClientGeneration = {
        enabled: true,
        type: "fetch",
      };
      const client = generateFetchClient([mockEndpoints[0]], config);

      // Should have structured params with url property
      expect(client).toContain("url: {");
      expect(client).toContain("petId: string;");
      // Should use endpoint function call with url.petId (aliased to avoid conflicts)
      expect(client).toContain("const _url = getPetById_endpoint(url.petId)");
      // Should import the endpoint function with alias
      expect(client).toContain("getPetById as getPetById_endpoint");
      expect(client).toContain("} from '../endpoints';");
    });

    it("should generate functions with request body", () => {
      const config: IConfigClientGeneration = {
        enabled: true,
        type: "fetch",
      };
      const client = generateFetchClient([mockEndpoints[1]], config);

      expect(client).toContain("data: ICreatePetDTO");
      expect(client).toContain("body: JSON.stringify(data)");
    });

    it("should support generic return types and returnType config in fetch client", () => {
      const configDefault: IConfigClientGeneration = {
        enabled: true,
        type: "fetch",
      };
      const clientDefault = generateFetchClient([mockEndpoints[0]], configDefault);
      expect(clientDefault).toContain("export async function getPetById<T = IPetResponse>");
      expect(clientDefault).toContain("): Promise<T> {");
      expect(clientDefault).toContain("return fetchAPI<T>(_url, {");

      const configCustom: IConfigClientGeneration = {
        enabled: true,
        type: "fetch",
        returnType: "${type} | undefined",
      };
      const clientCustom = generateFetchClient([mockEndpoints[0]], configCustom);
      expect(clientCustom).toContain("export async function getPetById<T = IPetResponse | undefined>");
    });
  });

  describe("generateAxiosClient", () => {
    it("should generate an exported extensible axios client class", () => {
      const config: IConfigClientGeneration = {
        enabled: true,
        type: "axios",
        baseURL: "https://api.example.com",
      };
      const client = generateAxiosClient([mockEndpoints[0]], config);

      expect(client).toContain("import axios");
      expect(client).toContain("export class ApiClient");
      expect(client).toContain("protected client: AxiosInstance");
      expect(client).toContain("axiosInstance?: AxiosInstance");
      expect(client).toContain("constructor(config: ApiConfig = {}, customClient?: AxiosInstance)");
      expect(client).toContain("protected setupInterceptors(): void");
      expect(client).toContain("public get axiosInstance(): AxiosInstance");
      expect(client).toContain("public get instance(): AxiosInstance");
      expect(client).toContain("export const apiClient = new ApiClient()");
      expect(client).toContain("export default apiClient");
    });

    it("should allow extending and subclassing ApiClient in generated code", () => {
      const config: IConfigClientGeneration = {
        enabled: true,
        type: "axios",
        baseURL: "https://api.example.com",
      };
      const clientCode = generateAxiosClient([mockEndpoints[0]], config);

      // Verify class declaration and protected members are present for subclassing
      expect(clientCode).toContain("export class ApiClient {");
      expect(clientCode).toContain("protected client: AxiosInstance;");
      expect(clientCode).toContain("protected setupInterceptors(): void {");
      expect(clientCode).toContain("public get axiosInstance(): AxiosInstance {");
      expect(clientCode).toContain("public get instance(): AxiosInstance {");
    });

    it("should support headers configuration", () => {
      const config: IConfigClientGeneration = {
        enabled: true,
        type: "axios",
      };
      const client = generateAxiosClient([mockEndpoints[0]], config);

      expect(client).toContain("headers?: Record<string, string>");
      expect(client).toContain("updateConfig");
      expect(client).not.toContain("setAuthToken");
      expect(client).not.toContain("getAuthToken");
    });

    it("should generate endpoint methods with generic type parameters defaulting to responseType", () => {
      const config: IConfigClientGeneration = {
        enabled: true,
        type: "axios",
      };
      const client = generateAxiosClient(mockEndpoints.slice(0, 2), config);

      expect(client).toContain("async getPetById<T = IPetResponse>");
      expect(client).toContain("): Promise<T> {");
      expect(client).toContain("async createPet<T = IPetResponse>");
      expect(client).toContain("const response: AxiosResponse<T> = await this.client.get<T>");
      expect(client).toContain("const response: AxiosResponse<T> = await this.client.post<T>");
    });

    it("should support returnType template configuration to customize Promise return types", () => {
      const config: IConfigClientGeneration = {
        enabled: true,
        type: "axios",
        returnType: "${type} | undefined",
      };
      const client = generateAxiosClient(mockEndpoints.slice(0, 2), config);

      expect(client).toContain("async getPetById<T = IPetResponse | undefined>");
      expect(client).toContain("async createPet<T = IPetResponse | undefined>");
    });

    it("should support returnType overrides per endpoint", () => {
      const config: IConfigClientGeneration = {
        enabled: true,
        type: "axios",
        returnType: {
          overrides: {
            getPetById: "IPetResponse | undefined",
          },
        },
      };
      const client = generateAxiosClient(mockEndpoints.slice(0, 2), config);

      expect(client).toContain("async getPetById<T = IPetResponse | undefined>");
      expect(client).toContain("async createPet<T = IPetResponse>");
    });

    it("should support returnType format function", () => {
      const config: IConfigClientGeneration = {
        enabled: true,
        type: "axios",
        returnType: {
          format: ({ endpoint, defaultType }) =>
            endpoint === "getPetById" ? `CustomWrap<${defaultType}>` : defaultType,
        },
      };
      const client = generateAxiosClient(mockEndpoints.slice(0, 2), config);

      expect(client).toContain("async getPetById<T = CustomWrap<IPetResponse>>");
      expect(client).toContain("async createPet<T = IPetResponse>");
    });

    it("should send multipart/form-data Content-Type for form-data request bodies", () => {
      const config: IConfigClientGeneration = { enabled: true, type: "axios" };
      const uploadEndpoint: EndpointInfo = {
        name: "uploadDocument",
        method: "post",
        path: "/documents",
        requestBody: {
          type: "IuploadDocumentDTO",
          required: true,
          contentType: "multipart/form-data",
        },
        dtoType: "IuploadDocumentDTO",
        responseType: "IuploadDocument201Response",
      };
      const client = generateAxiosClient([uploadEndpoint], config);

      expect(client).toContain("'Content-Type': 'multipart/form-data'");
      expect(client).toContain("const payload = toFormData(data);");
      expect(client).toContain("...requestConfig,");
    });

    it("should keep default JSON config for application/json request bodies", () => {
      const config: IConfigClientGeneration = { enabled: true, type: "axios" };
      const jsonEndpoint: EndpointInfo = {
        ...mockEndpoints[1],
        requestBody: { type: "ICreatePetDTO", required: true, contentType: "application/json" },
      };
      const client = generateAxiosClient([jsonEndpoint], config);

      expect(client).toContain("const config: AxiosRequestConfig = { ...requestConfig };");
      expect(client).not.toContain("multipart/form-data");
    });
  });

  describe("generateReactQueryHooks", () => {
    it("should generate React Query hooks", () => {
      const config: IConfigClientGeneration = {
        enabled: true,
        type: "react-query",
        reactQuery: {
          version: 5,
        },
      };
      const hooks = generateReactQueryHooks(mockEndpoints.slice(0, 2), config);

      expect(hooks).toContain("@tanstack/react-query");
      expect(hooks).toContain("useQuery");
      expect(hooks).toContain("useMutation");
      expect(hooks).toContain("export function useGetPetById");
      expect(hooks).toContain("export function useCreatePet");
    });

    it("should use React Query v4 when specified", () => {
      const config: IConfigClientGeneration = {
        enabled: true,
        type: "react-query",
        reactQuery: {
          version: 4,
        },
      };
      const hooks = generateReactQueryHooks([mockEndpoints[0]], config);

      expect(hooks).toContain("react-query");
      expect(hooks).not.toContain("@tanstack/react-query");
    });

    it("should generate query hooks for GET requests", () => {
      const config: IConfigClientGeneration = {
        enabled: true,
        type: "react-query",
      };
      const hooks = generateReactQueryHooks([mockEndpoints[0]], config);

      expect(hooks).toContain("useQuery({");
      expect(hooks).toContain("queryKey:");
      expect(hooks).toContain("queryFn:");
    });

    it("should generate mutation hooks for POST requests", () => {
      const config: IConfigClientGeneration = {
        enabled: true,
        type: "react-query",
      };
      const hooks = generateReactQueryHooks([mockEndpoints[1]], config);

      expect(hooks).toContain("useMutation({");
      expect(hooks).toContain("mutationFn:");
    });

    it("should skip mutations when disabled", () => {
      const config: IConfigClientGeneration = {
        enabled: true,
        type: "react-query",
        reactQuery: {
          mutations: false,
        },
      };
      const hooks = generateReactQueryHooks([mockEndpoints[1]], config);

      expect(hooks).not.toContain("useMutation");
    });
  });

  describe("generateSWRHooks", () => {
    it("should generate SWR hooks", () => {
      const config: IConfigClientGeneration = {
        enabled: true,
        type: "swr",
      };
      const hooks = generateSWRHooks(mockEndpoints.slice(0, 2), config);

      expect(hooks).toContain("import useSWR");
      expect(hooks).toContain("export function useGetPetById");
      expect(hooks).toContain("export function useCreatePet");
    });

    it("should generate hooks with query parameters", () => {
      const config: IConfigClientGeneration = {
        enabled: true,
        type: "swr",
      };
      const hooks = generateSWRHooks([mockEndpoints[0]], config);

      // Should have structured params with url property
      expect(hooks).toContain("url: {");
      expect(hooks).toContain("petId: string;");
      expect(hooks).toContain("['getPetById', params]");
    });

    it("should include mutation hooks when enabled", () => {
      const config: IConfigClientGeneration = {
        enabled: true,
        type: "swr",
        swr: {
          mutations: true,
        },
      };
      const hooks = generateSWRHooks([mockEndpoints[1]], config);

      expect(hooks).toContain("useSWRMutation");
    });

    it("should skip mutation hooks when disabled", () => {
      const config: IConfigClientGeneration = {
        enabled: true,
        type: "swr",
        swr: {
          mutations: false,
        },
      };
      const hooks = generateSWRHooks([mockEndpoints[1]], config);

      expect(hooks).not.toContain("useSWRMutation");
    });
  });

  describe("generateRTKQuery", () => {
    it("should generate RTK Query API slice", () => {
      const config: IConfigClientGeneration = {
        enabled: true,
        type: "rtk-query",
        rtkQuery: {
          apiName: "petstore",
        },
        baseURL: "https://api.example.com",
      };
      const api = generateRTKQuery(mockEndpoints.slice(0, 2), config);

      expect(api).toContain("createApi");
      expect(api).toContain("fetchBaseQuery");
      expect(api).toContain("const petstoreApi = createApi");
      expect(api).toContain("reducerPath: 'petstoreApi'");
    });

    it("should generate query endpoints for GET requests", () => {
      const config: IConfigClientGeneration = {
        enabled: true,
        type: "rtk-query",
      };
      const api = generateRTKQuery([mockEndpoints[0]], config);

      expect(api).toContain("getPetById: builder.query");
    });

    it("should generate mutation endpoints for POST requests", () => {
      const config: IConfigClientGeneration = {
        enabled: true,
        type: "rtk-query",
      };
      const api = generateRTKQuery([mockEndpoints[1]], config);

      expect(api).toContain("createPet: builder.mutation");
    });

    it("should include auth configuration in prepareHeaders", () => {
      const config: IConfigClientGeneration = {
        enabled: true,
        type: "rtk-query",
        auth: {
          type: "bearer",
          in: "header",
        },
      };
      const api = generateRTKQuery([mockEndpoints[0]], config);

      expect(api).toContain("prepareHeaders");
      expect(api).toContain("Authorization");
    });

    it("should include tagTypes from endpoint tags", () => {
      const config: IConfigClientGeneration = {
        enabled: true,
        type: "rtk-query",
      };
      const api = generateRTKQuery(mockEndpoints, config);

      expect(api).toContain("tagTypes:");
      expect(api).toContain("'pet'");
      expect(api).toContain("'user'");
    });

    it("should generate query and mutation endpoints", () => {
      const config: IConfigClientGeneration = {
        enabled: true,
        type: "rtk-query",
      };
      const api = generateRTKQuery(mockEndpoints.slice(0, 2), config);

      expect(api).toContain("getPetById: builder.query");
      expect(api).toContain("createPet: builder.mutation");
      expect(api).toContain("export default");
    });

    it("should export the API slice as default", () => {
      const config: IConfigClientGeneration = {
        enabled: true,
        type: "rtk-query",
        rtkQuery: {
          apiName: "petstore",
        },
      };
      const api = generateRTKQuery(mockEndpoints.slice(0, 2), config);

      expect(api).toContain("export default petstoreApi;");
    });
  });

  describe("resolveClientConfigForApi", () => {
    // Import dynamically from client-generation module
    const { resolveClientConfigForApi } = require("../Openapi-sync/client-generation");

    it("should return global string baseURL and outputDir unchanged", () => {
      const config: IConfigClientGeneration = {
        enabled: true,
        type: "axios",
        baseURL: "https://api.example.com",
        outputDir: "./src/client",
      };

      const resolved = resolveClientConfigForApi(config, "petstore");
      expect(resolved.baseURL).toBe("https://api.example.com");
      expect(resolved.outputDir).toBe("./src/client");
    });

    it("should resolve per-API baseURL from Record map", () => {
      const config: IConfigClientGeneration = {
        enabled: true,
        type: "axios",
        baseURL: {
          petstore: "https://petstore.example.com/v3",
          users: "https://users.example.com/api",
        },
      };

      const petstoreResolved = resolveClientConfigForApi(config, "petstore");
      expect(petstoreResolved.baseURL).toBe("https://petstore.example.com/v3");

      const usersResolved = resolveClientConfigForApi(config, "users");
      expect(usersResolved.baseURL).toBe("https://users.example.com/api");

      const unknownResolved = resolveClientConfigForApi(config, "unknown");
      expect(unknownResolved.baseURL).toBeUndefined();
    });

    it("should resolve per-API outputDir from Record map", () => {
      const config: IConfigClientGeneration = {
        enabled: true,
        type: "react-query",
        outputDir: {
          petstore: "./src/api/petstore/client",
          billing: "./src/api/billing/client",
        },
      };

      const petstoreResolved = resolveClientConfigForApi(config, "petstore");
      expect(petstoreResolved.outputDir).toBe("./src/api/petstore/client");

      const billingResolved = resolveClientConfigForApi(config, "billing");
      expect(billingResolved.outputDir).toBe("./src/api/billing/client");
    });

    it("should resolve from perApi override block", () => {
      const config: IConfigClientGeneration = {
        enabled: true,
        type: "fetch",
        baseURL: "https://default.example.com",
        outputDir: "./src/api/clients",
        perApi: {
          petstore: {
            baseURL: "https://petstore.swagger.io/v2",
            outputDir: "./src/custom/petstore",
          },
        },
      };

      const petstoreResolved = resolveClientConfigForApi(config, "petstore");
      expect(petstoreResolved.baseURL).toBe("https://petstore.swagger.io/v2");
      expect(petstoreResolved.outputDir).toBe("./src/custom/petstore");

      const otherResolved = resolveClientConfigForApi(config, "otherApi");
      expect(otherResolved.baseURL).toBe("https://default.example.com");
      expect(otherResolved.outputDir).toBe("./src/api/clients");
    });

    it("should give perApi precedence over per-API maps and global strings", () => {
      const config: IConfigClientGeneration = {
        enabled: true,
        type: "axios",
        baseURL: {
          petstore: "https://map.example.com",
        },
        outputDir: {
          petstore: "./src/map/path",
        },
        perApi: {
          petstore: {
            baseURL: "https://perapi.example.com",
            outputDir: "./src/perapi/path",
          },
        },
      };

      const resolved = resolveClientConfigForApi(config, "petstore");
      expect(resolved.baseURL).toBe("https://perapi.example.com");
      expect(resolved.outputDir).toBe("./src/perapi/path");
    });

    it("should integrate with client generator to bake resolved per-API baseURL into code", () => {
      const config: IConfigClientGeneration = {
        enabled: true,
        type: "axios",
        baseURL: {
          petstore: "https://petstore3.swagger.io/api/v3",
        },
      };

      const resolved = resolveClientConfigForApi(config, "petstore");
      const clientCode = generateAxiosClient([mockEndpoints[0]], resolved);
      expect(clientCode).toContain('baseURL: config.baseURL || "https://petstore3.swagger.io/api/v3"');
    });
  });

  describe("endpoints.value.type === 'object' support", () => {
    it("should access .url in fetch and next-fetch clients for object endpoints", () => {
      const fetchCode = generateFetchClient(
        [mockEndpoints[0], mockEndpoints[2]],
        { enabled: true, type: "fetch" },
        false,
        "object"
      );
      expect(fetchCode).toContain("const _url = getPetById_endpoint.url(url.petId);");
      expect(fetchCode).toContain("const _url = getUsers_endpoint.url;");

      const nextFetchCode = generateFetchClient(
        [mockEndpoints[0], mockEndpoints[2]],
        { enabled: true, type: "next-fetch", next: true },
        false,
        "object"
      );
      expect(nextFetchCode).toContain("const _url = getPetById_endpoint.url(url.petId);");
      expect(nextFetchCode).toContain("const _url = getUsers_endpoint.url;");
    });

    it("should access .url in axios client for object endpoints", () => {
      const axiosCode = generateAxiosClient(
        [mockEndpoints[0], mockEndpoints[2]],
        { enabled: true, type: "axios" },
        false,
        "object"
      );
      expect(axiosCode).toContain("const _url = getPetById.url(url.petId);");
      expect(axiosCode).toContain("const _url = getUsers.url;");
    });

    it("should access .url in rtk-query client for object endpoints", () => {
      const rtkCode = generateRTKQuery(
        [mockEndpoints[0], mockEndpoints[2]],
        { enabled: true, type: "rtk-query" },
        "object"
      );
      expect(rtkCode).toContain("const url = getPetById.url(arg.url.petId);");
      expect(rtkCode).toContain("const url = getUsers.url;");
    });

    describe("generateClients integration across all client types", () => {
      const fs = require("fs");
      const { generateClients } = require("../Openapi-sync/client-generation");

      const allClientTypes: Array<
        "fetch" | "next-fetch" | "axios" | "react-query" | "swr" | "rtk-query"
      > = ["fetch", "next-fetch", "axios", "react-query", "swr", "rtk-query"];

      beforeEach(() => {
        jest.clearAllMocks();
        fs.promises.mkdir = jest.fn().mockResolvedValue(undefined);
        fs.promises.writeFile = jest.fn().mockResolvedValue(undefined);
        fs.promises.readFile = jest.fn().mockRejectedValue(new Error("ENOENT"));
      });

      it.each(allClientTypes)(
        "should generate valid %s client in flat mode when endpoints.value.type is 'object'",
        async (clientType) => {
          const fullConfig = {
            api: { petstore: "https://petstore3.swagger.io/api/v3/openapi.json" },
            endpoints: { value: { type: "object" as const } },
            clientGeneration: { enabled: true, type: clientType },
          };

          await generateClients(
            [mockEndpoints[0], mockEndpoints[2]],
            fullConfig,
            fullConfig.clientGeneration,
            "petstore",
            "/tmp/out",
            true
          );

          const writeCalls = (fs.promises.writeFile as jest.Mock).mock.calls;
          expect(writeCalls.length).toBeGreaterThan(0);

          const targetSuffix =
            clientType === "rtk-query" ? "api.ts" : "clients.ts";
          const clientWrite = writeCalls.find(([filePath]: [string]) =>
            filePath.endsWith(targetSuffix)
          );
          expect(clientWrite).toBeDefined();

          const content = clientWrite[1] as string;
          if (clientType === "fetch" || clientType === "next-fetch") {
            expect(content).toContain("getPetById_endpoint.url(url.petId)");
            expect(content).toContain("getUsers_endpoint.url");
          } else if (clientType === "rtk-query") {
            expect(content).toContain("getPetById.url(arg.url.petId)");
            expect(content).toContain("getUsers.url");
          } else {
            expect(content).toContain("getPetById.url(url.petId)");
            expect(content).toContain("getUsers.url");
          }
        }
      );

      it.each(allClientTypes)(
        "should generate valid %s client in folder-split mode when endpoints.value.type is 'object'",
        async (clientType) => {
          const fullConfig = {
            api: { petstore: "https://petstore3.swagger.io/api/v3/openapi.json" },
            folderSplit: { byTags: true },
            endpoints: { value: { type: "object" as const } },
            clientGeneration: { enabled: true, type: clientType },
          };

          await generateClients(
            [mockEndpoints[0], mockEndpoints[2]],
            fullConfig,
            fullConfig.clientGeneration,
            "petstore",
            "/tmp/out",
            true
          );

          const writeCalls = (fs.promises.writeFile as jest.Mock).mock.calls;
          const folderTargetSuffix =
            clientType === "rtk-query" ? "/pet/api.ts" : "/pet/client.ts";
          const petClientWrite = writeCalls.find(([filePath]: [string]) =>
            filePath.endsWith(folderTargetSuffix)
          );
          expect(petClientWrite).toBeDefined();

          const petContent = petClientWrite[1] as string;
          if (clientType === "fetch" || clientType === "next-fetch") {
            expect(petContent).toContain("getPetById_endpoint.url(url.petId)");
          } else if (clientType === "rtk-query") {
            expect(petContent).toContain("getPetById.url(arg.url.petId)");
          } else {
            expect(petContent).toContain("getPetById.url(url.petId)");
          }

          const userTargetSuffix =
            clientType === "rtk-query" ? "/user/api.ts" : "/user/client.ts";
          const userClientWrite = writeCalls.find(([filePath]: [string]) =>
            filePath.endsWith(userTargetSuffix)
          );
          expect(userClientWrite).toBeDefined();

          const userContent = userClientWrite[1] as string;
          if (clientType === "fetch" || clientType === "next-fetch") {
            expect(userContent).toContain("getUsers_endpoint.url");
          } else if (clientType === "rtk-query") {
            expect(userContent).toContain("getUsers.url");
          } else {
            expect(userContent).toContain("getUsers.url");
          }
        }
      );
    });

    describe("JSDoc comment escaping", () => {
      const globEndpoints: EndpointInfo[] = [
        {
          name: "listPets",
          method: "get",
          path: "/pets",
          summary: "List pets matching src/**/*.ts",
          operationId: "listPets",
          tags: ["glob */ tag"],
          responses: { "200": { type: "IPet" } },
          responseType: "IPet",
        },
        {
          name: "createPet",
          method: "post",
          path: "/pets",
          summary: "Create pet matching src/**/*.ts",
          operationId: "createPet",
          tags: ["glob */ tag"],
          requestBody: { type: "ICreatePet", required: true },
          dtoType: "ICreatePet",
          responseType: "IPet",
        },
      ];

      const assertValidTypeScript = (code: string, filename: string) => {
        const result = ts.transpileModule(code, {
          fileName: filename,
          reportDiagnostics: true,
          compilerOptions: {
            target: ts.ScriptTarget.ES2020,
            module: ts.ModuleKind.ESNext,
          },
        });
        expect(result.diagnostics || []).toEqual([]);
      };

      it("escapes */ in JSDoc across fetch, axios, react-query, and swr generators", () => {
        const fetchCode = generateFetchClient(globEndpoints, { enabled: true, type: "fetch" });
        const axiosCode = generateAxiosClient(globEndpoints, { enabled: true, type: "axios" });
        const rqCode = generateReactQueryHooks(globEndpoints, { enabled: true, type: "react-query" });
        const swrCode = generateSWRHooks(globEndpoints, { enabled: true, type: "swr" });

        for (const [code, file] of [
          [fetchCode, "fetch-client.ts"],
          [axiosCode, "axios-client.ts"],
          [rqCode, "rq-hooks.ts"],
          [swrCode, "swr-hooks.ts"],
        ] as const) {
          expect(code).toContain("src/**\\/*.ts");
          expect(code).toContain("glob *\\/ tag");
          assertValidTypeScript(code, file);
        }
      });
    });

    describe("Non-JSON request bodies across all client types", () => {
      const formDataEndpoint: EndpointInfo = {
        name: "uploadDocument",
        method: "post",
        path: "/documents",
        summary: "Upload a document with metadata",
        operationId: "uploadDocument",
        tags: ["document"],
        requestBody: {
          type: "IuploadDocumentDTO",
          required: true,
          contentType: "multipart/form-data",
        },
        dtoType: "IuploadDocumentDTO",
        responseType: "IuploadDocument201Response",
      };

      const urlEncodedEndpoint: EndpointInfo = {
        name: "submitForm",
        method: "post",
        path: "/form",
        requestBody: {
          type: "IsubmitFormDTO",
          required: true,
          contentType: "application/x-www-form-urlencoded",
        },
        dtoType: "IsubmitFormDTO",
        responseType: "IsubmitForm200Response",
      };

      const octetEndpoint: EndpointInfo = {
        name: "uploadBinary",
        method: "post",
        path: "/pet/{petId}/uploadImage",
        parameters: [
          { name: "petId", in: "path", required: true, type: "integer" },
        ],
        requestBody: {
          type: "string",
          required: false,
          contentType: "application/octet-stream",
        },
        dtoType: "IuploadBinaryDTO",
        responseType: "IuploadBinary200Response",
      };

      const jsonEndpoint: EndpointInfo = {
        name: "createPet",
        method: "post",
        path: "/pet",
        requestBody: {
          type: "ICreatePetDTO",
          required: true,
          contentType: "application/json",
        },
        dtoType: "ICreatePetDTO",
        responseType: "IPetResponse",
      };

      const assertValidTypeScript = (code: string, filename: string) => {
        const result = ts.transpileModule(code, {
          fileName: filename,
          reportDiagnostics: true,
          compilerOptions: {
            target: ts.ScriptTarget.ES2020,
            module: ts.ModuleKind.ESNext,
          },
        });
        expect(result.diagnostics || []).toEqual([]);
      };

      it("handles multipart/form-data in fetch and next-fetch clients", () => {
        for (const config of [
          { enabled: true, type: "fetch" } as IConfigClientGeneration,
          { enabled: true, type: "fetch", next: true } as IConfigClientGeneration,
        ]) {
          const code = generateFetchClient([formDataEndpoint], config);
          expect(code).toContain("function toFormData(data: any, encoding?: Record<string, string>): FormData");
          expect(code).toContain("data: IuploadDocumentDTO | FormData;");
          expect(code).toContain("const formData = toFormData(data);");
          expect(code).toContain("body: formData,");
          expect(code).not.toContain("JSON.stringify(data)");
          expect(code).toContain("options.body instanceof FormData");
          expect(code).toContain("headers.delete('content-type');");
          assertValidTypeScript(code, "fetch-formdata.ts");
        }
      });

      it("handles multipart/form-data in axios, react-query, swr, and rtk-query", () => {
        const axiosCode = generateAxiosClient([formDataEndpoint], {
          enabled: true,
          type: "axios",
        });
        expect(axiosCode).toContain("function toFormData(data: any, encoding?: Record<string, string>): FormData");
        expect(axiosCode).toContain("data: IuploadDocumentDTO | FormData;");
        expect(axiosCode).toContain("const payload = toFormData(data);");
        expect(axiosCode).toContain("'Content-Type': 'multipart/form-data'");
        expect(axiosCode).toMatch(/this\.client\.post<T>\(\s*_url,\s*payload,\s*config/);
        assertValidTypeScript(axiosCode, "axios-formdata.ts");

        const rqHooks = generateReactQueryHooks([formDataEndpoint], {
          enabled: true,
          type: "react-query",
        });
        expect(rqHooks).toContain("data: IuploadDocumentDTO | FormData;");
        assertValidTypeScript(rqHooks, "rq-formdata.ts");

        const swrHooks = generateSWRHooks([formDataEndpoint], {
          enabled: true,
          type: "swr",
          swr: { mutations: true },
        });
        expect(swrHooks).toContain("data: IuploadDocumentDTO | FormData;");
        assertValidTypeScript(swrHooks, "swr-formdata.ts");

        const rtkCode = generateRTKQuery([formDataEndpoint], {
          enabled: true,
          type: "rtk-query",
        });
        expect(rtkCode).toContain("function toFormData(data: any, encoding?: Record<string, string>): FormData");
        expect(rtkCode).toContain("data: IuploadDocumentDTO | FormData;");
        expect(rtkCode).toContain("const body = toFormData(arg.data);");
        expect(rtkCode).toContain("body,");
        expect(rtkCode).not.toContain("'Content-Type': 'multipart/form-data'");
        assertValidTypeScript(rtkCode, "rtk-formdata.ts");
      });

      it("serializes FormData fields, encoding Blobs, nested binaries, and passes through FormData at runtime", async () => {
        const encodedFormEndpoint: EndpointInfo = {
          ...formDataEndpoint,
          requestBody: {
            ...formDataEndpoint.requestBody!,
            encoding: { metadata: "application/json" },
          },
        };
        const code = generateFetchClient([encodedFormEndpoint], {
          enabled: true,
          type: "fetch",
        });
        const transpiled = ts.transpileModule(code, {
          compilerOptions: {
            target: ts.ScriptTarget.ES2020,
            module: ts.ModuleKind.CommonJS,
          },
        }).outputText;

        const fnMatch = transpiled.match(
          /function toFormData\(data, encoding\)\s*\{[\s\S]*?\n\}/
        );
        expect(fnMatch).toBeTruthy();

        const runToFormData = new Function(`${fnMatch![0]}\nreturn toFormData;`)();
        const bytes = new Uint8Array([1, 2, 3]);
        const result: FormData = runToFormData(
          {
            primaryFile: new Blob(["pdf"]),
            attachments: [new Blob(["a"]), new Blob(["b"])],
            title: "Report",
            metadata: { department: "Finance", tags: ["2026"] },
            nested: { raw: bytes, label: "ok" },
            optionalMissing: undefined,
          },
          { metadata: "application/json" }
        );

        expect(result).toBeInstanceOf(FormData);
        expect(result.get("title")).toBe("Report");
        const metadataPart = result.get("metadata") as Blob;
        expect(metadataPart).toBeInstanceOf(Blob);
        expect(metadataPart.type).toBe("application/json");
        expect(await metadataPart.text()).toBe(
          JSON.stringify({ department: "Finance", tags: ["2026"] })
        );
        expect(result.get("nested[raw]")).toBeInstanceOf(Blob);
        expect(result.get("nested[label]")).toBe("ok");
        expect(result.has("optionalMissing")).toBe(false);
        expect(result.get("primaryFile")).toBeInstanceOf(Blob);
        expect(result.getAll("attachments")).toHaveLength(2);

        // Primitive / null inputs must not throw or append character keys
        expect([...runToFormData(null as any).keys()]).toEqual([]);
        expect([...runToFormData("abc" as any).keys()]).toEqual([]);

        const existing = new FormData();
        existing.append("title", "AlreadyBuilt");
        expect(runToFormData(existing)).toBe(existing);
      });

      it("handles application/x-www-form-urlencoded across fetch, axios, and rtk-query", () => {
        const fetchCode = generateFetchClient([urlEncodedEndpoint], {
          enabled: true,
          type: "fetch",
        });
        expect(fetchCode).toContain("function toURLSearchParams(data: any): URLSearchParams");
        expect(fetchCode).toContain("data: IsubmitFormDTO | URLSearchParams;");
        expect(fetchCode).toContain("body: toURLSearchParams(data),");
        expect(fetchCode).toContain("'Content-Type', 'application/x-www-form-urlencoded'");
        assertValidTypeScript(fetchCode, "fetch-urlencoded.ts");

        const axiosCode = generateAxiosClient([urlEncodedEndpoint], {
          enabled: true,
          type: "axios",
        });
        expect(axiosCode).toContain("function toURLSearchParams(data: any): URLSearchParams");
        expect(axiosCode).toContain("const payload = toURLSearchParams(data);");
        expect(axiosCode).toContain("'Content-Type': 'application/x-www-form-urlencoded'");
        expect(axiosCode).toMatch(/this\.client\.post<T>\(\s*_url,\s*payload,\s*config/);
        assertValidTypeScript(axiosCode, "axios-urlencoded.ts");

        const rtkCode = generateRTKQuery([urlEncodedEndpoint], {
          enabled: true,
          type: "rtk-query",
        });
        expect(rtkCode).toContain("function toURLSearchParams(data: any): URLSearchParams");
        expect(rtkCode).toContain("const body = toURLSearchParams(arg.data);");
        expect(rtkCode).toContain("'Content-Type': 'application/x-www-form-urlencoded'");
        expect(rtkCode).toContain("body,");
        assertValidTypeScript(rtkCode, "rtk-urlencoded.ts");
      });

      it("handles application/octet-stream without JSON.stringify across fetch, axios, and rtk-query", () => {
        const fetchCode = generateFetchClient([octetEndpoint], {
          enabled: true,
          type: "fetch",
        });
        expect(fetchCode).not.toContain("JSON.stringify(data)");
        expect(fetchCode).toContain("IuploadBinaryDTO | Blob | ArrayBuffer | Uint8Array");
        expect(fetchCode).toContain("'Content-Type', 'application/octet-stream'");
        assertValidTypeScript(fetchCode, "fetch-octet.ts");

        const axiosCode = generateAxiosClient([octetEndpoint], {
          enabled: true,
          type: "axios",
        });
        expect(axiosCode).toContain("IuploadBinaryDTO | Blob | ArrayBuffer | Uint8Array");
        expect(axiosCode).toContain("'Content-Type': 'application/octet-stream'");
        assertValidTypeScript(axiosCode, "axios-octet.ts");

        const rtkCode = generateRTKQuery([octetEndpoint], {
          enabled: true,
          type: "rtk-query",
        });
        expect(rtkCode).toContain("IuploadBinaryDTO | Blob | ArrayBuffer | Uint8Array");
        expect(rtkCode).toContain("'Content-Type': 'application/octet-stream'");
        expect(rtkCode).toContain("body: arg.data");
        assertValidTypeScript(rtkCode, "rtk-octet.ts");
      });

      it("does not emit FormData or URLSearchParams helpers for JSON-only endpoints", () => {
        for (const code of [
          generateFetchClient([jsonEndpoint], { enabled: true, type: "fetch" }),
          generateAxiosClient([jsonEndpoint], { enabled: true, type: "axios" }),
          generateRTKQuery([jsonEndpoint], { enabled: true, type: "rtk-query" }),
        ]) {
          expect(code).not.toContain("function toFormData");
          expect(code).not.toContain("function toURLSearchParams");
        }
      });

      it("executes generated fetch client end-to-end with FormData, urlencoded, octet-stream, 204, text/plain, query arrays, and GET-with-body", async () => {
        const endpointsForRuntime: EndpointInfo[] = [
          {
            ...formDataEndpoint,
            requestBody: {
              ...formDataEndpoint.requestBody!,
              encoding: { metadata: "application/json" },
            },
          },
          urlEncodedEndpoint,
          octetEndpoint,
          {
            name: "deleteItem",
            method: "delete",
            path: "/items/{item-id}",
            parameters: [{ name: "item-id", in: "path", required: true, type: "string" }],
            responses: { "204": { type: "void" } },
          },
          {
            name: "searchItems",
            method: "get",
            path: "/items",
            parameters: [
              { name: "tag", in: "query", required: false, type: "array" },
              { name: "q", in: "query", required: false, type: "string" },
            ],
            requestBody: { type: "any", required: false },
            responses: { "200": { type: "string" } },
          },
        ];

        const code = generateFetchClient(endpointsForRuntime, {
          enabled: true,
          type: "fetch",
          baseURL: "https://api.test",
        });
        assertValidTypeScript(code, "fetch-e2e.ts");

        const transpiled = ts.transpileModule(code, {
          compilerOptions: {
            target: ts.ScriptTarget.ES2020,
            module: ts.ModuleKind.CommonJS,
          },
        }).outputText;

        const calls: Array<{ url: string; init: RequestInit }> = [];
        let nextResponse: any = {
          ok: true,
          status: 201,
          headers: new Headers({ "content-type": "application/json" }),
          json: async () => ({ id: "1", status: "uploaded" }),
          text: async () => '{"id":"1","status":"uploaded"}',
        };
        const mockFetch = jest.fn(async (url: string, init: RequestInit) => {
          calls.push({ url, init });
          return nextResponse;
        });

        const endpointsMock = {
          uploadDocument: "/documents",
          submitForm: "/form",
          uploadBinary: (petId: number) => `/pet/${petId}/uploadImage`,
          deleteItem: (itemId: string) => `/items/${itemId}`,
          searchItems: "/items",
        };
        const moduleObj = { exports: {} as any };
        const runner = new Function(
          "exports",
          "require",
          "module",
          "fetch",
          transpiled
        );
        runner(
          moduleObj.exports,
          (id: string) => (id === "../endpoints" ? endpointsMock : {}),
          moduleObj,
          mockFetch
        );
        const client = moduleObj.exports;

        client.setApiConfig({
          headers: { "content-type": "application/json", "X-Global": "g1" },
        });

        // 1. multipart/form-data: strips content-type even with global lowercase header, preserves caller Headers
        await client.uploadDocument(
          {
            data: {
              primaryFile: new Blob(["pdf"]),
              title: "Q4",
              metadata: { department: "Finance" },
            },
          },
          { headers: new Headers({ "X-Custom": "c1" }) }
        );
        const fdCall = calls[0];
        expect(fdCall.url).toBe("https://api.test/documents");
        expect(fdCall.init.body).toBeInstanceOf(FormData);
        const fdHeaders = fdCall.init.headers as Headers;
        expect(fdHeaders.get("content-type")).toBeNull();
        expect(fdHeaders.get("x-global")).toBe("g1");
        expect(fdHeaders.get("x-custom")).toBe("c1");
        expect(((fdCall.init.body as FormData).get("metadata") as Blob).type).toBe(
          "application/json"
        );

        // 2. application/x-www-form-urlencoded
        await client.submitForm(
          { data: { a: "1", tags: ["x", "y"] } },
          { headers: new Headers({ "X-Form": "yes" }) }
        );
        const urlEncCall = calls[1];
        expect(urlEncCall.init.body).toBeInstanceOf(URLSearchParams);
        expect((urlEncCall.init.body as URLSearchParams).toString()).toBe("a=1&tags=x&tags=y");
        expect((urlEncCall.init.headers as Headers).get("content-type")).toBe(
          "application/x-www-form-urlencoded"
        );
        expect((urlEncCall.init.headers as Headers).get("x-form")).toBe("yes");

        // 3. application/octet-stream (optional body omitted vs provided)
        const binBlob = new Blob(["raw"]);
        await client.uploadBinary({ url: { petId: 7 }, data: binBlob });
        const octCall = calls[2];
        expect(octCall.init.body).toBe(binBlob);
        expect((octCall.init.headers as Headers).get("content-type")).toBe(
          "application/octet-stream"
        );

        // 4. 204 No Content & hyphenated path param
        nextResponse = {
          ok: true,
          status: 204,
          headers: new Headers(),
          json: async () => {
            throw new SyntaxError("Unexpected end of JSON input");
          },
          text: async () => "",
        };
        const delRes = await client.deleteItem({ url: { "item-id": "abc" } });
        expect(delRes).toBeUndefined();
        expect(calls[3].url).toBe("https://api.test/items/abc");

        // 5. Optional query omitted (no dangling '?'), array query, text/plain response, GET ignores body
        nextResponse = {
          ok: true,
          status: 200,
          headers: new Headers({ "content-type": "text/plain" }),
          json: async () => {
            throw new Error("should not call json()");
          },
          text: async () => "ok-text",
        };
        const emptyQueryRes = await client.searchItems({});
        expect(emptyQueryRes).toBe("ok-text");
        expect(calls[4].url).toBe("https://api.test/items");
        expect(calls[4].init.body).toBeUndefined();

        await client.searchItems({ query: { tag: ["a", "b"], q: "pup" }, data: { ignored: true } });
        expect(calls[5].url).toBe("https://api.test/items?tag=a&tag=b&q=pup");
        expect(calls[5].init.body).toBeUndefined();
      });

      it("executes generated axios client end-to-end with FormData, requestConfig merging, and updateConfig", async () => {
        const code = generateAxiosClient([formDataEndpoint, octetEndpoint], {
          enabled: true,
          type: "axios",
        });
        assertValidTypeScript(code, "axios-e2e.ts");

        const transpiled = ts.transpileModule(code, {
          compilerOptions: {
            target: ts.ScriptTarget.ES2020,
            module: ts.ModuleKind.CommonJS,
          },
        }).outputText;

        const postMock = jest.fn(async () => ({ data: { id: "42", status: "uploaded" } }));
        const fakeAxiosInstance: any = {
          defaults: { headers: { common: { "X-Existing": "1" }, post: {} } },
          interceptors: { response: { use: jest.fn() } },
          post: postMock,
        };
        const axiosMock = {
          default: { create: jest.fn(() => fakeAxiosInstance) },
          create: jest.fn(() => fakeAxiosInstance),
        };
        const endpointsMock = {
          uploadDocument: "/documents",
          uploadBinary: (petId: number) => `/pet/${petId}/uploadImage`,
        };

        const moduleObj = { exports: {} as any };
        const runner = new Function("exports", "require", "module", transpiled);
        runner(
          moduleObj.exports,
          (id: string) => (id === "axios" ? axiosMock : id === "../endpoints" ? endpointsMock : {}),
          moduleObj
        );

        const api = new moduleObj.exports.ApiClient({}, fakeAxiosInstance);
        api.updateConfig({ headers: { Authorization: "Bearer secret" } });
        expect(fakeAxiosInstance.defaults.headers.common).toEqual({
          "X-Existing": "1",
          Authorization: "Bearer secret",
        });
        expect(fakeAxiosInstance.defaults.headers.post).toEqual({});

        const onUploadProgress = jest.fn();
        await api.uploadDocument(
          { data: { primaryFile: new Blob(["pdf"]), title: "T" } },
          { onUploadProgress, headers: { "X-Trace": "t1" } }
        );

        expect(postMock).toHaveBeenCalledTimes(1);
        const [urlArg, bodyArg, cfgArg] = (postMock.mock.calls[0] as unknown) as [string, any, any];
        expect(urlArg).toBe("/documents");
        expect(bodyArg).toBeInstanceOf(FormData);
        expect(cfgArg.headers["Content-Type"]).toBe("multipart/form-data");
        expect(cfgArg.headers["X-Trace"]).toBe("t1");
        expect(cfgArg.onUploadProgress).toBe(onUploadProgress);
      });

      it("executes generated RTK Query query() callbacks for FormData, urlencoded, and octet-stream", () => {
        const code = generateRTKQuery(
          [formDataEndpoint, urlEncodedEndpoint, octetEndpoint],
          { enabled: true, type: "rtk-query" }
        );
        assertValidTypeScript(code, "rtk-e2e.ts");

        const transpiled = ts.transpileModule(code, {
          compilerOptions: {
            target: ts.ScriptTarget.ES2020,
            module: ts.ModuleKind.CommonJS,
          },
        }).outputText;

        let capturedEndpoints: Record<string, any> = {};
        const rtkMock = {
          createApi: (cfg: any) => {
            capturedEndpoints = cfg.endpoints({
              query: (def: any) => def,
              mutation: (def: any) => def,
            });
            return cfg;
          },
          fetchBaseQuery: (cfg: any) => cfg,
        };
        const endpointsMock = {
          uploadDocument: "/documents",
          submitForm: "/form",
          uploadBinary: (petId: number) => `/pet/${petId}/uploadImage`,
        };

        const moduleObj = { exports: {} as any };
        const runner = new Function("exports", "require", "module", transpiled);
        runner(
          moduleObj.exports,
          (id: string) =>
            id === "@reduxjs/toolkit/query/react"
              ? rtkMock
              : id === "../endpoints"
              ? endpointsMock
              : {},
          moduleObj
        );

        const fdQuery = capturedEndpoints.uploadDocument.query({
          data: { primaryFile: new Blob(["x"]), title: "Doc" },
        });
        expect(fdQuery.body).toBeInstanceOf(FormData);
        expect(fdQuery.headers).toBeUndefined();

        const urlQuery = capturedEndpoints.submitForm.query({ data: { k: "v" } });
        expect(urlQuery.body).toBeInstanceOf(URLSearchParams);
        expect(urlQuery.headers).toEqual({
          "Content-Type": "application/x-www-form-urlencoded",
        });

        const binBlob = new Blob(["raw"]);
        const binQuery = capturedEndpoints.uploadBinary.query({
          url: { petId: 5 },
          data: binBlob,
        });
        expect(binQuery.url).toBe("/pet/5/uploadImage");
        expect(binQuery.body).toBe(binBlob);
        expect(binQuery.headers).toEqual({
          "Content-Type": "application/octet-stream",
        });
      });
    });
  });
});
