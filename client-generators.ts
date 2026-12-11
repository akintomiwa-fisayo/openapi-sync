import { Method } from "axios";
import { IConfigClientGeneration } from "./types";
import {
  escapeJsDoc,
  escapeJsTemplateLiteral,
  escapeSingleQuotedJsString,
  sanitizeTsIdentifier,
  serializeJsString,
} from "./helpers";

/**
 * Format an endpoint's JSDoc block with escaped comment-closing sequences.
 */
const buildEndpointJsDoc = (
  endpoint: EndpointInfo,
  indent: string = ""
): string => {
  const lines: string[] = [`${indent}/**`];
  if (endpoint.summary) {
    escapeJsDoc(endpoint.summary)
      .split("\n")
      .forEach((line) => {
        lines.push(`${indent} * ${line}`);
      });
  }
  lines.push(`${indent} * @method ${escapeJsDoc(endpoint.method.toUpperCase())}`);
  lines.push(`${indent} * @path ${escapeJsDoc(endpoint.path)}`);
  if (endpoint.tags && endpoint.tags.length > 0) {
    lines.push(
      `${indent} * @tags ${endpoint.tags.map(escapeJsDoc).join(", ")}`
    );
  }
  lines.push(`${indent} */`);
  return `${lines.join("\n")}\n`;
};

export interface EndpointInfo {
  name: string;
  method: Method;
  path: string;
  summary?: string;
  operationId?: string;
  tags?: string[];
  parameters?: {
    name: string;
    in: "path" | "query" | "header";
    required?: boolean;
    type: string;
  }[];
  requestBody?: {
    type: string;
    required?: boolean;
    /**
     * Media type of the request body as declared in the spec
     * (e.g. "application/json", "multipart/form-data").
     */
    contentType?: string;
    /**
     * Optional per-field Content-Type map extracted from OpenAPI `encoding`
     * (e.g. `{ metadata: "application/json" }`).
     */
    encoding?: Record<string, string>;
  };
  responses?: {
    [statusCode: string]: {
      type: string;
    };
  };
  queryType?: string;
  dtoType?: string;
  responseType?: string;
}

/**
 * Return the request body media type when it is NOT a JSON type.
 *
 * JSON bodies (application/json, application/*+json, wildcards) are already
 * handled by the client's default headers, so `undefined` is returned for them.
 *
 * @param {EndpointInfo} endpoint - Endpoint information
 * @returns {string | undefined} Non-JSON content type, or undefined
 * @internal
 */
export const getNonJsonBodyContentType = (
  endpoint: EndpointInfo
): string | undefined => {
  const contentType = endpoint.requestBody?.contentType?.trim();
  if (!contentType) return undefined;
  const lower = contentType.toLowerCase();
  if (lower.includes("json") || lower.includes("*")) return undefined;
  return contentType;
};

/**
 * Returns true if the media type represents `multipart/form-data`.
 */
export const isFormDataContentType = (contentType?: string): boolean =>
  Boolean(contentType && /^multipart\/form-data\b/i.test(contentType.trim()));

/**
 * Returns true if the media type represents `application/x-www-form-urlencoded`.
 */
export const isUrlEncodedContentType = (contentType?: string): boolean =>
  Boolean(
    contentType &&
      /^application\/x-www-form-urlencoded\b/i.test(contentType.trim())
  );

const ALLOWED_AXIOS_METHODS = new Set([
  "get",
  "post",
  "put",
  "delete",
  "patch",
  "head",
  "options",
]);

const isValidIdentifier = (name: string): boolean =>
  /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(name);

const formatPropKey = (name: string): string =>
  isValidIdentifier(name) ? name : JSON.stringify(name);

const formatPropAccess = (obj: string, name: string): string =>
  isValidIdentifier(name) ? `${obj}.${name}` : `${obj}[${JSON.stringify(name)}]`;

/**
 * Returns true if the media type represents binary file/media content.
 */
export const isBinaryContentType = (contentType?: string): boolean =>
  Boolean(
    contentType &&
      /^(application\/octet-stream|application\/pdf|image\/|audio\/|video\/)\b/i.test(
        contentType.trim()
      )
  );

const getRequestBodyParamOptionalMark = (endpoint: EndpointInfo): string =>
  endpoint.requestBody?.required === false ? "?" : "";

const getJsonEncodingLiteral = (endpoint: EndpointInfo): string | undefined => {
  const encoding = endpoint.requestBody?.encoding;
  if (!encoding) return undefined;
  const jsonEntries = Object.entries(encoding).filter(([, ct]) =>
    /json/i.test(ct)
  );
  if (jsonEntries.length === 0) return undefined;
  return JSON.stringify(Object.fromEntries(jsonEntries));
};

/**
 * Resolves the TypeScript type for a request body parameter, allowing
 * pre-built FormData, URLSearchParams, or binary types alongside the DTO type.
 */
const resolveRequestBodyDataType = (endpoint: EndpointInfo): string => {
  const baseType = endpoint.dtoType || "any";
  const bodyContentType = getNonJsonBodyContentType(endpoint);
  if (baseType !== "any") {
    if (isFormDataContentType(bodyContentType)) {
      return `${baseType} | FormData`;
    }
    if (isUrlEncodedContentType(bodyContentType)) {
      return `${baseType} | URLSearchParams`;
    }
    if (isBinaryContentType(bodyContentType)) {
      return `${baseType} | Blob | ArrayBuffer | Uint8Array`;
    }
  }
  return baseType;
};

const generateToFormDataHelper = (): string => `function toFormData(data: any, encoding?: Record<string, string>): FormData {
  if (typeof FormData !== 'undefined' && data instanceof FormData) return data;
  const formData = new FormData();
  if (data === null || data === undefined || typeof data !== 'object') return formData;
  const isBinary = (v: any): boolean =>
    (typeof Blob !== 'undefined' && v instanceof Blob) ||
    v instanceof ArrayBuffer ||
    ArrayBuffer.isView(v);
  const toBlob = (v: any): Blob =>
    typeof Blob !== 'undefined' && v instanceof Blob ? v : new Blob([v as BlobPart]);
  const containsBinary = (v: any, seen = new WeakSet()): boolean => {
    if (!v || typeof v !== 'object') return false;
    if (isBinary(v) || (typeof FileList !== 'undefined' && v instanceof FileList)) return true;
    if (seen.has(v)) return false;
    seen.add(v);
    if (Array.isArray(v)) return v.some((item) => containsBinary(item, seen));
    return Object.values(v).some((val) => containsBinary(val, seen));
  };
  const appendValue = (key: string, value: any, rootField = false): void => {
    if (value === undefined || value === null) return;
    if (isBinary(value)) {
      formData.append(key, toBlob(value));
    } else if (typeof FileList !== 'undefined' && value instanceof FileList) {
      Array.from(value).forEach((file) => formData.append(key, file));
    } else if (Array.isArray(value)) {
      value.forEach((item, idx) => {
        if (item === undefined || item === null) return;
        if (isBinary(item)) {
          formData.append(key, toBlob(item));
        } else if (item instanceof Date) {
          formData.append(key, item.toISOString());
        } else if (typeof item === 'object') {
          if (containsBinary(item)) {
            appendValue(\`\${key}[\${idx}]\`, item);
          } else {
            formData.append(key, JSON.stringify(item));
          }
        } else {
          formData.append(key, String(item));
        }
      });
    } else if (value instanceof Date) {
      formData.append(key, value.toISOString());
    } else if (typeof value === 'object') {
      if (containsBinary(value)) {
        Object.entries(value).forEach(([k, v]) => appendValue(\`\${key}[\${k}]\`, v));
      } else if (rootField && encoding?.[key] && /json/i.test(encoding[key]) && typeof Blob !== 'undefined') {
        formData.append(key, new Blob([JSON.stringify(value)], { type: encoding[key] }));
      } else {
        formData.append(key, JSON.stringify(value));
      }
    } else {
      formData.append(key, String(value));
    }
  };
  Object.entries(data).forEach(([key, value]) => appendValue(key, value, true));
  return formData;
}

`;

const generateToURLSearchParamsHelper = (): string => `function toURLSearchParams(data: any): URLSearchParams {
  if (typeof URLSearchParams !== 'undefined' && data instanceof URLSearchParams) return data;
  const params = new URLSearchParams();
  if (data === null || data === undefined || typeof data !== 'object') return params;
  Object.entries(data).forEach(([key, value]) => {
    if (value === undefined || value === null) return;
    if (Array.isArray(value)) {
      value.forEach((item) => {
        if (item === undefined || item === null) return;
        params.append(key, typeof item === 'object' ? JSON.stringify(item) : String(item));
      });
    } else if (value instanceof Date) {
      params.append(key, value.toISOString());
    } else if (typeof value === 'object') {
      params.append(key, JSON.stringify(value));
    } else {
      params.append(key, String(value));
    }
  });
  return params;
}

`;

const emitPayloadHelpers = (endpoints: EndpointInfo[]): string => {
  let helpers = "";
  const hasAnyFormData = endpoints.some(
    (e) => e.requestBody && isFormDataContentType(getNonJsonBodyContentType(e))
  );
  const hasAnyUrlEncoded = endpoints.some(
    (e) =>
      e.requestBody && isUrlEncodedContentType(getNonJsonBodyContentType(e))
  );
  if (hasAnyFormData) {
    helpers += generateToFormDataHelper();
  }
  if (hasAnyUrlEncoded) {
    helpers += generateToURLSearchParamsHelper();
  }
  return helpers;
};

/**
 * Generate inline param type definition based on actual parameters
 *
 * Creates a TypeScript type definition string for endpoint parameters,
 * including path, query, and header parameters with proper typing.
 *
 * @param {EndpointInfo["parameters"]} parameters - Array of parameter definitions
 * @returns {string} TypeScript type definition string (e.g., "{ id: string; name?: string }")
 * @internal
 */
const generateInlineParamType = (
  parameters: EndpointInfo["parameters"]
): string => {
  if (!parameters || parameters.length === 0) {
    return "Record<string, any>";
  }

  const pathParams = parameters.filter((p) => p.in === "path");
  const queryParams = parameters.filter((p) => p.in === "query");
  const allParams = [...pathParams, ...queryParams];

  if (allParams.length === 0) {
    return "Record<string, any>";
  }

  const typeMap: Record<string, string> = {
    string: "string",
    number: "number",
    integer: "number",
    boolean: "boolean",
    array: "any[]",
    object: "any",
  };

  const paramTypes = allParams.map((param) => {
    const tsType = typeMap[param.type || "string"] || "any";
    const optional = param.required ? "" : "?";
    return `${formatPropKey(param.name)}${optional}: ${tsType}`;
  });

  return `{ ${paramTypes.join("; ")} }`;
};

/**
 * Filter endpoints based on tags and endpoint names
 *
 * Applies filtering logic to reduce the set of endpoints based on configuration.
 * Supports filtering by OpenAPI tags and specific endpoint operation IDs.
 *
 * @param {EndpointInfo[]} endpoints - Complete array of endpoints to filter
 * @param {IConfigClientGeneration} config - Client generation configuration with filter criteria
 * @returns {EndpointInfo[]} Filtered array of endpoints matching the criteria
 *
 * @example
 * const filtered = filterEndpoints(allEndpoints, { tags: ["users", "pets"] });
 *
 * @public
 */
export const filterEndpoints = (
  endpoints: EndpointInfo[],
  config: IConfigClientGeneration
): EndpointInfo[] => {
  let filtered = endpoints;

  // Filter by tags if specified
  if (config.tags && config.tags.length > 0) {
    const rawTags = Array.isArray(config.tags) ? config.tags : [config.tags];
    const targetTags = rawTags
      .flatMap((t) => (typeof t === "string" ? t.split(",") : []))
      .map((t) => t.trim().toLowerCase())
      .filter((t) => t.length > 0);

    if (targetTags.length > 0) {
      filtered = filtered.filter((endpoint) => {
        if (!endpoint.tags || endpoint.tags.length === 0) return false;
        const epTags = endpoint.tags.map((t) => (t || "").trim().toLowerCase());
        return epTags.some((tag) => targetTags.includes(tag));
      });
    }
  }

  // Filter by endpoint names/operationIds/paths if specified
  if (config.endpoints && config.endpoints.length > 0) {
    const rawEndpoints = Array.isArray(config.endpoints) ? config.endpoints : [config.endpoints];
    const targetEndpoints = rawEndpoints
      .flatMap((e) => (typeof e === "string" ? e.split(",") : []))
      .map((e) => e.trim())
      .filter((e) => e.length > 0);

    if (targetEndpoints.length > 0) {
      const normalize = (s?: string) => (s || "").toLowerCase().replace(/[-_/\s]/g, "");

      filtered = filtered.filter((endpoint) => {
        const epName = endpoint.name || "";
        const epOpId = endpoint.operationId || "";
        const epPath = endpoint.path || "";

        return targetEndpoints.some((target) => {
          // 1. Exact match
          if (epName === target || epOpId === target || epPath === target) return true;

          // 2. Case-insensitive match
          const lowerTarget = target.toLowerCase();
          if (
            epName.toLowerCase() === lowerTarget ||
            epOpId.toLowerCase() === lowerTarget ||
            epPath.toLowerCase() === lowerTarget
          ) {
            return true;
          }

          // 3. Normalized match
          const normTarget = normalize(target);
          if (normTarget.length > 0) {
            if (
              normalize(epName) === normTarget ||
              normalize(epOpId) === normTarget ||
              normalize(epPath) === normTarget
            ) {
              return true;
            }
          }

          return false;
        });
      });
    }
  }

  return filtered;
};

/**
 * Generate URL path with parameter substitution
 *
 * Converts OpenAPI path parameters (e.g., /users/{id}) to JavaScript template
 * literals with variable substitution (e.g., `/users/${url.id}`).
 *
 * @param {string} path - OpenAPI path with curly brace parameters
 * @param {boolean} hasParams - Whether the endpoint has any parameters
 * @returns {string} JavaScript template literal string for the path
 *
 * @example
 * generateUrlPath("/users/{id}/posts/{postId}", true)
 * // Returns: "`/users/${url.id}/posts/${url.postId}`"
 *
 * @public
 */
export const generateUrlPath = (path: string, hasParams: boolean): string => {
  if (!hasParams) {
    return `\`${escapeJsTemplateLiteral(path)}\``;
  }

  let convertedPath = "";
  const paramRegex = /\{([^}]+)\}/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = paramRegex.exec(path)) !== null) {
    if (match.index > 0 && path[match.index - 1] === "$") {
      convertedPath += escapeJsTemplateLiteral(
        path.slice(lastIndex, paramRegex.lastIndex)
      );
      lastIndex = paramRegex.lastIndex;
      continue;
    }
    if (match.index > lastIndex) {
      convertedPath += escapeJsTemplateLiteral(
        path.slice(lastIndex, match.index)
      );
    }
    convertedPath += `\${${formatPropAccess("params", match[1])}}`;
    lastIndex = paramRegex.lastIndex;
  }
  if (lastIndex < path.length) {
    convertedPath += escapeJsTemplateLiteral(path.slice(lastIndex));
  }
  return `\`${convertedPath}\``;
};

/**
 * Build the endpoint URL expression for generated client methods.
 *
 * When `endpoints.value.type` is `"object"`, generated endpoint exports have the shape
 * `{ method, operationId, url, tags }`, so the underlying URL string or path builder
 * function lives on `.url`. Otherwise the export itself is the string or function.
 */
const buildEndpointUrlExpression = (
  endpointRef: string,
  pathParams: NonNullable<EndpointInfo["parameters"]>,
  paramPrefix: string,
  isObjectEndpoint: boolean
): string => {
  const target = isObjectEndpoint ? `${endpointRef}.url` : endpointRef;
  if (pathParams.length > 0) {
    const objName = paramPrefix.replace(/\.$/, "");
    const paramArgs = pathParams
      .map((p) => formatPropAccess(objName, p.name))
      .join(", ");
    return `${target}(${paramArgs})`;
  }
  return target;
};

/**
 * Resolves the return type for an endpoint based on configuration
 *
 * @param {EndpointInfo} endpoint - The endpoint info
 * @param {IConfigClientGeneration} config - Client generation configuration
 * @returns {string} The resolved return type
 * @public
 */
export const resolveEndpointReturnType = (
  endpoint: EndpointInfo,
  config: IConfigClientGeneration
): string => {
  const baseType = endpoint.responseType || "any";
  const returnTypeConfig = config.returnType;

  if (!returnTypeConfig) {
    return baseType;
  }

  // 1. String template: e.g. "${type} | undefined" or "${responseType} | undefined"
  if (typeof returnTypeConfig === "string") {
    return returnTypeConfig
      .replace(/\$\{type\}/g, baseType)
      .replace(/\$\{responseType\}/g, baseType);
  }

  // 2. Object with format function
  if (typeof returnTypeConfig.format === "function") {
    const formatted = returnTypeConfig.format({
      endpoint: endpoint.name,
      method: endpoint.method,
      path: endpoint.path,
      defaultType: baseType,
    });
    if (formatted) return formatted;
  }

  // 3. Object with overrides map: e.g. { "findPetsByTags": "IfindPetsByTags200Response | undefined" }
  if (returnTypeConfig.overrides) {
    const override =
      returnTypeConfig.overrides[endpoint.name] ||
      (endpoint.operationId ? returnTypeConfig.overrides[endpoint.operationId] : undefined) ||
      returnTypeConfig.overrides[endpoint.path];
    if (override) return override;
  }

  // 4. Object with template: e.g. { template: "${type} | undefined" }
  if (returnTypeConfig.template) {
    return returnTypeConfig.template
      .replace(/\$\{type\}/g, baseType)
      .replace(/\$\{responseType\}/g, baseType);
  }

  return baseType;
};

/**
 * Generate Fetch API client code
 *
 * Creates a type-safe Fetch API client with functions for each endpoint.
 * Includes support for authentication, error handling, and request/response typing.
 *
 * @param {EndpointInfo[]} endpoints - Array of endpoint information to generate client methods for
 * @param {IConfigClientGeneration} config - Client generation configuration (baseURL, auth, etc.)
 * @param {boolean} [exportAsDefault=false] - If true, also exports all functions as a default object
 * @param {"string" | "object"} [endpointValueType="string"] - Endpoint export shape from `endpoints.value.type`
 * @returns {string} Complete TypeScript code for the Fetch API client
 *
 * @example
 * const clientCode = generateFetchClient(endpoints, {
 *   baseURL: "https://api.example.com",
 *   auth: { type: "bearer" }
 * }, false);
 *
 * @public
 */
export const generateFetchClient = (
  endpoints: EndpointInfo[],
  config: IConfigClientGeneration,
  exportAsDefault: boolean = false,
  endpointValueType: "string" | "object" = "string"
): string => {
  const isNext = Boolean(config.next || (config as any).type === "next-fetch");
  const isObjectEndpoint = endpointValueType === "object";
  const baseURL = typeof config.baseURL === "string" ? config.baseURL : "";
  const authConfig = config.auth;

  let content = isNext ? `// Generated Next.js Fetch Client\n` : `// Generated Fetch API Client\n`;
  content += `// This file was auto-generated. Add custom code in the marked sections.\n\n`;

  // Generate types import
  const uniqueTypes = new Set<string>();
  endpoints.forEach((endpoint) => {
    if (endpoint.queryType) uniqueTypes.add(endpoint.queryType);
    if (endpoint.dtoType) uniqueTypes.add(endpoint.dtoType);
    if (endpoint.responseType) uniqueTypes.add(endpoint.responseType);
  });
  if (uniqueTypes.size > 0) {
    content += `import type {\n`;
    uniqueTypes.forEach((type) => {
      content += `  ${type},\n`;
    });
    content += `} from '../types';\n\n`;
  }

  // Generate endpoints import with aliases to avoid naming conflicts
  content += `import {\n`;
  endpoints.forEach((endpoint) => {
    const safeName = sanitizeTsIdentifier(endpoint.name, "endpoint");
    content += `  ${safeName} as ${safeName}_endpoint,\n`;
  });
  content += `} from '../endpoints';\n\n`;

  if (isNext) {
    content += `export interface NextFetchRequestConfig {\n`;
    content += `  revalidate?: number | false;\n`;
    content += `  tags?: string[];\n`;
    content += `}\n\n`;
    content += `export interface NextFetchOptions {\n`;
    content += `  cache?: RequestCache;\n`;
    content += `  next?: NextFetchRequestConfig;\n`;
    content += `  headers?: Record<string, string>;\n`;
    content += `}\n\n`;
  }

  // Generate config interface
  content += `export interface ApiConfig {\n`;
  content += `  baseURL?: string;\n`;
  content += `  headers?: Record<string, string>;\n`;
  if (isNext) {
    content += `  cache?: RequestCache;\n`;
    content += `  next?: NextFetchRequestConfig;\n`;
  }
  if (authConfig) {
    content += `  auth?: {\n`;
    if (authConfig.type === "bearer") {
      content += `    token?: string;\n`;
    } else if (authConfig.type === "basic") {
      content += `    username?: string;\n`;
      content += `    password?: string;\n`;
    } else if (authConfig.type === "apiKey") {
      content += `    apiKey?: string;\n`;
    }
    content += `  };\n`;
  }
  content += `}\n\n`;

  // Generate global config
  content += `let globalConfig: ApiConfig = {\n`;
  content += `  baseURL: ${serializeJsString(baseURL)},\n`;
  content += `};\n\n`;

  content += `export const setApiConfig = (config: Partial<ApiConfig>) => {\n`;
  content += `  globalConfig = { ...globalConfig, ...config };\n`;
  content += `};\n\n`;

  // Generate error class if enabled
  if (config.errorHandling?.generateErrorClasses) {
    content += `export class ApiError extends Error {\n`;
    content += `  constructor(\n`;
    content += `    message: string,\n`;
    content += `    public statusCode: number,\n`;
    content += `    public response?: any\n`;
    content += `  ) {\n`;
    content += `    super(message);\n`;
    content += `    this.name = 'ApiError';\n`;
    content += `  }\n`;
    content += `}\n\n`;
  }

  // Emit FormData / URLSearchParams serialization helpers if any endpoint needs them
  content += emitPayloadHelpers(endpoints);

  // Generate helper function
  content += `async function fetchAPI<T>(\n`;
  content += `  url: string,\n`;
  content += isNext
    ? `  options: RequestInit & { next?: NextFetchRequestConfig } = {}\n`
    : `  options: RequestInit = {}\n`;
  content += `): Promise<T> {\n`;
  content += `  const headers = new Headers();\n`;
  content += `  headers.set('Content-Type', 'application/json');\n`;
  content += `  if (globalConfig.headers) {\n`;
  content += `    Object.entries(globalConfig.headers).forEach(([k, v]) => {\n`;
  content += `      if (v !== undefined) headers.set(k, v);\n`;
  content += `    });\n`;
  content += `  }\n`;
  content += `  if (options.headers) {\n`;
  content += `    new Headers(options.headers).forEach((v, k) => {\n`;
  content += `      headers.set(k, v);\n`;
  content += `    });\n`;
  content += `  }\n\n`;
  content += `  if (typeof FormData !== 'undefined' && options.body instanceof FormData) {\n`;
  content += `    headers.delete('content-type');\n`;
  content += `  }\n\n`;

  if (authConfig) {
    if (authConfig.type === "bearer") {
      content += `  if (globalConfig.auth?.token) {\n`;
      content += `    headers.set('Authorization', \`Bearer \${globalConfig.auth.token}\`);\n`;
      content += `  }\n\n`;
    } else if (authConfig.type === "basic") {
      content += `  if (globalConfig.auth?.username && globalConfig.auth?.password) {\n`;
      content += `    const credentials = btoa(\`\${globalConfig.auth.username}:\${globalConfig.auth.password}\`);\n`;
      content += `    headers.set('Authorization', \`Basic \${credentials}\`);\n`;
      content += `  }\n\n`;
    } else if (authConfig.type === "apiKey") {
      const authKeyName = authConfig.name || "X-API-Key";
      if (authConfig.in === "header" || !authConfig.in) {
        content += `  if (globalConfig.auth?.apiKey) {\n`;
        content += `    headers.set('${escapeSingleQuotedJsString(authKeyName)}', globalConfig.auth.apiKey);\n`;
        content += `  }\n\n`;
      }
    }
  }

  if (isNext) {
    content += `  const nextConfig = options.next || globalConfig.next;\n`;
    content += `  const cacheConfig = options.cache || globalConfig.cache;\n`;
    content += `  const response = await fetch(\`\${globalConfig.baseURL}\${url}\`, {\n`;
    content += `    ...options,\n`;
    content += `    headers,\n`;
    content += `    ...(cacheConfig ? { cache: cacheConfig } : {}),\n`;
    content += `    ...(nextConfig ? { next: nextConfig } : {}),\n`;
    content += `  });\n\n`;
  } else {
    content += `  const response = await fetch(\`\${globalConfig.baseURL}\${url}\`, {\n`;
    content += `    ...options,\n`;
    content += `    headers,\n`;
    content += `  });\n\n`;
  }

  content += `  if (!response.ok) {\n`;
  if (config.errorHandling?.generateErrorClasses) {
    content += `    const errorData = await response.json().catch(() => ({}));\n`;
    content += `    throw new ApiError(\n`;
    content += `      errorData.message || response.statusText,\n`;
    content += `      response.status,\n`;
    content += `      errorData\n`;
    content += `    );\n`;
  } else {
    content += `    throw new Error(\`HTTP error! status: \${response.status}\`);\n`;
  }
  content += `  }\n\n`;

  content += `  if (\n`;
  content += `    response.status === 204 ||\n`;
  content += `    response.status === 205 ||\n`;
  content += `    response.headers.get('content-length') === '0'\n`;
  content += `  ) {\n`;
  content += `    return undefined as T;\n`;
  content += `  }\n\n`;
  content += `  const contentType = response.headers.get('content-type') || '';\n`;
  content += `  if (contentType.includes('application/json') || contentType.includes('+json')) {\n`;
  content += `    return response.json();\n`;
  content += `  }\n`;
  content += `  if (contentType.startsWith('text/')) {\n`;
  content += `    return (await response.text()) as unknown as T;\n`;
  content += `  }\n`;
  content += `  const text = await response.text();\n`;
  content += `  if (!text) return undefined as T;\n`;
  content += `  try {\n`;
  content += `    return JSON.parse(text) as T;\n`;
  content += `  } catch {\n`;
  content += `    return text as unknown as T;\n`;
  content += `  }\n`;
  content += `}\n\n`;

  // Generate endpoint functions
  endpoints.forEach((endpoint) => {
    const funcName = sanitizeTsIdentifier(endpoint.name, "endpoint");
    const pathParams =
      endpoint.parameters?.filter((p) => p.in === "path") || [];
    const queryParams =
      endpoint.parameters?.filter((p) => p.in === "query") || [];
    const hasPathParams = pathParams.length > 0;
    const hasQueryParams = queryParams.length > 0;
    const allQueryOptional =
      hasQueryParams && queryParams.every((p) => !p.required);
    const hasBody = !!endpoint.requestBody;
    const methodUpper = endpoint.method.toUpperCase();
    const safeMethodUpper = escapeSingleQuotedJsString(methodUpper);
    const canHaveBody =
      hasBody && methodUpper !== "GET" && methodUpper !== "HEAD";
    const hasParams = hasPathParams || hasQueryParams || hasBody;
    const resolvedReturnType = resolveEndpointReturnType(endpoint, config);
    const optionsType = isNext ? "NextFetchOptions" : "RequestInit";

    // Generate function signature
    content += buildEndpointJsDoc(endpoint);

    content += `export async function ${funcName}<T = ${resolvedReturnType}>(`;

    // Build structured params type
    if (hasParams) {
      content += `params: {\n`;

      if (hasPathParams) {
        content += `  url: {\n`;
        pathParams.forEach((param) => {
          const typeMap: Record<string, string> = {
            string: "string",
            number: "number",
            integer: "number",
            boolean: "boolean",
            array: "any[]",
            object: "any",
          };
          const tsType = typeMap[param.type || "string"] || "any";
          const optional = param.required ? "" : "?";
          content += `    ${formatPropKey(param.name)}${optional}: ${tsType};\n`;
        });
        content += `  };\n`;
      }

      if (hasQueryParams) {
        const qOpt = allQueryOptional ? "?" : "";
        content += `  query${qOpt}: ${endpoint.queryType || "Record<string, any>"};\n`;
      }

      if (hasBody) {
        const dOpt = getRequestBodyParamOptionalMark(endpoint);
        content += `  data${dOpt}: ${resolveRequestBodyDataType(endpoint)};\n`;
      }

      content += `}, options?: ${optionsType}): Promise<T> {\n`;
    } else {
      content += `options?: ${optionsType}): Promise<T> {\n`;
    }

    // Destructure params if needed
    if (hasParams) {
      const destructuredParts: string[] = [];
      if (hasPathParams) destructuredParts.push("url");
      if (hasQueryParams) destructuredParts.push("query");
      if (hasBody) destructuredParts.push("data");
      content += `  const { ${destructuredParts.join(", ")} } = params;\n`;
    }

    // Build URL using imported endpoint function
    const urlExpression = buildEndpointUrlExpression(
      `${funcName}_endpoint`,
      pathParams,
      "url.",
      isObjectEndpoint
    );

    if (hasQueryParams) {
      content += `  const queryParams = new URLSearchParams();\n`;
      if (allQueryOptional) {
        content += `  if (query) {\n`;
      }
      const qIndent = allQueryOptional ? "    " : "  ";
      queryParams.forEach((param) => {
        const qAccess = formatPropAccess("query", param.name);
        const escapedName = escapeSingleQuotedJsString(param.name);
        if (param.required) {
          content += `${qIndent}if (Array.isArray(${qAccess})) {\n`;
          content += `${qIndent}  (${qAccess} as any[]).forEach((v) => { if (v !== undefined && v !== null) queryParams.append('${escapedName}', String(v)); });\n`;
          content += `${qIndent}} else {\n`;
          content += `${qIndent}  queryParams.append('${escapedName}', String(${qAccess}));\n`;
          content += `${qIndent}}\n`;
        } else {
          content += `${qIndent}if (${qAccess} !== undefined && ${qAccess} !== null) {\n`;
          content += `${qIndent}  if (Array.isArray(${qAccess})) {\n`;
          content += `${qIndent}    (${qAccess} as any[]).forEach((v) => { if (v !== undefined && v !== null) queryParams.append('${escapedName}', String(v)); });\n`;
          content += `${qIndent}  } else {\n`;
          content += `${qIndent}    queryParams.append('${escapedName}', String(${qAccess}));\n`;
          content += `${qIndent}  }\n`;
          content += `${qIndent}}\n`;
        }
      });
      if (allQueryOptional) {
        content += `  }\n`;
      }
      content += `  const _baseUrl = ${urlExpression};\n`;
      content += `  const _queryString = queryParams.toString();\n`;
      content += `  const _url = _queryString ? \`\${_baseUrl}\${_baseUrl.includes('?') ? '&' : '?'}\${_queryString}\` : _baseUrl;\n`;
    } else {
      content += `  const _url = ${urlExpression};\n`;
    }

    // Make request
    const bodyContentType = canHaveBody
      ? getNonJsonBodyContentType(endpoint)
      : undefined;
    const jsonEncodingLiteral = getJsonEncodingLiteral(endpoint);
    const toFormDataCall = jsonEncodingLiteral
      ? `toFormData(data, ${jsonEncodingLiteral})`
      : `toFormData(data)`;

    if (canHaveBody && isFormDataContentType(bodyContentType)) {
      if (endpoint.requestBody?.required === false) {
        content += `  const formData = data !== undefined ? ${toFormDataCall} : undefined;\n`;
        content += `  return fetchAPI<T>(_url, {\n`;
        content += `    method: '${safeMethodUpper}',\n`;
        content += `    ...(options || {}),\n`;
        content += `    ...(formData !== undefined ? { body: formData } : {}),\n`;
        content += `  });\n`;
      } else {
        content += `  const formData = ${toFormDataCall};\n`;
        content += `  return fetchAPI<T>(_url, {\n`;
        content += `    method: '${safeMethodUpper}',\n`;
        content += `    ...(options || {}),\n`;
        content += `    body: formData,\n`;
        content += `  });\n`;
      }
    } else if (canHaveBody && isUrlEncodedContentType(bodyContentType)) {
      content += `  const requestHeaders = new Headers(options?.headers);\n`;
      content += `  if (data !== undefined && !requestHeaders.has('content-type')) {\n`;
      content += `    requestHeaders.set('Content-Type', 'application/x-www-form-urlencoded');\n`;
      content += `  }\n`;
      content += `  return fetchAPI<T>(_url, {\n`;
      content += `    method: '${safeMethodUpper}',\n`;
      content += `    ...(options || {}),\n`;
      content += `    headers: requestHeaders,\n`;
      if (endpoint.requestBody?.required === false) {
        content += `    ...(data !== undefined ? { body: toURLSearchParams(data) } : {}),\n`;
      } else {
        content += `    body: toURLSearchParams(data),\n`;
      }
      content += `  });\n`;
    } else if (canHaveBody && bodyContentType) {
      content += `  const requestHeaders = new Headers(options?.headers);\n`;
      content += `  if (data !== undefined && !requestHeaders.has('content-type')) {\n`;
      content += `    requestHeaders.set('Content-Type', '${escapeSingleQuotedJsString(bodyContentType)}');\n`;
      content += `  }\n`;
      content += `  return fetchAPI<T>(_url, {\n`;
      content += `    method: '${safeMethodUpper}',\n`;
      content += `    ...(options || {}),\n`;
      content += `    headers: requestHeaders,\n`;
      if (endpoint.requestBody?.required === false) {
        content += `    ...(data !== undefined ? { body: data as unknown as BodyInit } : {}),\n`;
      } else {
        content += `    body: data as unknown as BodyInit,\n`;
      }
      content += `  });\n`;
    } else {
      content += `  return fetchAPI<T>(_url, {\n`;
      content += `    method: '${safeMethodUpper}',\n`;
      content += `    ...(options || {}),\n`;
      if (canHaveBody) {
        if (endpoint.requestBody?.required === false) {
          content += `    ...(data !== undefined ? { body: JSON.stringify(data) } : {}),\n`;
        } else {
          content += `    body: JSON.stringify(data),\n`;
        }
      }
      content += `  });\n`;
    }
    content += `}\n\n`;
  });

  // Add default export if requested (for folder-split mode)
  if (exportAsDefault) {
    content += `// Export all functions as a default object\n`;
    content += `const apiClient = {\n`;
    content += `  setApiConfig,\n`;
    endpoints.forEach((endpoint) => {
      content += `  ${sanitizeTsIdentifier(endpoint.name, "endpoint")},\n`;
    });
    content += `};\n\n`;
    content += `export default apiClient;\n`;
  }

  return content;
};

/**
 * Generate Axios client code
 *
 * Creates a type-safe Axios client class with methods for each endpoint.
 * Includes support for authentication interceptors, error handling, and configurable instances.
 * Can export either a singleton instance or just the class definition.
 *
 * @param {EndpointInfo[]} endpoints - Array of endpoint information to generate client methods for
 * @param {IConfigClientGeneration} config - Client generation configuration (baseURL, auth, etc.)
 * @param {boolean} [exportOnlyClass=false] - If true, exports only the class; if false, exports a singleton instance
 * @param {"string" | "object"} [endpointValueType="string"] - Endpoint export shape from `endpoints.value.type`
 * @returns {string} Complete TypeScript code for the Axios client
 *
 * @example
 * const clientCode = generateAxiosClient(endpoints, {
 *   baseURL: "https://api.example.com",
 *   auth: { type: "bearer" }
 * }, false);
 *
 * @public
 */
export const generateAxiosClient = (
  endpoints: EndpointInfo[],
  config: IConfigClientGeneration,
  exportOnlyClass: boolean = false,
  endpointValueType: "string" | "object" = "string"
): string => {
  const baseURL = typeof config.baseURL === "string" ? config.baseURL : "";
  const authConfig = config.auth;
  const isObjectEndpoint = endpointValueType === "object";

  let content = `// Generated Axios API Client\n`;
  content += `// This file was auto-generated. Add custom code in the marked sections.\n\n`;

  content += `import axios, { AxiosInstance, AxiosRequestConfig, AxiosResponse } from 'axios';\n\n`;

  // Generate types import
  const uniqueTypes = new Set<string>();
  endpoints.forEach((endpoint) => {
    if (endpoint.queryType) uniqueTypes.add(endpoint.queryType);
    if (endpoint.dtoType) uniqueTypes.add(endpoint.dtoType);
    if (endpoint.responseType) uniqueTypes.add(endpoint.responseType);
  });
  if (uniqueTypes.size > 0) {
    content += `import type {\n`;
    uniqueTypes.forEach((type) => {
      content += `  ${type},\n`;
    });
    content += `} from '../types';\n\n`;
  }

  // Generate endpoints import
  content += `import {\n`;
  endpoints.forEach((endpoint) => {
    content += `  ${sanitizeTsIdentifier(endpoint.name, "endpoint")},\n`;
  });
  content += `} from '../endpoints';\n\n`;

  // Generate config interface
  content += `export interface ApiConfig {\n`;
  content += `  baseURL?: string;\n`;
  content += `  headers?: Record<string, string>;\n`;
  content += `  timeout?: number;\n`;
  content += `  axiosInstance?: AxiosInstance;\n`;
  content += `}\n\n`;

  // Generate error class if enabled
  if (config.errorHandling?.generateErrorClasses) {
    content += `export class ApiError extends Error {\n`;
    content += `  constructor(\n`;
    content += `    message: string,\n`;
    content += `    public statusCode: number,\n`;
    content += `    public response?: any\n`;
    content += `  ) {\n`;
    content += `    super(message);\n`;
    content += `    this.name = 'ApiError';\n`;
    content += `  }\n`;
    content += `}\n\n`;
  }

  // Emit FormData / URLSearchParams serialization helpers if any endpoint needs them
  content += emitPayloadHelpers(endpoints);

  // Create axios instance
  content += `export class ApiClient {\n`;
  content += `  protected client: AxiosInstance;\n\n`;

  content += `  constructor(config: ApiConfig = {}, customClient?: AxiosInstance) {\n`;
  content += `    this.client = customClient || config.axiosInstance || axios.create({\n`;
  content += `      baseURL: config.baseURL || ${serializeJsString(baseURL)},\n`;
  content += `      timeout: config.timeout || 30000,\n`;
  content += `      headers: {\n`;
  content += `        'Content-Type': 'application/json',\n`;
  content += `        ...config.headers,\n`;
  content += `      },\n`;
  content += `    });\n\n`;

  content += `    this.setupInterceptors();\n`;
  content += `  }\n\n`;

  content += `  protected setupInterceptors(): void {\n`;
  content += `    // Response interceptor for error handling\n`;
  content += `    this.client.interceptors.response.use(\n`;
  content += `      (response) => response,\n`;
  content += `      (error) => {\n`;
  if (config.errorHandling?.generateErrorClasses) {
    content += `        const message = error.response?.data?.message || error.message;\n`;
    content += `        const statusCode = error.response?.status || 500;\n`;
    content += `        throw new ApiError(message, statusCode, error.response?.data);\n`;
  } else {
    content += `        return Promise.reject(error);\n`;
  }
  content += `      }\n`;
  content += `    );\n`;
  content += `  }\n\n`;

  content += `  public get axiosInstance(): AxiosInstance {\n`;
  content += `    return this.client;\n`;
  content += `  }\n\n`;

  content += `  public get instance(): AxiosInstance {\n`;
  content += `    return this.client;\n`;
  content += `  }\n\n`;

  content += `  updateConfig(config: Partial<ApiConfig>) {\n`;
  content += `    const { axiosInstance, headers, ...rest } = config;\n`;
  content += `    if (axiosInstance) {\n`;
  content += `      this.client = axiosInstance;\n`;
  content += `    }\n`;
  content += `    Object.assign(this.client.defaults, rest);\n`;
  content += `    if (headers) {\n`;
  content += `      if (this.client.defaults.headers?.common) {\n`;
  content += `        Object.assign(this.client.defaults.headers.common, headers);\n`;
  content += `      } else {\n`;
  content += `        this.client.defaults.headers = {\n`;
  content += `          ...(this.client.defaults.headers || {}),\n`;
  content += `          ...headers,\n`;
  content += `        } as any;\n`;
  content += `      }\n`;
  content += `    }\n`;
  content += `  }\n\n`;

  // Generate endpoint methods
  endpoints.forEach((endpoint) => {
    const funcName = sanitizeTsIdentifier(endpoint.name, "endpoint");
    const pathParams =
      endpoint.parameters?.filter((p) => p.in === "path") || [];
    const queryParams =
      endpoint.parameters?.filter((p) => p.in === "query") || [];
    const hasPathParams = pathParams.length > 0;
    const hasQueryParams = queryParams.length > 0;
    const allQueryOptional =
      hasQueryParams && queryParams.every((p) => !p.required);
    const hasBody = !!endpoint.requestBody;
    const resolvedReturnType = resolveEndpointReturnType(endpoint, config);

    // Generate function signature
    content += buildEndpointJsDoc(endpoint, "  ");

    content += `  async ${funcName}<T = ${resolvedReturnType}>(`;

    // Build structured params type
    if (hasPathParams || hasQueryParams || hasBody) {
      content += `params: {\n`;

      if (hasPathParams) {
        content += `    url: {\n`;
        pathParams.forEach((param) => {
          const typeMap: Record<string, string> = {
            string: "string",
            number: "number",
            integer: "number",
            boolean: "boolean",
            array: "any[]",
            object: "any",
          };
          const tsType = typeMap[param.type || "string"] || "any";
          const optional = param.required ? "" : "?";
          content += `      ${formatPropKey(param.name)}${optional}: ${tsType};\n`;
        });
        content += `    };\n`;
      }

      if (hasQueryParams) {
        const qOpt = allQueryOptional ? "?" : "";
        content += `    query${qOpt}: ${
          endpoint.queryType || "Record<string, any>"
        };\n`;
      }

      if (hasBody) {
        const dOpt = getRequestBodyParamOptionalMark(endpoint);
        content += `    data${dOpt}: ${resolveRequestBodyDataType(endpoint)};\n`;
      }

      content += `  }, requestConfig?: AxiosRequestConfig`;
    } else {
      content += `requestConfig?: AxiosRequestConfig`;
    }

    content += `): Promise<T> {\n`;

    // Destructure params if needed
    if (hasPathParams || hasQueryParams || hasBody) {
      const destructuredParts: string[] = [];
      if (hasPathParams) destructuredParts.push("url");
      if (hasQueryParams) destructuredParts.push("query");
      if (hasBody) destructuredParts.push("data");
      content += `    const { ${destructuredParts.join(", ")} } = params;\n`;
    }

    // Build URL using imported endpoint function
    const urlExpression = buildEndpointUrlExpression(
      funcName,
      pathParams,
      "url.",
      isObjectEndpoint
    );
    content += `    const _url = ${urlExpression};\n`;

    // Build config & payload
    const bodyContentType = hasBody
      ? getNonJsonBodyContentType(endpoint)
      : undefined;
    const jsonEncodingLiteral = getJsonEncodingLiteral(endpoint);
    const toFormDataCall = jsonEncodingLiteral
      ? `toFormData(data, ${jsonEncodingLiteral})`
      : `toFormData(data)`;
    let payloadVar = "data";
    if (hasBody && isFormDataContentType(bodyContentType)) {
      if (endpoint.requestBody?.required === false) {
        content += `    const payload = data !== undefined ? ${toFormDataCall} : undefined;\n`;
        content += `    const config: AxiosRequestConfig = {\n`;
        content += `      ...requestConfig,\n`;
        content += `      ...(payload !== undefined ? { headers: { 'Content-Type': 'multipart/form-data', ...requestConfig?.headers } } : {}),\n`;
        content += `    };\n`;
      } else {
        content += `    const payload = ${toFormDataCall};\n`;
        content += `    const config: AxiosRequestConfig = {\n`;
        content += `      ...requestConfig,\n`;
        content += `      headers: {\n`;
        content += `        'Content-Type': 'multipart/form-data',\n`;
        content += `        ...requestConfig?.headers,\n`;
        content += `      },\n`;
        content += `    };\n`;
      }
      payloadVar = "payload";
    } else if (hasBody && isUrlEncodedContentType(bodyContentType)) {
      if (endpoint.requestBody?.required === false) {
        content += `    const payload = data !== undefined ? toURLSearchParams(data) : undefined;\n`;
        content += `    const config: AxiosRequestConfig = {\n`;
        content += `      ...requestConfig,\n`;
        content += `      ...(payload !== undefined ? { headers: { 'Content-Type': 'application/x-www-form-urlencoded', ...requestConfig?.headers } } : {}),\n`;
        content += `    };\n`;
      } else {
        content += `    const payload = toURLSearchParams(data);\n`;
        content += `    const config: AxiosRequestConfig = {\n`;
        content += `      ...requestConfig,\n`;
        content += `      headers: {\n`;
        content += `        'Content-Type': 'application/x-www-form-urlencoded',\n`;
        content += `        ...requestConfig?.headers,\n`;
        content += `      },\n`;
        content += `    };\n`;
      }
      payloadVar = "payload";
    } else if (hasBody && bodyContentType) {
      if (endpoint.requestBody?.required === false) {
        content += `    const config: AxiosRequestConfig = {\n`;
        content += `      ...requestConfig,\n`;
        content += `      ...(data !== undefined ? { headers: { 'Content-Type': '${escapeSingleQuotedJsString(bodyContentType)}', ...requestConfig?.headers } } : {}),\n`;
        content += `    };\n`;
      } else {
        content += `    const config: AxiosRequestConfig = {\n`;
        content += `      ...requestConfig,\n`;
        content += `      headers: {\n`;
        content += `        'Content-Type': '${escapeSingleQuotedJsString(bodyContentType)}',\n`;
        content += `        ...requestConfig?.headers,\n`;
        content += `      },\n`;
        content += `    };\n`;
      }
    } else {
      content += `    const config: AxiosRequestConfig = { ...requestConfig };\n`;
    }
    if (hasQueryParams) {
      content += `    config.params = { ...query, ...requestConfig?.params };\n`;
    }

    // Make request
    const rawMethodLower = endpoint.method.toLowerCase();
    const methodLower = ALLOWED_AXIOS_METHODS.has(rawMethodLower)
      ? rawMethodLower
      : "get";
    const isBodyMethod = ["post", "put", "patch"].includes(methodLower);

    if (!isBodyMethod && hasBody) {
      content += `    config.data = ${payloadVar};\n`;
    }
    const callArgs = isBodyMethod
      ? [`_url`, hasBody ? payloadVar : "undefined", `config`]
      : [`_url`, `config`];
    content += `    const response: AxiosResponse<T> = await this.client.${methodLower}<T>(\n`;
    content += callArgs.map((arg) => `      ${arg}`).join(",\n") + `\n`;
    content += `    );\n`;
    content += `    return response.data;\n`;
    content += `  }\n\n`;
  });

  content += `}\n\n`;

  // Export based on mode
  if (exportOnlyClass) {
    // For folder-split mode: only export the class
    content += `export default ApiClient;\n`;
  } else {
    // For non-folder-split mode: export singleton instance
    content += `export const apiClient = new ApiClient();\n`;
    content += `export default apiClient;\n`;
  }

  return content;
};

/**
 * Generate React Query hooks
 *
 * Creates type-safe React Query hooks (useQuery and useMutation) for each endpoint.
 * Supports both React Query v4 and v5, with customizable query keys and options.
 *
 * @param {EndpointInfo[]} endpoints - Array of endpoint information to generate hooks for
 * @param {IConfigClientGeneration} config - Client generation configuration with React Query options
 * @returns {string} Complete TypeScript code with React Query hooks
 *
 * @example
 * const hooksCode = generateReactQueryHooks(endpoints, {
 *   reactQuery: { version: 5, mutations: true }
 * });
 *
 * @public
 */
export const generateReactQueryHooks = (
  endpoints: EndpointInfo[],
  config: IConfigClientGeneration
): string => {
  const version = config.reactQuery?.version || 5;
  const enableMutations = config.reactQuery?.mutations !== false;
  const enableInfinite = !!(
    config.reactQuery &&
    config.reactQuery.infiniteQueries &&
    (typeof config.reactQuery.infiniteQueries === "boolean"
      ? config.reactQuery.infiniteQueries
      : !config.reactQuery.infiniteQueries.disable)
  );

  let content = `// Generated React Query Hooks\n`;
  content += `// This file was auto-generated. Add custom code in the marked sections.\n\n`;

  // Check if we have any mutations to generate
  const hasMutations =
    enableMutations &&
    endpoints.some((e) =>
      ["POST", "PUT", "PATCH", "DELETE"].includes(e.method.toUpperCase())
    );

  if (version === 5) {
    let imports = hasMutations
      ? `import { useQuery, useMutation, UseQueryOptions, UseMutationOptions } from '@tanstack/react-query';\n`
      : `import { useQuery, UseQueryOptions } from '@tanstack/react-query';\n`;
    if (enableInfinite) {
      // include infinite query imports
      imports = imports.replace(
        "@tanstack/react-query';\\n",
        "@tanstack/react-query';\nimport { useInfiniteQuery, UseInfiniteQueryOptions } from '@tanstack/react-query';\n"
      );
    }
    content += imports;
  } else {
    let imports = hasMutations
      ? `import { useQuery, useMutation, UseQueryOptions, UseMutationOptions } from 'react-query';\n`
      : `import { useQuery, UseQueryOptions } from 'react-query';\n`;
    if (enableInfinite) {
      imports = imports.replace(
        "react-query';\\n",
        "react-query';\nimport { useInfiniteQuery, UseInfiniteQueryOptions } from 'react-query';\n"
      );
    }
    content += imports;
  }
  content += `\n`;

  // Import API client (assuming axios client)
  content += `import apiClient from './client';\n`;

  // Generate types import
  const uniqueTypes = new Set<string>();
  endpoints.forEach((endpoint) => {
    if (endpoint.queryType) uniqueTypes.add(endpoint.queryType);
    if (endpoint.dtoType) uniqueTypes.add(endpoint.dtoType);
    if (endpoint.responseType) uniqueTypes.add(endpoint.responseType);
  });
  if (uniqueTypes.size > 0) {
    content += `import type {\n`;
    uniqueTypes.forEach((type) => {
      content += `  ${type},\n`;
    });
    content += `} from '../types';\n\n`;
  }

  // Generate hooks for each endpoint
  endpoints.forEach((endpoint) => {
    const safeEpName = sanitizeTsIdentifier(endpoint.name, "endpoint");
    const safeKeyName = escapeSingleQuotedJsString(safeEpName);
    const method = endpoint.method.toUpperCase();
    const isQuery = method === "GET";
    const isMutation = ["POST", "PUT", "PATCH", "DELETE"].includes(method);

    const pathParams =
      endpoint.parameters?.filter((p) => p.in === "path") || [];
    const queryParams =
      endpoint.parameters?.filter((p) => p.in === "query") || [];
    const hasPathParams = pathParams.length > 0;
    const hasQueryParams = queryParams.length > 0;
    const allQueryOptional =
      hasQueryParams && queryParams.every((p) => !p.required);
    const hasBody = !!endpoint.requestBody;
    const responseType = resolveEndpointReturnType(endpoint, config);

    if (isQuery) {
      // detect simple pagination patterns (page-based or cursor-based)
      const queryParamNames = queryParams.map((p) => p.name.toLowerCase());
      const isPaginated =
        queryParamNames.includes("page") ||
        queryParamNames.includes("cursor") ||
        queryParamNames.includes("cursorid") ||
        queryParamNames.includes("after") ||
        queryParamNames.includes("before");

      const shouldGenerateInfinite = isPaginated && enableInfinite;
      // Generate useQuery hook
      const hookName = `use${
        safeEpName.charAt(0).toUpperCase() + safeEpName.slice(1)
      }`;

      content += buildEndpointJsDoc(endpoint);

      if (hasPathParams || hasQueryParams) {
        // Build structured params type
        content += `export function ${hookName}(\n`;
        content += `  params: {\n`;

        if (hasPathParams) {
          content += `    url: {\n`;
          pathParams.forEach((param) => {
            const typeMap: Record<string, string> = {
              string: "string",
              number: "number",
              integer: "number",
              boolean: "boolean",
              array: "any[]",
              object: "any",
            };
            const tsType = typeMap[param.type || "string"] || "any";
            const optional = param.required ? "" : "?";
            content += `      ${formatPropKey(param.name)}${optional}: ${tsType};\n`;
          });
          content += `    };\n`;
        }

        if (hasQueryParams) {
          const qOpt = allQueryOptional ? "?" : "";
          content += `    query${qOpt}: ${
            endpoint.queryType || "Record<string, any>"
          };\n`;
        }

        content += `  },\n`;
        content += `  options?: Omit<UseQueryOptions<${responseType}>, 'queryKey' | 'queryFn'>\n`;
        content += `) {\n`;
        content += `  return useQuery({\n`;
        content += `    queryKey: ['${safeKeyName}', params],\n`;
        content += `    queryFn: () => apiClient.${safeEpName}(params),\n`;
        content += `    ...options,\n`;
        content += `  });\n`;
        content += `}\n\n`;
      } else {
        content += `export function ${hookName}(\n`;
        content += `  options?: Omit<UseQueryOptions<${responseType}>, 'queryKey' | 'queryFn'>\n`;
        content += `) {\n`;
        content += `  return useQuery({\n`;
        content += `    queryKey: ['${safeKeyName}'],\n`;
        content += `    queryFn: () => apiClient.${safeEpName}(),\n`;
        content += `    ...options,\n`;
        content += `  });\n`;
        content += `}\n\n`;
      }

      // Generate infinite query hook if applicable (separate function)
      if (shouldGenerateInfinite) {
        const infiniteHookName = `${hookName}Infinite`;

        if (hasPathParams || hasQueryParams) {
          content += `export function ${infiniteHookName}(\n`;
          content += `  params: {\n`;
          if (hasPathParams) {
            content += `    url: {\n`;
            pathParams.forEach((param) => {
              const typeMap: Record<string, string> = {
                string: "string",
                number: "number",
                integer: "number",
                boolean: "boolean",
                array: "any[]",
                object: "any",
              };
              const tsType = typeMap[param.type || "string"] || "any";
              const optional = param.required ? "" : "?";
              content += `      ${formatPropKey(param.name)}${optional}: ${tsType};\n`;
            });
            content += `    };\n`;
          }

          if (hasQueryParams) {
            const qOpt = allQueryOptional ? "?" : "";
            content += `    query${qOpt}: ${
              endpoint.queryType || "Record<string, any>"
            };\n`;
          }

          content += `  },\n`;
          content += `  options?: Omit<UseInfiniteQueryOptions<${responseType}, Error, ${responseType}>, 'queryKey' | 'queryFn'>\n`;
          content += `) {\n`;

          content += `  return useInfiniteQuery({\n`;
          content += `    queryKey: ['${safeKeyName}', params],\n`;
          content += `    queryFn: ({ pageParam = 1 }) => apiClient.${safeEpName}({ ...params, query: { ...(params.query || {}), page: pageParam } }),\n`;
          content += `    getNextPageParam: (lastPage) => lastPage?.nextPage ?? lastPage?.nextCursor ?? null,\n`;
          content += `    ...options,\n`;
          content += `  });\n`;
          content += `}\n\n`;
        } else {
          // No params
          content += `export function ${infiniteHookName}(\n`;
          content += `  options?: Omit<UseInfiniteQueryOptions<${responseType}, Error, ${responseType}>, 'queryKey' | 'queryFn'>\n`;
          content += `) {\n`;
          content += `  return useInfiniteQuery({\n`;
          content += `    queryKey: ['${safeKeyName}'],\n`;
          content += `    queryFn: ({ pageParam = 1 }) => apiClient.${safeEpName}({ query: { page: pageParam } }),\n`;
          content += `    getNextPageParam: (lastPage) => lastPage?.nextPage ?? lastPage?.nextCursor ?? null,\n`;
          content += `    ...options,\n`;
          content += `  });\n`;
          content += `}\n\n`;
        }
      }
    } else if (isMutation && enableMutations) {
      // Generate useMutation hook
      const hookName = `use${
        safeEpName.charAt(0).toUpperCase() + safeEpName.slice(1)
      }`;

      content += buildEndpointJsDoc(endpoint);

      // Determine the mutation variables type - use structured params
      let variablesType = "void";
      if (hasPathParams || hasQueryParams || hasBody) {
        variablesType = `{\n`;

        if (hasPathParams) {
          variablesType += `    url: {\n`;
          pathParams.forEach((param) => {
            const typeMap: Record<string, string> = {
              string: "string",
              number: "number",
              integer: "number",
              boolean: "boolean",
              array: "any[]",
              object: "any",
            };
            const tsType = typeMap[param.type || "string"] || "any";
            const optional = param.required ? "" : "?";
            variablesType += `      ${formatPropKey(param.name)}${optional}: ${tsType};\n`;
          });
          variablesType += `    };\n`;
        }

        if (hasQueryParams) {
          const qOpt = allQueryOptional ? "?" : "";
          variablesType += `    query${qOpt}: ${
            endpoint.queryType || "Record<string, any>"
          };\n`;
        }

        if (hasBody) {
          const dOpt = getRequestBodyParamOptionalMark(endpoint);
          variablesType += `    data${dOpt}: ${resolveRequestBodyDataType(endpoint)};\n`;
        }

        variablesType += `  }`;
      }

      content += `export function ${hookName}(\n`;
      content += `  options?: Omit<UseMutationOptions<${responseType}, Error, ${variablesType}>, 'mutationFn'>\n`;
      content += `) {\n`;
      content += `  return useMutation({\n`;
      content += `    mutationFn: (`;

      if (variablesType !== "void") {
        content += `variables: ${variablesType}`;
      }

      content += `) => {\n`;
      content += `      return apiClient.${safeEpName}(${
        variablesType !== "void" ? "variables" : ""
      });\n`;
      content += `    },\n`;
      content += `    ...options,\n`;
      content += `  });\n`;
      content += `}\n\n`;
    }
  });

  return content;
};

/**
 * Generate SWR hooks
 *
 * Creates type-safe SWR hooks (useSWR and mutation hooks) for each endpoint.
 * Includes custom fetchers, key generation, and optional mutation support.
 *
 * @param {EndpointInfo[]} endpoints - Array of endpoint information to generate hooks for
 * @param {IConfigClientGeneration} config - Client generation configuration with SWR options
 * @returns {string} Complete TypeScript code with SWR hooks
 *
 * @example
 * const hooksCode = generateSWRHooks(endpoints, {
 *   swr: { mutations: true }
 * });
 *
 * @public
 */
export const generateSWRHooks = (
  endpoints: EndpointInfo[],
  config: IConfigClientGeneration
): string => {
  const enableMutations = config.swr?.mutations !== false;

  let content = `// Generated SWR Hooks\n`;
  content += `// This file was auto-generated. Add custom code in the marked sections.\n\n`;

  // Add comprehensive usage examples
  content += `/**\n`;
  content += ` * SWR Hooks - Complete Usage Guide\n`;
  content += ` * \n`;
  content += ` * This file contains type-safe SWR hooks generated from your OpenAPI specification.\n`;
  content += ` * \n`;
  content += ` * ## Quick Start\n`;
  content += ` * \n`;
  content += ` * 1. Configure SWR globally:\n`;
  content += ` * \n`;
  content += ` * \`\`\`typescript\n`;
  content += ` * // app/providers.tsx\n`;
  content += ` * import { SWRConfig } from 'swr';\n`;
  content += ` * \n`;
  content += ` * export function Providers({ children }) {\n`;
  content += ` *   return (\n`;
  content += ` *     <SWRConfig value={{\n`;
  content += ` *       revalidateOnFocus: false,\n`;
  content += ` *       shouldRetryOnError: true,\n`;
  content += ` *       errorRetryCount: 3,\n`;
  content += ` *     }}>\n`;
  content += ` *       {children}\n`;
  content += ` *     </SWRConfig>\n`;
  content += ` *   );\n`;
  content += ` * }\n`;
  content += ` * \`\`\`\n`;
  content += ` * \n`;
  content += ` * 2. Use the hooks in your components:\n`;
  content += ` * \n`;
  content += ` * ### Reading Data (GET)\n`;
  content += ` * \n`;
  content += ` * \`\`\`typescript\n`;
  content += ` * import { useGetItems } from './hooks';\n`;
  content += ` * \n`;
  content += ` * function ItemList() {\n`;
  content += ` *   const { data, error, isLoading, mutate } = useGetItems();\n`;
  content += ` *   \n`;
  content += ` *   if (isLoading) return <div>Loading...</div>;\n`;
  content += ` *   if (error) return <div>Error: {error.message}</div>;\n`;
  content += ` *   \n`;
  content += ` *   return (\n`;
  content += ` *     <div>\n`;
  content += ` *       {data?.map(item => <div key={item.id}>{item.name}</div>)}\n`;
  content += ` *       <button onClick={() => mutate()}>Refresh</button>\n`;
  content += ` *     </div>\n`;
  content += ` *   );\n`;
  content += ` * }\n`;
  content += ` * \`\`\`\n`;
  content += ` * \n`;
  content += ` * ### With Path Parameters\n`;
  content += ` * \n`;
  content += ` * \`\`\`typescript\n`;
  content += ` * function ItemDetail({ id }: { id: string }) {\n`;
  content += ` *   const { data } = useGetItemById({ url: { id } });\n`;
  content += ` *   return <div>{data?.name}</div>;\n`;
  content += ` * }\n`;
  content += ` * \`\`\`\n`;
  content += ` * \n`;
  content += ` * ### Creating Data (POST)\n`;
  content += ` * \n`;
  content += ` * \`\`\`typescript\n`;
  content += ` * import { useCreateItem, useGetItems } from './hooks';\n`;
  content += ` * \n`;
  content += ` * function CreateItem() {\n`;
  content += ` *   const { trigger, isMutating, error } = useCreateItem();\n`;
  content += ` *   const { mutate: revalidateList } = useGetItems();\n`;
  content += ` *   \n`;
  content += ` *   const handleSubmit = async (name: string) => {\n`;
  content += ` *     try {\n`;
  content += ` *       const result = await trigger({\n`;
  content += ` *         arg: { data: { name } }\n`;
  content += ` *       });\n`;
  content += ` *       await revalidateList(); // Refresh the list\n`;
  content += ` *       alert('Created!');\n`;
  content += ` *     } catch (err) {\n`;
  content += ` *       console.error('Failed:', err);\n`;
  content += ` *     }\n`;
  content += ` *   };\n`;
  content += ` *   \n`;
  content += ` *   return (\n`;
  content += ` *     <button onClick={() => handleSubmit('New Item')} disabled={isMutating}>\n`;
  content += ` *       {isMutating ? 'Creating...' : 'Create'}\n`;
  content += ` *     </button>\n`;
  content += ` *   );\n`;
  content += ` * }\n`;
  content += ` * \`\`\`\n`;
  content += ` * \n`;
  content += ` * ### Updating Data (PUT/PATCH)\n`;
  content += ` * \n`;
  content += ` * \`\`\`typescript\n`;
  content += ` * function UpdateItem({ id }: { id: string }) {\n`;
  content += ` *   const { data, mutate: revalidate } = useGetItemById({ url: { id } });\n`;
  content += ` *   const { trigger } = useUpdateItem();\n`;
  content += ` *   \n`;
  content += ` *   const handleUpdate = async (newName: string) => {\n`;
  content += ` *     await trigger({\n`;
  content += ` *       arg: {\n`;
  content += ` *         url: { id },\n`;
  content += ` *         data: { name: newName }\n`;
  content += ` *       }\n`;
  content += ` *     });\n`;
  content += ` *     await revalidate(); // Refresh the detail view\n`;
  content += ` *   };\n`;
  content += ` *   \n`;
  content += ` *   return <button onClick={() => handleUpdate('Updated')}>Update</button>;\n`;
  content += ` * }\n`;
  content += ` * \`\`\`\n`;
  content += ` * \n`;
  content += ` * ### Deleting Data (DELETE)\n`;
  content += ` * \n`;
  content += ` * \`\`\`typescript\n`;
  content += ` * function DeleteItem({ id }: { id: string }) {\n`;
  content += ` *   const { trigger, isMutating } = useDeleteItem();\n`;
  content += ` *   const { mutate: revalidateList } = useGetItems();\n`;
  content += ` *   \n`;
  content += ` *   const handleDelete = async () => {\n`;
  content += ` *     if (confirm('Delete?')) {\n`;
  content += ` *       await trigger({ arg: { url: { id } } });\n`;
  content += ` *       await revalidateList();\n`;
  content += ` *     }\n`;
  content += ` *   };\n`;
  content += ` *   \n`;
  content += ` *   return (\n`;
  content += ` *     <button onClick={handleDelete} disabled={isMutating}>\n`;
  content += ` *       {isMutating ? 'Deleting...' : 'Delete'}\n`;
  content += ` *     </button>\n`;
  content += ` *   );\n`;
  content += ` * }\n`;
  content += ` * \`\`\`\n`;
  content += ` * \n`;
  content += ` * ## Advanced Patterns\n`;
  content += ` * \n`;
  content += ` * ### Optimistic Updates\n`;
  content += ` * \n`;
  content += ` * \`\`\`typescript\n`;
  content += ` * function OptimisticUpdate({ id }: { id: string }) {\n`;
  content += ` *   const { data, mutate: revalidate } = useGetItemById({ url: { id } });\n`;
  content += ` *   const { trigger } = useUpdateItem();\n`;
  content += ` *   \n`;
  content += ` *   const handleUpdate = async (newName: string) => {\n`;
  content += ` *     // Update UI immediately\n`;
  content += ` *     revalidate({ ...data!, name: newName }, false);\n`;
  content += ` *     \n`;
  content += ` *     try {\n`;
  content += ` *       await trigger({ arg: { url: { id }, data: { name: newName } } });\n`;
  content += ` *       await revalidate(); // Sync with server\n`;
  content += ` *     } catch (err) {\n`;
  content += ` *       await revalidate(); // Rollback on error\n`;
  content += ` *     }\n`;
  content += ` *   };\n`;
  content += ` *   \n`;
  content += ` *   return <button onClick={() => handleUpdate('New')}>Update</button>;\n`;
  content += ` * }\n`;
  content += ` * \`\`\`\n`;
  content += ` * \n`;
  content += ` * ### Conditional Fetching\n`;
  content += ` * \n`;
  content += ` * \`\`\`typescript\n`;
  content += ` * function ConditionalFetch({ id, enabled }: { id: string; enabled: boolean }) {\n`;
  content += ` *   // Only fetch when enabled is true\n`;
  content += ` *   const { data } = useGetItemById(enabled ? { url: { id } } : null);\n`;
  content += ` *   return <div>{data?.name || 'Not loaded'}</div>;\n`;
  content += ` * }\n`;
  content += ` * \`\`\`\n`;
  content += ` * \n`;
  content += ` * ### Pagination\n`;
  content += ` * \n`;
  content += ` * \`\`\`typescript\n`;
  content += ` * function PaginatedList() {\n`;
  content += ` *   const [page, setPage] = useState(1);\n`;
  content += ` *   const { data, isLoading } = useGetItems({ query: { page, limit: 10 } });\n`;
  content += ` *   \n`;
  content += ` *   return (\n`;
  content += ` *     <div>\n`;
  content += ` *       {data?.items.map(item => <div key={item.id}>{item.name}</div>)}\n`;
  content += ` *       <button onClick={() => setPage(p => p - 1)} disabled={page === 1}>\n`;
  content += ` *         Previous\n`;
  content += ` *       </button>\n`;
  content += ` *       <button onClick={() => setPage(p => p + 1)}>Next</button>\n`;
  content += ` *     </div>\n`;
  content += ` *   );\n`;
  content += ` * }\n`;
  content += ` * \`\`\`\n`;
  content += ` * \n`;
  content += ` * ### Custom Configuration\n`;
  content += ` * \n`;
  content += ` * \`\`\`typescript\n`;
  content += ` * function CustomConfig({ id }: { id: string }) {\n`;
  content += ` *   const { data } = useGetItemById(\n`;
  content += ` *     { url: { id } },\n`;
  content += ` *     {\n`;
  content += ` *       refreshInterval: 5000,        // Refresh every 5s\n`;
  content += ` *       revalidateOnFocus: true,      // Refresh on window focus\n`;
  content += ` *       dedupingInterval: 2000,       // Dedupe within 2s\n`;
  content += ` *       onError: (err) => console.error(err),\n`;
  content += ` *       onSuccess: (data) => console.log('Loaded:', data),\n`;
  content += ` *     }\n`;
  content += ` *   );\n`;
  content += ` *   return <div>{data?.name}</div>;\n`;
  content += ` * }\n`;
  content += ` * \`\`\`\n`;
  content += ` * \n`;
  content += ` * ## Hook Return Values\n`;
  content += ` * \n`;
  content += ` * ### Query Hooks (GET)\n`;
  content += ` * - \`data\`: The response data (undefined while loading)\n`;
  content += ` * - \`error\`: Error object if request failed\n`;
  content += ` * - \`isLoading\`: True during initial load\n`;
  content += ` * - \`isValidating\`: True during revalidation\n`;
  content += ` * - \`mutate()\`: Manually trigger revalidation\n`;
  content += ` * \n`;
  content += ` * ### Mutation Hooks (POST/PUT/DELETE)\n`;
  content += ` * - \`trigger()\`: Execute the mutation\n`;
  content += ` * - \`data\`: The response data from the mutation\n`;
  content += ` * - \`error\`: Error object if mutation failed\n`;
  content += ` * - \`isMutating\`: True while mutation is in progress\n`;
  content += ` * - \`reset()\`: Reset the mutation state\n`;
  content += ` * \n`;
  content += ` * @see https://swr.vercel.app/docs/getting-started\n`;
  content += ` * @see https://swr.vercel.app/docs/mutation\n`;
  content += ` */\n\n`;

  content += `import useSWR, { SWRConfiguration } from 'swr';\n`;

  // Check if we have any mutations to generate
  const hasMutations =
    enableMutations &&
    endpoints.some((e) =>
      ["POST", "PUT", "PATCH", "DELETE"].includes(e.method.toUpperCase())
    );

  if (hasMutations) {
    content += `import useSWRMutation, { SWRMutationConfiguration } from 'swr/mutation';\n`;
  }
  content += `\n`;

  // Import API client
  content += `import apiClient from './client';\n`;

  // Generate types import
  const uniqueTypes = new Set<string>();
  endpoints.forEach((endpoint) => {
    if (endpoint.queryType) uniqueTypes.add(endpoint.queryType);
    if (endpoint.dtoType) uniqueTypes.add(endpoint.dtoType);
    if (endpoint.responseType) uniqueTypes.add(endpoint.responseType);
  });
  if (uniqueTypes.size > 0) {
    content += `import type {\n`;
    uniqueTypes.forEach((type) => {
      content += `  ${type},\n`;
    });
    content += `} from '../types';\n\n`;
  }

  // Generate hooks for each endpoint
  endpoints.forEach((endpoint) => {
    const safeEpName = sanitizeTsIdentifier(endpoint.name, "endpoint");
    const safeKeyName = escapeSingleQuotedJsString(safeEpName);
    const method = endpoint.method.toUpperCase();
    const isQuery = method === "GET";
    const isMutation = ["POST", "PUT", "PATCH", "DELETE"].includes(method);

    const pathParams =
      endpoint.parameters?.filter((p) => p.in === "path") || [];
    const queryParams =
      endpoint.parameters?.filter((p) => p.in === "query") || [];
    const hasPathParams = pathParams.length > 0;
    const hasQueryParams = queryParams.length > 0;
    const allQueryOptional =
      hasQueryParams && queryParams.every((p) => !p.required);
    const hasBody = !!endpoint.requestBody;
    const responseType = resolveEndpointReturnType(endpoint, config);

    if (isQuery) {
      // Generate useSWR hook
      const hookName = `use${
        safeEpName.charAt(0).toUpperCase() + safeEpName.slice(1)
      }`;

      content += buildEndpointJsDoc(endpoint);

      if (hasPathParams || hasQueryParams) {
        // Build structured params type
        content += `export function ${hookName}(\n`;
        content += `  params: {\n`;

        if (hasPathParams) {
          content += `    url: {\n`;
          pathParams.forEach((param) => {
            const typeMap: Record<string, string> = {
              string: "string",
              number: "number",
              integer: "number",
              boolean: "boolean",
              array: "any[]",
              object: "any",
            };
            const tsType = typeMap[param.type || "string"] || "any";
            const optional = param.required ? "" : "?";
            content += `      ${formatPropKey(param.name)}${optional}: ${tsType};\n`;
          });
          content += `    };\n`;
        }

        if (hasQueryParams) {
          const qOpt = allQueryOptional ? "?" : "";
          content += `    query${qOpt}: ${
            endpoint.queryType || "Record<string, any>"
          };\n`;
        }

        content += `  },\n`;
        content += `  config?: SWRConfiguration<${responseType}>\n`;
        content += `) {\n`;
        content += `  return useSWR(\n`;
        content += `    ['${safeKeyName}', params],\n`;
        content += `    () => apiClient.${safeEpName}(params),\n`;
        content += `    config\n`;
        content += `  );\n`;
      } else {
        content += `export function ${hookName}(\n`;
        content += `  config?: SWRConfiguration<${responseType}>\n`;
        content += `) {\n`;
        content += `  return useSWR(\n`;
        content += `    '${safeKeyName}',\n`;
        content += `    () => apiClient.${safeEpName}(),\n`;
        content += `    config\n`;
        content += `  );\n`;
      }
      content += `}\n\n`;
    } else if (isMutation && enableMutations) {
      // Generate useSWRMutation hook
      const hookName = `use${
        safeEpName.charAt(0).toUpperCase() + safeEpName.slice(1)
      }`;

      content += buildEndpointJsDoc(endpoint);

      // Determine the mutation arguments type - use structured params
      let argsType = "void";
      let swrMutationArgsType = "void"; // Type for SWRMutationConfiguration

      if (hasPathParams || hasQueryParams || hasBody) {
        // Build the inner type (what the API client expects)
        argsType = `{\n`;

        if (hasPathParams) {
          argsType += `      url: {\n`;
          pathParams.forEach((param) => {
            const typeMap: Record<string, string> = {
              string: "string",
              number: "number",
              integer: "number",
              boolean: "boolean",
              array: "any[]",
              object: "any",
            };
            const tsType = typeMap[param.type || "string"] || "any";
            const optional = param.required ? "" : "?";
            argsType += `        ${formatPropKey(param.name)}${optional}: ${tsType};\n`;
          });
          argsType += `      };\n`;
        }

        if (hasQueryParams) {
          const qOpt = allQueryOptional ? "?" : "";
          argsType += `      query${qOpt}: ${
            endpoint.queryType || "Record<string, any>"
          };\n`;
        }

        if (hasBody) {
          const dOpt = getRequestBodyParamOptionalMark(endpoint);
          argsType += `      data${dOpt}: ${resolveRequestBodyDataType(endpoint)};\n`;
        }

        argsType += `    }`;

        // SWR wraps the arg in { arg: ... } in the fetcher signature
        swrMutationArgsType = `{ arg: ${argsType} }`;
      }

      content += `export function ${hookName}(\n`;
      content += `  config?: SWRMutationConfiguration<${responseType}, Error, string, ${argsType}>\n`;
      content += `) {\n`;
      content += `  return useSWRMutation(\n`;
      content += `    '${safeKeyName}',\n`;
      content += `    async (_, `;

      if (argsType !== "void") {
        content += `{ arg }: ${swrMutationArgsType}`;
      }

      content += `) => {\n`;
      content += `      return apiClient.${safeEpName}(${
        argsType !== "void" ? "arg" : ""
      });\n`;
      content += `    },\n`;
      content += `    config\n`;
      content += `  );\n`;
      content += `}\n\n`;
    }
  });

  return content;
};

/**
 * Generate RTK Query API slice
 *
 * Creates a Redux Toolkit Query API slice with type-safe query and mutation endpoints.
 * Includes auto-generated hooks, tag-based cache invalidation, and authentication support.
 *
 * @param {EndpointInfo[]} endpoints - Array of endpoint information to generate RTK Query endpoints for
 * @param {IConfigClientGeneration} config - Client generation configuration with RTK Query options
 * @param {"string" | "object"} [endpointValueType="string"] - Endpoint export shape from `endpoints.value.type`
 * @returns {string} Complete TypeScript code for the RTK Query API slice
 *
 * @example
 * const apiCode = generateRTKQuery(endpoints, {
 *   rtkQuery: { apiName: "myApi", reducerPath: "myApi" }
 * });
 *
 * @public
 */
export const generateRTKQuery = (
  endpoints: EndpointInfo[],
  config: IConfigClientGeneration,
  endpointValueType: "string" | "object" = "string"
): string => {
  const apiName = sanitizeTsIdentifier(
    config.rtkQuery?.apiName || "api",
    "api",
    { allowReserved: true }
  );
  const baseURL = typeof config.baseURL === "string" ? config.baseURL : "";
  const isObjectEndpoint = endpointValueType === "object";

  let content = `// Generated RTK Query API Slice\n`;
  content += `// This file was auto-generated. Add custom code in the marked sections.\n\n`;

  content += `import { createApi, fetchBaseQuery } from '@reduxjs/toolkit/query/react';\n\n`;

  // Generate types import
  const uniqueTypes = new Set<string>();
  endpoints.forEach((endpoint) => {
    if (endpoint.queryType) uniqueTypes.add(endpoint.queryType);
    if (endpoint.dtoType) uniqueTypes.add(endpoint.dtoType);
    if (endpoint.responseType) uniqueTypes.add(endpoint.responseType);
  });
  if (uniqueTypes.size > 0) {
    content += `import type {\n`;
    uniqueTypes.forEach((type) => {
      content += `  ${type},\n`;
    });
    content += `} from '../types';\n\n`;
  }

  // Generate endpoints import
  content += `import {\n`;
  endpoints.forEach((endpoint) => {
    content += `  ${sanitizeTsIdentifier(endpoint.name, "endpoint")},\n`;
  });
  content += `} from '../endpoints';\n\n`;

  // Emit FormData / URLSearchParams serialization helpers if any endpoint needs them
  content += emitPayloadHelpers(endpoints);

  // Generate API slice
  content += `const ${apiName}Api = createApi({\n`;
  content += `  reducerPath: '${escapeSingleQuotedJsString(`${apiName}Api`)}',\n`;
  content += `  baseQuery: fetchBaseQuery({\n`;
  content += `    baseUrl: '${escapeSingleQuotedJsString(baseURL)}',\n`;

  if (config.auth) {
    content += `    prepareHeaders: (headers, { getState }) => {\n`;
    content += `      // Note: avoid forcing 'Content-Type: application/json' here so FormData boundaries are preserved.\n`;
    content += `      // Get token from your auth state\n`;
    content += `      // const token = (getState() as RootState).auth.token;\n`;
    content += `      // if (token) {\n`;
    if (config.auth.type === "bearer") {
      content += `      //   headers.set('Authorization', \`Bearer \${token}\`);\n`;
    } else if (config.auth.type === "apiKey" && config.auth.in === "header") {
      content += `      //   headers.set('${
        escapeSingleQuotedJsString(config.auth.name || "X-API-Key")
      }', token);\n`;
    }
    content += `      // }\n`;
    content += `      return headers;\n`;
    content += `    },\n`;
  }

  content += `  }),\n`;
  content += `  tagTypes: [${[
    ...new Set(endpoints.flatMap((e) => e.tags || [])),
  ]
    .map((tag) => `'${escapeSingleQuotedJsString(tag)}'`)
    .join(", ")}],\n`;
  content += `  endpoints: (builder) => ({\n`;

  // Generate endpoints
  endpoints.forEach((endpoint, index) => {
    const safeEpName = sanitizeTsIdentifier(endpoint.name, "endpoint");
    const method = endpoint.method.toUpperCase();
    const safeMethod = escapeSingleQuotedJsString(method);
    const isQuery = method === "GET";
    const pathParams =
      endpoint.parameters?.filter((p) => p.in === "path") || [];
    const queryParams =
      endpoint.parameters?.filter((p) => p.in === "query") || [];
    const hasPathParams = pathParams.length > 0;
    const hasQueryParams = queryParams.length > 0;
    const allQueryOptional =
      hasQueryParams && queryParams.every((p) => !p.required);
    const hasBody = !!endpoint.requestBody;
    const canHaveBody = hasBody && method !== "GET" && method !== "HEAD";
    const responseType = resolveEndpointReturnType(endpoint, config);

    content += `    ${safeEpName}: builder.${
      isQuery ? "query" : "mutation"
    }<\n`;
    content += `      ${responseType},\n`;

    // Determine the arg type - use structured params
    let argType = "void";
    if (hasPathParams || hasQueryParams || hasBody) {
      argType = `{\n`;

      if (hasPathParams) {
        argType += `        url: {\n`;
        pathParams.forEach((param) => {
          const typeMap: Record<string, string> = {
            string: "string",
            number: "number",
            integer: "number",
            boolean: "boolean",
            array: "any[]",
            object: "any",
          };
          const tsType = typeMap[param.type || "string"] || "any";
          const optional = param.required ? "" : "?";
          argType += `          ${formatPropKey(param.name)}${optional}: ${tsType};\n`;
        });
        argType += `        };\n`;
      }

      if (hasQueryParams) {
        const qOpt = allQueryOptional ? "?" : "";
        argType += `        query${qOpt}: ${
          endpoint.queryType || "Record<string, any>"
        };\n`;
      }

      if (hasBody) {
        const dOpt = getRequestBodyParamOptionalMark(endpoint);
        argType += `        data${dOpt}: ${resolveRequestBodyDataType(endpoint)};\n`;
      }

      argType += `      }`;
    }

    content += `      ${argType}\n`;
    content += `    >({\n`;

    content += `      query: (`;
    if (argType !== "void") {
      content += `arg`;
    }
    content += `) => {\n`;

    // Build URL using imported endpoint function
    const urlExpression = buildEndpointUrlExpression(
      safeEpName,
      pathParams,
      "arg.url.",
      isObjectEndpoint
    );
    content += `        const url = ${urlExpression};\n`;

    const bodyContentType = canHaveBody
      ? getNonJsonBodyContentType(endpoint)
      : undefined;
    const jsonEncodingLiteral = getJsonEncodingLiteral(endpoint);
    const toFormDataCall = jsonEncodingLiteral
      ? `toFormData(arg.data, ${jsonEncodingLiteral})`
      : `toFormData(arg.data)`;

    if (canHaveBody && isFormDataContentType(bodyContentType)) {
      if (endpoint.requestBody?.required === false) {
        content += `        const body = arg.data !== undefined ? ${toFormDataCall} : undefined;\n`;
      } else {
        content += `        const body = ${toFormDataCall};\n`;
      }
      content += `        return {\n`;
      content += `          url,\n`;
      content += `          method: '${safeMethod}',\n`;
      if (hasQueryParams) {
        content += `          params: arg.query,\n`;
      }
      if (endpoint.requestBody?.required === false) {
        content += `          ...(body !== undefined ? { body } : {}),\n`;
      } else {
        content += `          body,\n`;
      }
      content += `        };\n`;
    } else if (canHaveBody && isUrlEncodedContentType(bodyContentType)) {
      if (endpoint.requestBody?.required === false) {
        content += `        const body = arg.data !== undefined ? toURLSearchParams(arg.data) : undefined;\n`;
        content += `        return {\n`;
        content += `          url,\n`;
        content += `          method: '${safeMethod}',\n`;
        content += `          ...(body !== undefined ? { headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body } : {}),\n`;
        if (hasQueryParams) {
          content += `          params: arg.query,\n`;
        }
        content += `        };\n`;
      } else {
        content += `        const body = toURLSearchParams(arg.data);\n`;
        content += `        return {\n`;
        content += `          url,\n`;
        content += `          method: '${safeMethod}',\n`;
        content += `          headers: {\n`;
        content += `            'Content-Type': 'application/x-www-form-urlencoded',\n`;
        content += `          },\n`;
        if (hasQueryParams) {
          content += `          params: arg.query,\n`;
        }
        content += `          body,\n`;
        content += `        };\n`;
      }
    } else if (canHaveBody && bodyContentType) {
      if (endpoint.requestBody?.required === false) {
        content += `        return {\n`;
        content += `          url,\n`;
        content += `          method: '${safeMethod}',\n`;
        content += `          ...(arg.data !== undefined ? { headers: { 'Content-Type': '${escapeSingleQuotedJsString(bodyContentType)}' }, body: arg.data } : {}),\n`;
        if (hasQueryParams) {
          content += `          params: arg.query,\n`;
        }
        content += `        };\n`;
      } else {
        content += `        return {\n`;
        content += `          url,\n`;
        content += `          method: '${safeMethod}',\n`;
        content += `          headers: {\n`;
        content += `            'Content-Type': '${escapeSingleQuotedJsString(bodyContentType)}',\n`;
        content += `          },\n`;
        if (hasQueryParams) {
          content += `          params: arg.query,\n`;
        }
        content += `          body: arg.data,\n`;
        content += `        };\n`;
      }
    } else {
      content += `        return {\n`;
      content += `          url,\n`;
      content += `          method: '${safeMethod}',\n`;

      if (hasQueryParams) {
        content += `          params: arg.query,\n`;
      }

      if (canHaveBody) {
        if (endpoint.requestBody?.required === false) {
          content += `          ...(arg.data !== undefined ? { body: arg.data } : {}),\n`;
        } else {
          content += `          body: arg.data,\n`;
        }
      }

      content += `        };\n`;
    }
    content += `      },\n`;

    if (endpoint.tags && endpoint.tags.length > 0) {
      const safeTag = escapeSingleQuotedJsString(endpoint.tags[0]);
      if (isQuery) {
        content += `      providesTags: ['${safeTag}'],\n`;
      } else {
        content += `      invalidatesTags: ['${safeTag}'],\n`;
      }
    }

    content += `    })${index < endpoints.length - 1 ? "," : ""}\n`;
  });

  content += `  }),\n`;
  content += `});\n\n`;

  content += `export default ${apiName}Api;\n\n`;

  return content;
};
