import fs from "fs";
import path from "path";
import axios from "axios";
import SwaggerParser from "@apidevtools/swagger-parser";
import {
  ApiDiffReport,
  DiffSpecsOptions,
  IApiSource,
  IConfig,
  IOpenApiSpec,
  ISpecAuth,
  SpecChangeItem,
  SpecDiffResult,
} from "../types";
import { isJson, isPlainObject, redactUrl, yamlStringToJson } from "../helpers";
import { makeLogger } from "../logger";
import { tryLoadConfig } from "./config-loader";
import { buildAuthConfig, extractApiAuth, extractApiUrl } from "./spec-auth";
import { ConfigValidationError, SpecFetchError, UnknownApiError } from "../errors";
import {
  computeSpecHash,
  extractSpecMetadata,
  getRelativeSnapshotPath,
  loadSpecSnapshot,
} from "./lock";

const HTTP_METHODS = ["get", "post", "put", "delete", "patch", "options", "head", "trace"] as const;

/**
 * Decode a local JSON Pointer (`#/a/b~1c`) and return the referenced node.
 */
function resolveJsonPointer(root: Record<string, any>, pointer: string): any {
  if (!pointer || !pointer.startsWith("#/")) return undefined;
  const parts = pointer
    .slice(2)
    .split("/")
    .map((part) => part.replace(/~1/g, "/").replace(/~0/g, "~"));
  let current: any = root;
  for (const part of parts) {
    if (part === "__proto__" || part === "constructor" || part === "prototype") {
      return undefined;
    }
    if (
      current &&
      typeof current === "object" &&
      Object.prototype.hasOwnProperty.call(current, part)
    ) {
      current = current[part];
    } else {
      return undefined;
    }
  }
  return current;
}

function resolveNodeWithRef(
  root: Record<string, any>,
  node: any,
  seenRefs: Set<string> = new Set()
): { node: any; ref?: string } {
  let current = node;
  let lastRef: string | undefined;
  while (current && typeof current === "object" && typeof current.$ref === "string") {
    const ref = current.$ref;
    if (seenRefs.has(ref) || !ref.startsWith("#/")) {
      break;
    }
    seenRefs.add(ref);
    const resolved = resolveJsonPointer(root, ref);
    if (!resolved) break;
    lastRef = ref;
    // Preserve sibling overrides (OpenAPI 3.1 allows sibling keywords next to $ref)
    const { $ref: _ignored, ...rest } = current;
    current =
      Object.keys(rest).length > 0 && typeof resolved === "object"
        ? { ...resolved, ...rest }
        : resolved;
  }
  return { node: current, ref: lastRef };
}

function normalizeSchema(
  root: Record<string, any>,
  rawSchema: any,
  seenRefs: Set<string> = new Set()
): { schema: any; ref?: string } {
  if (!rawSchema || typeof rawSchema !== "object") {
    return { schema: rawSchema };
  }

  const { node: resolved, ref } = resolveNodeWithRef(root, rawSchema, new Set(seenRefs));
  if (!resolved || typeof resolved !== "object") {
    return { schema: resolved, ref };
  }

  if (Array.isArray(resolved.allOf) && resolved.allOf.length > 0) {
    const mergedProperties: Record<string, any> = { ...(resolved.properties || {}) };
    const mergedRequired = new Set<string>(Array.isArray(resolved.required) ? resolved.required : []);
    let mergedType = resolved.type;
    let mergedNullable = resolved.nullable;
    const mergedRest: Record<string, any> = { ...resolved };
    delete mergedRest.allOf;

    for (const part of resolved.allOf) {
      const { schema: sub } = normalizeSchema(root, part, new Set(seenRefs));
      if (sub && typeof sub === "object") {
        if (sub.properties && typeof sub.properties === "object") {
          Object.assign(mergedProperties, sub.properties);
        }
        if (Array.isArray(sub.required)) {
          for (const req of sub.required) mergedRequired.add(req);
        }
        if (!mergedType && sub.type) mergedType = sub.type;
        if (sub.nullable === true) mergedNullable = true;
      }
    }

    const result: Record<string, any> = {
      ...mergedRest,
      ...(mergedType ? { type: mergedType } : {}),
      ...(mergedNullable !== undefined ? { nullable: mergedNullable } : {}),
      ...(Object.keys(mergedProperties).length > 0 ? { properties: mergedProperties } : {}),
      ...(mergedRequired.size > 0 ? { required: Array.from(mergedRequired) } : {}),
    };
    return { schema: result, ref };
  }

  return { schema: resolved, ref };
}

function getEffectiveTypeInfo(schema: any): { baseType?: string; nullable: boolean } {
  if (!schema || typeof schema !== "object") {
    return { baseType: undefined, nullable: false };
  }

  let nullable = Boolean(schema.nullable);
  let baseType: string | undefined;

  if (typeof schema.type === "string") {
    if (schema.type === "null") {
      nullable = true;
    } else {
      baseType = schema.type;
    }
  } else if (Array.isArray(schema.type)) {
    const nonNull = schema.type.filter((t: any) => t !== "null");
    if (schema.type.includes("null")) nullable = true;
    if (nonNull.length === 1) baseType = String(nonNull[0]);
    else if (nonNull.length > 1) baseType = nonNull.slice().sort().join("|");
  }

  if (!baseType) {
    if (schema.properties && typeof schema.properties === "object") baseType = "object";
    else if (schema.items) baseType = "array";
    else if (Array.isArray(schema.enum)) {
      if (schema.enum.includes(null)) nullable = true;
      const nonNullEnum = schema.enum.filter((v: any) => v !== null);
      if (nonNullEnum.length > 0) baseType = typeof nonNullEnum[0];
    }
  }

  return { baseType, nullable };
}

function diffSchema(options: {
  beforeRoot: Record<string, any>;
  afterRoot: Record<string, any>;
  beforeSchema: any;
  afterSchema: any;
  direction: "request" | "response";
  method: string;
  endpointPath: string;
  location: string;
  changes: SpecChangeItem[];
  visitedPairs: Set<string>;
}): void {
  const {
    beforeRoot,
    afterRoot,
    beforeSchema,
    afterSchema,
    direction,
    method,
    endpointPath,
    location,
    changes,
    visitedPairs,
  } = options;

  if (!beforeSchema && !afterSchema) return;

  if (!beforeSchema && afterSchema) {
    // A schema newly constrained where previously unconstrained
    if (direction === "request") {
      changes.push({
        severity: "breaking",
        code: "REQUEST_SCHEMA_ADDED",
        method,
        path: endpointPath,
        location,
        message: `Added schema constraint at ${location}.`,
      });
    }
    return;
  }

  if (beforeSchema && !afterSchema) {
    if (direction === "response") {
      changes.push({
        severity: "breaking",
        code: "RESPONSE_SCHEMA_REMOVED",
        method,
        path: endpointPath,
        location,
        message: `Removed response schema at ${location}.`,
      });
    }
    return;
  }

  const { schema: a, ref: refA } = normalizeSchema(beforeRoot, beforeSchema);
  const { schema: b, ref: refB } = normalizeSchema(afterRoot, afterSchema);

  if (refA || refB) {
    const pairKey = `${refA || "inline"}::${refB || "inline"}::${direction}`;
    if (visitedPairs.has(pairKey)) return;
    visitedPairs.add(pairKey);
  }

  if (!a || !b || typeof a !== "object" || typeof b !== "object") return;

  // 1. Check union changes (oneOf / anyOf)
  const variantsA = a.oneOf || a.anyOf;
  const variantsB = b.oneOf || b.anyOf;
  if (variantsA || variantsB) {
    if (!variantsA || !variantsB) {
      changes.push({
        severity: "breaking",
        code: "TYPE_CHANGED",
        method,
        path: endpointPath,
        location,
        message: `Schema structure changed to/from union at ${location}.`,
      });
      return;
    }
    const minLen = Math.min(variantsA.length, variantsB.length);
    if (direction === "request" && variantsB.length < variantsA.length) {
      changes.push({
        severity: "breaking",
        code: "UNION_VARIANT_REMOVED",
        method,
        path: endpointPath,
        location,
        message: `Request union variant removed at ${location} (${variantsA.length} -> ${variantsB.length}).`,
      });
    } else if (direction === "response" && variantsB.length > variantsA.length) {
      changes.push({
        severity: "breaking",
        code: "UNION_VARIANT_ADDED",
        method,
        path: endpointPath,
        location,
        message: `Response union variant added at ${location} (${variantsA.length} -> ${variantsB.length}).`,
      });
    }
    for (let i = 0; i < minLen; i++) {
      diffSchema({
        beforeRoot,
        afterRoot,
        beforeSchema: variantsA[i],
        afterSchema: variantsB[i],
        direction,
        method,
        endpointPath,
        location: `${location}[${i}]`,
        changes,
        visitedPairs,
      });
    }
    return;
  }

  // 2. Compare base types and nullability
  const typeA = getEffectiveTypeInfo(a);
  const typeB = getEffectiveTypeInfo(b);

  if (typeA.baseType && typeB.baseType && typeA.baseType !== typeB.baseType) {
    if (typeA.baseType === "number" && typeB.baseType === "integer") {
      changes.push({
        severity: direction === "request" ? "breaking" : "non-breaking",
        code: direction === "request" ? "CONSTRAINT_TIGHTENED" : "TYPE_NARROWED",
        method,
        path: endpointPath,
        location,
        before: typeA.baseType,
        after: typeB.baseType,
        message: `${location} changed type from number to integer.`,
      });
    } else if (typeA.baseType === "integer" && typeB.baseType === "number") {
      changes.push({
        severity: direction === "response" ? "breaking" : "non-breaking",
        code: direction === "response" ? "TYPE_CHANGED" : "CONSTRAINT_RELAXED",
        method,
        path: endpointPath,
        location,
        before: typeA.baseType,
        after: typeB.baseType,
        message: `${location} changed type from integer to number.`,
      });
    } else {
      changes.push({
        severity: "breaking",
        code: "TYPE_CHANGED",
        method,
        path: endpointPath,
        location,
        before: typeA.baseType,
        after: typeB.baseType,
        message: `${location} changed type from "${typeA.baseType}" to "${typeB.baseType}".`,
      });
      return;
    }
  }

  if (typeA.nullable !== typeB.nullable) {
    if (direction === "response" && !typeA.nullable && typeB.nullable) {
      changes.push({
        severity: "breaking",
        code: "RESPONSE_BECAME_NULLABLE",
        method,
        path: endpointPath,
        location,
        before: false,
        after: true,
        message: `Response field ${location} became nullable.`,
      });
    } else if (direction === "request" && typeA.nullable && !typeB.nullable) {
      changes.push({
        severity: "breaking",
        code: "REQUEST_NO_LONGER_NULLABLE",
        method,
        path: endpointPath,
        location,
        before: true,
        after: false,
        message: `Request field ${location} is no longer nullable.`,
      });
    } else {
      changes.push({
        severity: "non-breaking",
        code: "NULLABLE_CHANGED",
        method,
        path: endpointPath,
        location,
        before: typeA.nullable,
        after: typeB.nullable,
        message: `${location} nullability changed (${typeA.nullable} -> ${typeB.nullable}).`,
      });
    }
  }

  // 3. Compare enum values
  if (Array.isArray(a.enum) || Array.isArray(b.enum)) {
    const valsA: any[] | null = Array.isArray(a.enum)
      ? a.enum.filter((v: any) => v !== null)
      : null;
    const valsB: any[] | null = Array.isArray(b.enum)
      ? b.enum.filter((v: any) => v !== null)
      : null;
    if (valsA && valsB) {
      const removed = valsA.filter((v: any) => !valsB.includes(v));
      const added = valsB.filter((v: any) => !valsA.includes(v));

      for (const val of removed) {
        changes.push({
          severity: "breaking",
          code: "ENUM_VALUE_REMOVED",
          method,
          path: endpointPath,
          location,
          before: val,
          message: `Enum value ${JSON.stringify(val)} was removed at ${location}.`,
        });
      }
      for (const val of added) {
        changes.push({
          severity: direction === "response" ? "breaking" : "non-breaking",
          code: "ENUM_VALUE_ADDED",
          method,
          path: endpointPath,
          location,
          after: val,
          message: `Enum value ${JSON.stringify(val)} was added at ${location}.`,
        });
      }
    } else if (!valsA && valsB && direction === "request") {
      changes.push({
        severity: "breaking",
        code: "CONSTRAINT_TIGHTENED",
        method,
        path: endpointPath,
        location,
        after: valsB,
        message: `Request field ${location} restricted to enum [${valsB.map((v: any) => JSON.stringify(v)).join(", ")}].`,
      });
    }
  }

  // 4. Compare validation constraints (affect generated Zod/Yup/Joi schemas in requests)
  const checkLowerBound = (key: string) => {
    const valA = a[key];
    const valB = b[key];
    if (valB !== undefined && (valA === undefined || valB > valA)) {
      changes.push({
        severity: direction === "request" ? "breaking" : "non-breaking",
        code: "CONSTRAINT_TIGHTENED",
        method,
        path: endpointPath,
        location,
        before: valA,
        after: valB,
        message: `${location} tightened ${key} (${valA ?? "none"} -> ${valB}).`,
      });
    } else if (valA !== undefined && (valB === undefined || valB < valA)) {
      changes.push({
        severity: "non-breaking",
        code: "CONSTRAINT_RELAXED",
        method,
        path: endpointPath,
        location,
        before: valA,
        after: valB,
        message: `${location} relaxed ${key} (${valA} -> ${valB ?? "none"}).`,
      });
    }
  };

  const checkUpperBound = (key: string) => {
    const valA = a[key];
    const valB = b[key];
    if (valB !== undefined && (valA === undefined || valB < valA)) {
      changes.push({
        severity: direction === "request" ? "breaking" : "non-breaking",
        code: "CONSTRAINT_TIGHTENED",
        method,
        path: endpointPath,
        location,
        before: valA,
        after: valB,
        message: `${location} tightened ${key} (${valA ?? "none"} -> ${valB}).`,
      });
    } else if (valA !== undefined && (valB === undefined || valB > valA)) {
      changes.push({
        severity: "non-breaking",
        code: "CONSTRAINT_RELAXED",
        method,
        path: endpointPath,
        location,
        before: valA,
        after: valB,
        message: `${location} relaxed ${key} (${valA} -> ${valB ?? "none"}).`,
      });
    }
  };

  checkLowerBound("minLength");
  checkUpperBound("maxLength");
  checkLowerBound("minimum");
  checkUpperBound("maximum");
  checkLowerBound("minItems");
  checkUpperBound("maxItems");

  if (b.pattern && b.pattern !== a.pattern) {
    changes.push({
      severity: direction === "request" ? "breaking" : "non-breaking",
      code: "CONSTRAINT_TIGHTENED",
      method,
      path: endpointPath,
      location,
      before: a.pattern,
      after: b.pattern,
      message: `${location} changed/added regex pattern (${a.pattern ?? "none"} -> ${b.pattern}).`,
    });
  } else if (a.pattern && !b.pattern) {
    changes.push({
      severity: "non-breaking",
      code: "CONSTRAINT_RELAXED",
      method,
      path: endpointPath,
      location,
      before: a.pattern,
      after: undefined,
      message: `${location} removed regex pattern (${a.pattern}).`,
    });
  }

  if (b.format && b.format !== a.format) {
    changes.push({
      severity: direction === "request" ? "breaking" : "non-breaking",
      code: "CONSTRAINT_TIGHTENED",
      method,
      path: endpointPath,
      location,
      before: a.format,
      after: b.format,
      message: `${location} changed/added format (${a.format ?? "none"} -> ${b.format}).`,
    });
  } else if (a.format && !b.format) {
    changes.push({
      severity: "non-breaking",
      code: "CONSTRAINT_RELAXED",
      method,
      path: endpointPath,
      location,
      before: a.format,
      after: undefined,
      message: `${location} removed format (${a.format}).`,
    });
  }

  // 5. Array items recursion
  if (a.items || b.items) {
    diffSchema({
      beforeRoot,
      afterRoot,
      beforeSchema: a.items,
      afterSchema: b.items,
      direction,
      method,
      endpointPath,
      location: `${location}[]`,
      changes,
      visitedPairs,
    });
  }

  // 6. Object properties comparison
  const propsA = a.properties && typeof a.properties === "object" ? a.properties : {};
  const propsB = b.properties && typeof b.properties === "object" ? b.properties : {};
  const reqA = new Set<string>(Array.isArray(a.required) ? a.required : []);
  const reqB = new Set<string>(Array.isArray(b.required) ? b.required : []);

  const allKeys = new Set([...Object.keys(propsA), ...Object.keys(propsB)]);
  for (const propKey of allKeys) {
    const hasA = propKey in propsA;
    const hasB = propKey in propsB;
    const propLoc = `${location}.${propKey}`;

    if (hasA && !hasB) {
      changes.push({
        severity: "breaking",
        code: "PROPERTY_REMOVED",
        method,
        path: endpointPath,
        location: propLoc,
        message: `Property "${propKey}" was removed at ${propLoc}.`,
      });
    } else if (!hasA && hasB) {
      const isReq = reqB.has(propKey);
      if (direction === "request" && isReq) {
        changes.push({
          severity: "breaking",
          code: "REQUIRED_PROPERTY_ADDED",
          method,
          path: endpointPath,
          location: propLoc,
          message: `New required request property "${propKey}" added at ${propLoc}.`,
        });
      } else {
        changes.push({
          severity: "non-breaking",
          code: "OPTIONAL_PROPERTY_ADDED",
          method,
          path: endpointPath,
          location: propLoc,
          message: `New ${isReq ? "required" : "optional"} ${direction} property "${propKey}" added at ${propLoc}.`,
        });
      }
    } else {
      const wasReq = reqA.has(propKey);
      const isReq = reqB.has(propKey);

      if (!wasReq && isReq) {
        changes.push({
          severity: direction === "request" ? "breaking" : "non-breaking",
          code: "PROPERTY_MADE_REQUIRED",
          method,
          path: endpointPath,
          location: propLoc,
          before: false,
          after: true,
          message: `${direction === "request" ? "Request" : "Response"} property "${propKey}" became required at ${propLoc}.`,
        });
      } else if (wasReq && !isReq) {
        changes.push({
          severity: direction === "response" ? "breaking" : "non-breaking",
          code: "PROPERTY_MADE_OPTIONAL",
          method,
          path: endpointPath,
          location: propLoc,
          before: true,
          after: false,
          message: `${direction === "response" ? "Response" : "Request"} property "${propKey}" became optional at ${propLoc}.`,
        });
      }

      diffSchema({
        beforeRoot,
        afterRoot,
        beforeSchema: propsA[propKey],
        afterSchema: propsB[propKey],
        direction,
        method,
        endpointPath,
        location: propLoc,
        changes,
        visitedPairs,
      });
    }
  }
}

function resolveOperationParameters(
  root: Record<string, any>,
  pathItem: any,
  operation: any
): Map<string, any> {
  const rawParams = [
    ...(Array.isArray(pathItem?.parameters) ? pathItem.parameters : []),
    ...(Array.isArray(operation?.parameters) ? operation.parameters : []),
  ];
  const map = new Map<string, any>();
  for (const raw of rawParams) {
    const { node: resolved } = resolveNodeWithRef(root, raw);
    if (resolved && resolved.name && resolved.in) {
      map.set(`${resolved.in}:${resolved.name}`, resolved);
    }
  }
  return map;
}

function extractRequestBodyInfo(
  root: Record<string, any>,
  operation: any,
  paramsMap: Map<string, any>
): { required: boolean; mediaTypes: Record<string, any> } | null {
  if (operation?.requestBody) {
    const { node: body } = resolveNodeWithRef(root, operation.requestBody);
    const content = body?.content || {};
    const mediaTypes: Record<string, any> = {};
    for (const [ct, mt] of Object.entries(content) as [string, any][]) {
      mediaTypes[ct] = mt?.schema;
    }
    return {
      required: Boolean(body?.required),
      mediaTypes,
    };
  }

  // Swagger 2.0 `in: "body"` fallback
  for (const param of paramsMap.values()) {
    if (param.in === "body" && param.schema) {
      return {
        required: Boolean(param.required),
        mediaTypes: { "application/json": param.schema },
      };
    }
  }

  return null;
}

function extractResponseMediaSchemas(
  root: Record<string, any>,
  responseNode: any
): Record<string, any> {
  const { node: resolved } = resolveNodeWithRef(root, responseNode);
  if (!resolved || typeof resolved !== "object") return {};

  if (resolved.content && typeof resolved.content === "object") {
    const mediaTypes: Record<string, any> = {};
    for (const [ct, mt] of Object.entries(resolved.content) as [string, any][]) {
      mediaTypes[ct] = mt?.schema;
    }
    return mediaTypes;
  }

  // Swagger 2.0 `response.schema` fallback
  if (resolved.schema) {
    return { "application/json": resolved.schema };
  }

  return {};
}

function compileDiffRegex(pattern: string, field: string): RegExp {
  try {
    return new RegExp(pattern);
  } catch (err: any) {
    throw new ConfigValidationError(
      field,
      `Invalid regular expression "${pattern}": ${err?.message || String(err)}`
    );
  }
}

function shouldExcludeForDiff(
  endpointPath: string,
  method: string,
  tags: string[],
  config?: IConfig
): boolean {
  const excludeConfig = config?.endpoints?.exclude;
  const includeConfig = config?.endpoints?.include;

  if (includeConfig) {
    const matchesTags =
      includeConfig.tags && includeConfig.tags.length > 0
        ? tags.some((tag) => includeConfig.tags!.includes(tag))
        : true;
    const matchesEndpoints =
      includeConfig.endpoints && includeConfig.endpoints.length > 0
        ? includeConfig.endpoints.some((ep) => {
            const methodMatches = !ep.method || ep.method.toLowerCase() === method.toLowerCase();
            if (ep.path) return endpointPath === ep.path && methodMatches;
            if (ep.regex) {
              return compileDiffRegex(ep.regex, "endpoints.include.endpoints.regex").test(endpointPath) && methodMatches;
            }
            return false;
          })
        : true;
    if (!matchesTags || !matchesEndpoints) return true;
  }

  if (excludeConfig) {
    if (excludeConfig.tags && excludeConfig.tags.length > 0) {
      if (tags.some((tag) => excludeConfig.tags!.includes(tag))) return true;
    }
    if (excludeConfig.endpoints && excludeConfig.endpoints.length > 0) {
      const excluded = excludeConfig.endpoints.some((ep) => {
        const methodMatches = !ep.method || ep.method.toLowerCase() === method.toLowerCase();
        if (ep.path) return endpointPath === ep.path && methodMatches;
        if (ep.regex) {
          return compileDiffRegex(ep.regex, "endpoints.exclude.endpoints.regex").test(endpointPath) && methodMatches;
        }
        return false;
      });
      if (excluded) return true;
    }
  }

  return false;
}

/**
 * Compare two parsed OpenAPI specifications and classify breaking vs non-breaking changes.
 *
 * @public
 */
export function diffOpenApiSpecs(
  beforeSpec: IOpenApiSpec | Record<string, any>,
  afterSpec: IOpenApiSpec | Record<string, any>,
  options?: { config?: IConfig }
): {
  identical: boolean;
  fromVersion?: string;
  toVersion?: string;
  fromSha256: string;
  toSha256: string;
  breakingCount: number;
  nonBreakingCount: number;
  changes: SpecChangeItem[];
} {
  const fromSha256 = computeSpecHash(beforeSpec);
  const toSha256 = computeSpecHash(afterSpec);
  const fromVersion = extractSpecMetadata(beforeSpec).specVersion;
  const toVersion = extractSpecMetadata(afterSpec).specVersion;

  if (fromSha256 === toSha256) {
    return {
      identical: true,
      fromVersion,
      toVersion,
      fromSha256,
      toSha256,
      breakingCount: 0,
      nonBreakingCount: 0,
      changes: [],
    };
  }

  const changes: SpecChangeItem[] = [];
  const config = options?.config;

  // 1. Check default server URL changes (when config doesn't pin an explicit string server)
  if (typeof config?.server !== "string") {
    const serverIdx = typeof config?.server === "number" ? config.server : 0;
    const beforeServer = beforeSpec?.servers?.[serverIdx]?.url;
    const afterServer = afterSpec?.servers?.[serverIdx]?.url;
    if (beforeServer && beforeServer !== afterServer) {
      changes.push({
        severity: "breaking",
        code: "SERVER_URL_CHANGED",
        location: `servers[${serverIdx}].url`,
        before: beforeServer,
        after: afterServer,
        message: `Default server URL changed (${beforeServer} -> ${afterServer ?? "(removed)"}).`,
      });
    }
  }

  // 2. Collect operations keyed by "METHOD /path"
  type OpEntry = { path: string; method: string; pathItem: any; op: any };
  const collectOps = (spec: Record<string, any>): Map<string, OpEntry> => {
    const map = new Map<string, OpEntry>();
    const paths = spec?.paths || {};
    for (const epPath of Object.keys(paths)) {
      const pathItem = paths[epPath];
      if (!pathItem || typeof pathItem !== "object") continue;
      for (const methodKey of Object.keys(pathItem)) {
        const m = methodKey.toLowerCase();
        if (!HTTP_METHODS.includes(m as any)) continue;
        const op = pathItem[methodKey];
        const tags: string[] = Array.isArray(op?.tags) ? op.tags : [];
        if (shouldExcludeForDiff(epPath, m, tags, config)) continue;
        map.set(`${m.toUpperCase()} ${epPath}`, {
          path: epPath,
          method: m.toUpperCase(),
          pathItem,
          op,
        });
      }
    }
    return map;
  };

  const beforeOps = collectOps(beforeSpec);
  const afterOps = collectOps(afterSpec);

  // 3. Compare operations
  for (const [opKey, beforeEntry] of beforeOps.entries()) {
    const afterEntry = afterOps.get(opKey);
    if (!afterEntry) {
      changes.push({
        severity: "breaking",
        code: "ENDPOINT_REMOVED",
        method: beforeEntry.method,
        path: beforeEntry.path,
        message: `Endpoint ${beforeEntry.method} ${beforeEntry.path} was removed.`,
      });
      continue;
    }

    const { op: opA, pathItem: pathItemA, method, path: epPath } = beforeEntry;
    const { op: opB, pathItem: pathItemB } = afterEntry;

    // Deprecation change
    if (!opA?.deprecated && opB?.deprecated) {
      changes.push({
        severity: "non-breaking",
        code: "ENDPOINT_DEPRECATED",
        method,
        path: epPath,
        message: `Endpoint ${method} ${epPath} was marked deprecated.`,
      });
    }

    // OperationId change (breaks generated hook/function/type names when useOperationId is enabled)
    if (opA?.operationId && opA.operationId !== opB?.operationId) {
      changes.push({
        severity: "breaking",
        code: "OPERATION_ID_CHANGED",
        method,
        path: epPath,
        location: "operationId",
        before: opA.operationId,
        after: opB?.operationId,
        message: `operationId changed on ${method} ${epPath} ("${opA.operationId}" -> "${opB?.operationId ?? "(removed)"}").`,
      });
    }

    // Parameters comparison (path, query, header — excluding Swagger 2.0 body param handled below)
    const paramsA = resolveOperationParameters(beforeSpec, pathItemA, opA);
    const paramsB = resolveOperationParameters(afterSpec, pathItemB, opB);

    for (const [paramKey, pA] of paramsA.entries()) {
      if (pA.in === "body") continue;
      const pB = paramsB.get(paramKey);
      const loc = `${pA.in}.${pA.name}`;
      if (!pB) {
        changes.push({
          severity: "breaking",
          code: "PARAM_REMOVED",
          method,
          path: epPath,
          location: loc,
          message: `Parameter "${pA.name}" (${pA.in}) was removed from ${method} ${epPath}.`,
        });
        continue;
      }

      const reqA = Boolean(pA.required || pA.in === "path");
      const reqB = Boolean(pB.required || pB.in === "path");
      if (!reqA && reqB) {
        changes.push({
          severity: "breaking",
          code: "PARAM_MADE_REQUIRED",
          method,
          path: epPath,
          location: loc,
          before: false,
          after: true,
          message: `Parameter "${pA.name}" (${pA.in}) became required on ${method} ${epPath}.`,
        });
      } else if (reqA && !reqB) {
        changes.push({
          severity: "non-breaking",
          code: "PARAM_MADE_OPTIONAL",
          method,
          path: epPath,
          location: loc,
          before: true,
          after: false,
          message: `Parameter "${pA.name}" (${pA.in}) became optional on ${method} ${epPath}.`,
        });
      }

      diffSchema({
        beforeRoot: beforeSpec,
        afterRoot: afterSpec,
        beforeSchema: pA.schema || pA,
        afterSchema: pB.schema || pB,
        direction: "request",
        method,
        endpointPath: epPath,
        location: loc,
        changes,
        visitedPairs: new Set(),
      });
    }

    for (const [paramKey, pB] of paramsB.entries()) {
      if (pB.in === "body") continue;
      if (!paramsA.has(paramKey)) {
        const isReq = Boolean(pB.required || pB.in === "path");
        changes.push({
          severity: isReq ? "breaking" : "non-breaking",
          code: isReq ? "REQUIRED_PARAM_ADDED" : "OPTIONAL_PARAM_ADDED",
          method,
          path: epPath,
          location: `${pB.in}.${pB.name}`,
          message: `Added ${isReq ? "required" : "optional"} parameter "${pB.name}" (${pB.in}) to ${method} ${epPath}.`,
        });
      }
    }

    // RequestBody comparison
    const bodyA = extractRequestBodyInfo(beforeSpec, opA, paramsA);
    const bodyB = extractRequestBodyInfo(afterSpec, opB, paramsB);

    if (bodyA && !bodyB) {
      changes.push({
        severity: "breaking",
        code: "REQUEST_BODY_REMOVED",
        method,
        path: epPath,
        location: "requestBody",
        message: `Request body was removed from ${method} ${epPath}.`,
      });
    } else if (!bodyA && bodyB) {
      changes.push({
        severity: bodyB.required ? "breaking" : "non-breaking",
        code: bodyB.required ? "REQUIRED_BODY_ADDED" : "OPTIONAL_BODY_ADDED",
        method,
        path: epPath,
        location: "requestBody",
        message: `Added ${bodyB.required ? "required" : "optional"} request body to ${method} ${epPath}.`,
      });
    } else if (bodyA && bodyB) {
      if (!bodyA.required && bodyB.required) {
        changes.push({
          severity: "breaking",
          code: "BODY_MADE_REQUIRED",
          method,
          path: epPath,
          location: "requestBody",
          message: `Request body became required on ${method} ${epPath}.`,
        });
      } else if (bodyA.required && !bodyB.required) {
        changes.push({
          severity: "non-breaking",
          code: "BODY_MADE_OPTIONAL",
          method,
          path: epPath,
          location: "requestBody",
          message: `Request body became optional on ${method} ${epPath}.`,
        });
      }

      const ctKeysA = Object.keys(bodyA.mediaTypes);
      const primaryCtA = ctKeysA[0];
      if (primaryCtA) {
        if (!(primaryCtA in bodyB.mediaTypes)) {
          const fallbackCtB = Object.keys(bodyB.mediaTypes)[0];
          if (!fallbackCtB) {
            changes.push({
              severity: "breaking",
              code: "REQUEST_MEDIA_TYPE_REMOVED",
              method,
              path: epPath,
              location: `requestBody.${primaryCtA}`,
              message: `Request content-type "${primaryCtA}" removed on ${method} ${epPath}.`,
            });
          } else {
            diffSchema({
              beforeRoot: beforeSpec,
              afterRoot: afterSpec,
              beforeSchema: bodyA.mediaTypes[primaryCtA],
              afterSchema: bodyB.mediaTypes[fallbackCtB],
              direction: "request",
              method,
              endpointPath: epPath,
              location: "requestBody",
              changes,
              visitedPairs: new Set(),
            });
          }
        } else {
          diffSchema({
            beforeRoot: beforeSpec,
            afterRoot: afterSpec,
            beforeSchema: bodyA.mediaTypes[primaryCtA],
            afterSchema: bodyB.mediaTypes[primaryCtA],
            direction: "request",
            method,
            endpointPath: epPath,
            location: "requestBody",
            changes,
            visitedPairs: new Set(),
          });
        }
      }
    }

    // Responses comparison
    const responsesA = opA?.responses || {};
    const responsesB = opB?.responses || {};

    for (const statusCode of Object.keys(responsesA)) {
      const is2xx = statusCode.startsWith("2");
      if (!(statusCode in responsesB)) {
        changes.push({
          severity: is2xx ? "breaking" : "non-breaking",
          code: "RESPONSE_STATUS_REMOVED",
          method,
          path: epPath,
          location: `response.${statusCode}`,
          message: `Response status ${statusCode} removed from ${method} ${epPath}.`,
        });
        continue;
      }

      const mediaA = extractResponseMediaSchemas(beforeSpec, responsesA[statusCode]);
      const mediaB = extractResponseMediaSchemas(afterSpec, responsesB[statusCode]);
      const ctA = Object.keys(mediaA)[0];
      if (ctA) {
        if (!(ctA in mediaB)) {
          const fallbackCtB = Object.keys(mediaB)[0];
          if (!fallbackCtB && is2xx) {
            changes.push({
              severity: "breaking",
              code: "RESPONSE_MEDIA_TYPE_REMOVED",
              method,
              path: epPath,
              location: `response.${statusCode}.${ctA}`,
              message: `Response content-type "${ctA}" removed for ${statusCode} on ${method} ${epPath}.`,
            });
          } else if (fallbackCtB) {
            diffSchema({
              beforeRoot: beforeSpec,
              afterRoot: afterSpec,
              beforeSchema: mediaA[ctA],
              afterSchema: mediaB[fallbackCtB],
              direction: "response",
              method,
              endpointPath: epPath,
              location: `response.${statusCode}`,
              changes,
              visitedPairs: new Set(),
            });
          }
        } else {
          diffSchema({
            beforeRoot: beforeSpec,
            afterRoot: afterSpec,
            beforeSchema: mediaA[ctA],
            afterSchema: mediaB[ctA],
            direction: "response",
            method,
            endpointPath: epPath,
            location: `response.${statusCode}`,
            changes,
            visitedPairs: new Set(),
          });
        }
      }
    }
  }

  for (const [opKey, afterEntry] of afterOps.entries()) {
    if (!beforeOps.has(opKey)) {
      changes.push({
        severity: "non-breaking",
        code: "ENDPOINT_ADDED",
        method: afterEntry.method,
        path: afterEntry.path,
        message: `Added new endpoint ${afterEntry.method} ${afterEntry.path}.`,
      });
    }
  }

  const breakingCount = changes.filter((c) => c.severity === "breaking").length;
  const nonBreakingCount = changes.filter((c) => c.severity === "non-breaking").length;

  return {
    identical: false,
    fromVersion,
    toVersion,
    fromSha256,
    toSha256,
    breakingCount,
    nonBreakingCount,
    changes,
  };
}

async function fetchAndParseSpecSource(
  source: IApiSource,
  authOverride?: ISpecAuth
): Promise<IOpenApiSpec> {
  const effectiveSource: IApiSource = authOverride
    ? { url: extractApiUrl(source), auth: authOverride }
    : source;
  const specUrl = extractApiUrl(effectiveSource);
  const specAuth = extractApiAuth(effectiveSource);

  let rawData: any;
  const isUrl = specUrl.startsWith("http://") || specUrl.startsWith("https://");

  if (isUrl) {
    try {
      const authConfig = buildAuthConfig(specAuth);
      const response = await axios.get(specUrl, {
        timeout: 15000,
        maxContentLength: 50 * 1024 * 1024,
        maxBodyLength: 50 * 1024 * 1024,
        ...authConfig,
      });
      rawData = response.data;
    } catch (err: any) {
      throw new SpecFetchError(specUrl, err);
    }
  } else {
    const filePath = path.isAbsolute(specUrl)
      ? specUrl
      : path.join(process.cwd(), specUrl);
    rawData = await fs.promises.readFile(filePath, "utf-8");
  }

  const normalized = isJson(rawData) ? rawData : yamlStringToJson(rawData);
  if (!isPlainObject(normalized)) {
    throw new Error(
      typeof rawData === "string" && /^\s*<(?:!doctype|html)/i.test(rawData)
        ? `Received HTML instead of a valid JSON/YAML OpenAPI specification from "${redactUrl(specUrl)}".`
        : `Spec content from "${redactUrl(specUrl)}" did not parse into a valid JSON or YAML OpenAPI object.`
    );
  }
  return (await SwaggerParser.parse(normalized as any)) as IOpenApiSpec;
}

/**
 * Compare configured API specs against their locked `.openapi-sync/snapshots/<api>.json`
 * baseline (or explicit `--from` / `--to` spec files/URLs) and classify breaking vs
 * non-breaking changes.
 *
 * **Agent-safe & read-only** — writes no files to disk.
 *
 * @public
 */
export async function DiffSpecs(options?: DiffSpecsOptions): Promise<SpecDiffResult> {
  const silent = options?.silent ?? false;
  const log = makeLogger(silent);

  const result: SpecDiffResult = {
    success: false,
    hasBreakingChanges: false,
    totalBreaking: 0,
    totalNonBreaking: 0,
    apis: {},
    errors: [],
  };

  try {
    // Standalone `--from` and `--to` comparison without requiring a config file
    if (options?.from && options?.to && !options?.config) {
      const targetName = options.apiName || "spec";
      const [beforeSpec, afterSpec] = await Promise.all([
        fetchAndParseSpecSource(options.from, options.auth),
        fetchAndParseSpecSource(options.to, options.auth),
      ]);

      const diff = diffOpenApiSpecs(beforeSpec, afterSpec);
      result.apis[targetName] = {
        apiName: targetName,
        hasBaseline: true,
        baselineSource: redactUrl(options.from),
        targetSource: redactUrl(options.to),
        ...diff,
      };
      result.totalBreaking = diff.breakingCount;
      result.totalNonBreaking = diff.nonBreakingCount;
      result.hasBreakingChanges = diff.breakingCount > 0;
      result.success = !(options.failOnBreaking && result.hasBreakingChanges);

      logDiffSummary(log, result);
      return result;
    }

    let config = options?.config || null;
    if (!config) {
      const loaded = tryLoadConfig(undefined, options?.cliArgs);
      if (!loaded.config) {
        const errMsg = loaded.error || "No openapi.sync configuration file found.";
        result.errors.push(errMsg);
        log.error(`❌ ${errMsg}`);
        return result;
      }
      config = loaded.config;
    }

    if (options?.apiName && !config.api[options.apiName]) {
      throw new UnknownApiError(options.apiName, Object.keys(config.api));
    }

    const apiNames = options?.apiName ? [options.apiName] : Object.keys(config.api);

    for (const apiName of apiNames) {
      const apiSource = config.api[apiName];
      const targetSource: IApiSource = options?.to || apiSource;

      let beforeSpec: IOpenApiSpec | null = null;
      const safeFrom = options?.from ? redactUrl(options.from) : undefined;
      let baselineSource = safeFrom || getRelativeSnapshotPath(apiName);
      const safeTargetSource = redactUrl(extractApiUrl(targetSource));

      if (options?.from) {
        try {
          beforeSpec = await fetchAndParseSpecSource(options.from, options.auth);
        } catch (err: any) {
          const msg = `[${apiName}] Could not load baseline spec "${safeFrom}": ${err.message}`;
          result.errors.push(msg);
          result.apis[apiName] = {
            apiName,
            hasBaseline: false,
            baselineSource: safeFrom!,
            targetSource: safeTargetSource,
            identical: false,
            breakingCount: 0,
            nonBreakingCount: 0,
            changes: [],
            error: msg,
            code: err?.code,
          };
          continue;
        }
      } else {
        beforeSpec = loadSpecSnapshot(apiName);
        if (!beforeSpec) {
          const msg =
            `[${apiName}] No baseline snapshot found at ${baselineSource}. ` +
            `Run \`npx openapi-sync\` first to record a snapshot, or pass \`--from <spec>\`.`;
          result.errors.push(msg);
          result.apis[apiName] = {
            apiName,
            hasBaseline: false,
            baselineSource,
            targetSource: safeTargetSource,
            identical: false,
            breakingCount: 0,
            nonBreakingCount: 0,
            changes: [],
            error: msg,
            code: "SPEC_LOCK_MISSING",
          };
          continue;
        }
      }

      let afterSpec: IOpenApiSpec;
      try {
        afterSpec = await fetchAndParseSpecSource(targetSource, options?.auth);
      } catch (err: any) {
        const msg = `[${apiName}] Could not load target spec: ${err.message}`;
        result.errors.push(msg);
        result.apis[apiName] = {
          apiName,
          hasBaseline: true,
          baselineSource,
          targetSource: safeTargetSource,
          identical: false,
          breakingCount: 0,
          nonBreakingCount: 0,
          changes: [],
          error: msg,
          code: err?.code,
        };
        continue;
      }

      const diff = diffOpenApiSpecs(beforeSpec, afterSpec, { config });
      result.apis[apiName] = {
        apiName,
        hasBaseline: true,
        baselineSource,
        targetSource: safeTargetSource,
        ...diff,
      };
      result.totalBreaking += diff.breakingCount;
      result.totalNonBreaking += diff.nonBreakingCount;
    }

    result.hasBreakingChanges = result.totalBreaking > 0;
    result.success =
      result.errors.length === 0 &&
      !(options?.failOnBreaking && result.hasBreakingChanges);

    logDiffSummary(log, result);
    return result;
  } catch (err: any) {
    const msg = err instanceof Error ? err.message : String(err);
    result.errors.push(msg);
    log.error(`❌ Error: ${msg}`);
    return result;
  }
}

function logDiffSummary(log: ReturnType<typeof makeLogger>, result: SpecDiffResult): void {
  for (const [apiName, report] of Object.entries(result.apis)) {
    if (report.error) {
      log.error(`❌ ${report.error}`);
      continue;
    }
    if (report.identical) {
      log.log(`✅ ${apiName}: No changes (spec matches baseline${report.toVersion ? ` v${report.toVersion}` : ""}).`);
      continue;
    }

    const versionLabel =
      report.fromVersion || report.toVersion
        ? ` (${report.fromVersion ?? "?"} -> ${report.toVersion ?? "?"})`
        : "";
    log.log(
      `\n📊 ${apiName}${versionLabel}: ${report.breakingCount} breaking, ${report.nonBreakingCount} non-breaking change(s)`
    );
    for (const c of report.changes) {
      const icon = c.severity === "breaking" ? "❌ [BREAKING]" : "ℹ️  [NON-BREAKING]";
      log.log(`  ${icon} ${c.code}: ${c.message}`);
    }
  }
}
