import fs from "fs";
import path from "path";
import {
	capitalize,
	escapeJsDoc,
	escapeJsTemplateLiteral,
	escapePythonDocstring,
	getEndpointDetails,
	isJson,
	isPlainObject,
	isValidJsIdentifier,
	JSONStringify,
	redactUrl,
	renderTypeRefMD,
	sanitizeTsIdentifier,
	serializeJsLiteral,
	serializeJsString,
	serializePythonString,
	validateApiName,
	validateCustomFolderPath,
	validateFolderSegment,
	assertPathWithinBase,
	yamlStringToJson,
	mergeCustomCode,
	sanitizePythonIdentifier,
	resolveOpenApiParamType,
} from "../helpers";
import {
	IApiSource,
	IConfig,
	IConfigReplaceWord,
	IOpenApiMediaTypeSpec,
	IOpenApiParameterSpec,
	IOpenApiRequestBodySpec,
	IOpenApiResponseSpec,
	IOpenApiSecuritySchemes,
	IOpenApiSpec,
	IOpenApSchemaSpec,
} from "../types";
import { buildAuthConfig, extractApiUrl, extractApiAuth } from "./spec-auth";
import { ConfigValidationError, SpecFetchError } from "../errors";
import {
	loadVerifiedSnapshotSpec,
	recordSpecLockAndSnapshot,
	verifySpecPinAndLock,
} from "./lock";
import {
	AutoSyncScheduler,
	resolveSyncExecutionPlan,
} from "./state-machine";
import isEqual from "lodash.isequal";
import axios, { Method } from "axios";
import axiosRetry from "axios-retry";
import SwaggerParser from "@apidevtools/swagger-parser";
import { getState, setState } from "./state";
import { CurlGenerator } from "curl-generator";
import { EndpointInfo } from "../client-generators";
import { storeEndpoints, getStoredEndpoints } from "./endpoint-store";
import { makeLogger } from "../logger";
import {
	SharedPathEndpointDescriptor,
	renderEndpointsWithSharedPaths,
} from "./endpoint-shared-paths";

const autoSyncScheduler = new AutoSyncScheduler();

/**
 * Stop scheduled `refetchInterval` auto-sync timers for one API or all APIs.
 *
 * @public
 */
export const stopAutoSync = (apiName?: string): number =>
	autoSyncScheduler.stop(apiName);

/**
 * Inspect lifecycle state (`idle` | `scheduled` | `running` | `stopped`) of
 * managed `refetchInterval` auto-sync timers.
 *
 * @public
 */
export const getAutoSyncStatus = (apiName?: string) =>
	autoSyncScheduler.getStatus(apiName);

const formatTypeJsDoc = (description: string): string => {
	return (
		" *  " +
		escapeJsDoc(description)
			.split("\n")
			.filter((line: string) => line.trim() !== "")
			.join(`  \n *${"  ".repeat(1)}`)
	);
};

const parseJsonPointerParts = (ref: string): string[] => {
	if (!ref.startsWith("#/")) return [];
	return ref
		.slice(2)
		.split("/")
		.map((part) => {
			const unescaped = part.replace(/~1/g, "/").replace(/~0/g, "~");
			if (!unescaped.includes("%")) return unescaped;
			try {
				return decodeURIComponent(unescaped);
			} catch {
				return unescaped;
			}
		});
};

const resolveLocalJsonPointer = (doc: any, ref: string): any => {
	if (!doc || typeof doc !== "object" || typeof ref !== "string" || !ref.startsWith("#/")) {
		return undefined;
	}
	const parts = parseJsonPointerParts(ref);
	let cur: any = doc;
	for (const part of parts) {
		if (part === "__proto__" || part === "constructor" || part === "prototype") {
			return undefined;
		}
		if (cur && typeof cur === "object" && Object.prototype.hasOwnProperty.call(cur, part)) {
			cur = cur[part];
		} else {
			return undefined;
		}
	}
	return cur;
};

const compileConfigRegex = (
	pattern: string,
	flags: string | undefined,
	field: string,
): RegExp => {
	try {
		return new RegExp(pattern, flags);
	} catch (err: any) {
		throw new ConfigValidationError(
			field,
			`Invalid regular expression "${pattern}": ${err?.message || String(err)}`,
		);
	}
};

const resolveParameterSpec = (
	spec: IOpenApiSpec,
	param: any,
	visited: Set<string> = new Set(),
): any => {
	if (!param) return param;
	if (param.$ref && typeof param.$ref === "string") {
		if (param.$ref.startsWith("#/")) {
			if (visited.has(param.$ref)) return param;
			const resolved = resolveLocalJsonPointer(spec, param.$ref);
			if (resolved) {
				const nextVisited = new Set(visited);
				nextVisited.add(param.$ref);
				return resolveParameterSpec(spec, resolved, nextVisited);
			}
		}
	}
	return param;
};

const resolveSchemaSpec = (
	spec: IOpenApiSpec,
	schema: any,
	visited: Set<string> = new Set(),
): any => {
	if (!schema) return schema;
	if (schema.$ref && typeof schema.$ref === "string") {
		if (schema.$ref.startsWith("#/")) {
			if (visited.has(schema.$ref)) return schema;
			const resolved = resolveLocalJsonPointer(spec, schema.$ref);
			if (resolved) {
				const nextVisited = new Set(visited);
				nextVisited.add(schema.$ref);
				return resolveSchemaSpec(spec, resolved, nextVisited);
			}
		}
	}
	return schema;
};

// Create an Axios instance
const apiClient = axios.create({
	timeout: 60000, // Timeout after 1min
	maxContentLength: 50 * 1024 * 1024,
	maxBodyLength: 50 * 1024 * 1024,
});

// Configure axios-retry
axiosRetry(apiClient, {
	retries: 5, // Bounded retry attempts for transient network errors
	retryCondition: (error) => {
		// Retry on network error
		return (
			error.code === "ECONNABORTED" ||
			(typeof error.message === "string" && error.message.includes("Network Error"))
		);
	},
	retryDelay: (retryCount) => {
		return retryCount * 1000; // Linear back-off: 1s, 2s, 3s, etc.
	},
});

/**
 * Write file with custom code preservation
 *
 * Writes generated content to a file while preserving any custom code sections
 * that exist between special marker comments. This allows users to add custom
 * code that won't be overwritten during regeneration.
 *
 * @param {string} filePath - Absolute path to the file to write
 * @param {string} generatedContent - Newly generated content
 * @param {IConfig} config - OpenAPI sync configuration containing custom code settings
 * @returns {Promise<string>} The absolute path of the file that was written
 * @throws {Error} When file write operations fail
 *
 * @internal
 */
const writeFileWithCustomCode = async (
	filePath: string,
	generatedContent: string,
	config: IConfig,
): Promise<string> => {
	// Check if custom code preservation is enabled (default: true)
	const customCodeEnabled = config?.customCode?.enabled !== false;

	if (!customCodeEnabled) {
		// No custom code preservation - just write the file directly
		await fs.promises.writeFile(filePath, generatedContent);
		return filePath;
	}

	// Read existing file if it exists
	let existingContent: string | null = null;
	try {
		existingContent = await fs.promises.readFile(filePath, "utf-8");
	} catch (error) {
		// File doesn't exist yet - that's okay, we'll create it
	}

	// Merge with custom code
	const commentPrefix: "//" | "#" = filePath.endsWith(".py") ? "#" : "//";
	const finalContent = mergeCustomCode(generatedContent, existingContent, {
		position: config?.customCode?.position || "bottom",
		markerText: config?.customCode?.markerText,
		includeInstructions: config?.customCode?.includeInstructions,
		commentPrefix,
	});

	// Write the merged content
	await fs.promises.writeFile(filePath, finalContent);
	return filePath;
};

/**
 * Core OpenAPI synchronization function
 *
 * Fetches and parses an OpenAPI specification, then generates TypeScript types,
 * endpoint functions, validation schemas, and optionally API clients. Supports
 * folder splitting, custom code preservation, and automatic refetching.
 *
 * @param {string} apiUrl - URL or local file path to the OpenAPI specification (JSON or YAML). URLs must start with http:// or https://. Local paths can be relative to project root or absolute.
 * @param {string} apiName - Name identifier for this API (used in folder names and state)
 * @param {IConfig} config - Complete OpenAPI sync configuration
 * @param {number} [refetchInterval] - Optional interval in milliseconds to automatically refetch the spec
 * @returns {Promise<void>}
 * @throws {Error} When spec fetching, parsing, or file generation fails
 *
 * @internal
 */
const OpenapiSync = async (
	apiSource: IApiSource,
	apiName: string,
	config: IConfig,
	refetchInterval?: number,
	silent = false,
	writeFiles = true,
	syncOptions?: { frozen?: boolean; useSnapshot?: boolean },
) => {
	const res = await processOpenapiSync(
		apiSource,
		apiName,
		config,
		silent,
		writeFiles,
		syncOptions,
	);

	// auto sync if refetchInterval is provided
	const isAutoSyncAllowedEnv = () =>
		!(
			process.env.NODE_ENV &&
			["production", "prod", "test", "staging"].includes(process.env.NODE_ENV)
		);

	if (refetchInterval && !isNaN(refetchInterval) && refetchInterval > 0) {
		if (isAutoSyncAllowedEnv()) {
			const log = makeLogger(silent);
			autoSyncScheduler.schedule(
				apiName,
				refetchInterval,
				async () => {
					log.info(`🔄 Auto syncing ${apiName}`);
					return processOpenapiSync(
						apiSource,
						apiName,
						config,
						silent,
						writeFiles,
						syncOptions,
					);
				},
				(err) => {
					const msg = err instanceof Error ? err.message : String(err);
					log.error(`❌ Auto sync failed for ${apiName}: ${msg}`);
				},
				isAutoSyncAllowedEnv,
			);
		}
	}

	return res;
};

const processOpenapiSync = async (
	apiSource: IApiSource,
	apiName: string,
	config: IConfig,
	silent = false,
	writeFiles = true,
	syncOptions?: { frozen?: boolean; useSnapshot?: boolean },
) => {
	const safeApiName = validateApiName(apiName);
	const rootUsingCwd = process.cwd();
	const plan = resolveSyncExecutionPlan({
		frozen: syncOptions?.frozen,
		useSnapshot: syncOptions?.useSnapshot,
		writeFiles,
	});
	const apiUrl = extractApiUrl(apiSource);
	const specAuth = extractApiAuth(apiSource);
	const log = makeLogger(silent);

	let spec: IOpenApiSpec;

	if (!plan.allowNetworkFetch) {
		log.log(`📌 Loading pinned snapshot for ${apiName}...`);
		spec = loadVerifiedSnapshotSpec(apiName, apiSource);
	} else {
		// Helper function to check if path is a URL or local file
		const isUrl = (str: string): boolean => {
			return str.startsWith("http://") || str.startsWith("https://");
		};

		// Fetch spec from URL or read from local file
		let specData: any;
		try {
			if (isUrl(apiUrl)) {
				// Fetch from URL
				const authConfig = buildAuthConfig(specAuth);
				const specResponse = await apiClient.get(apiUrl, authConfig);
				specData = specResponse.data;
			} else {
				// Read from local file
				const filePath = path.isAbsolute(apiUrl)
					? apiUrl
					: path.join(rootUsingCwd, apiUrl);

				log.log(`📂 Reading local OpenAPI spec from: ${filePath}`);

				const fileContent = await fs.promises.readFile(filePath, "utf-8");
				specData = fileContent;
			}
		} catch (error: any) {
			if (
				!(
					process.env.NODE_ENV &&
					["production", "prod", "test", "staging"].includes(process.env.NODE_ENV)
				)
			) {
				const errMsg = error instanceof Error ? error.message : String(error);
				log.error(`Failed to load OpenAPI spec for ${apiName}: ${errMsg}`);
			}
			if (error instanceof SpecFetchError) {
				throw error;
			}
			if (typeof error?.message === "string" && error.message.includes("referenced in openapi-sync config is not set")) {
				throw error;
			}
			if (isUrl(apiUrl)) {
				const status = error?.response?.status;
				throw new SpecFetchError(apiUrl, error, status);
			}
			throw error;
		}

		if (!specData) {
			return { success: false, filesWritten: [], warnings: [] };
		}

		const source = isJson(specData) ? specData : yamlStringToJson(specData);
		if (!isPlainObject(source)) {
			const hint =
				typeof specData === "string" && /^\s*<(?:!doctype|html)/i.test(specData)
					? "Received HTML instead of a valid JSON/YAML OpenAPI specification."
					: "Spec content did not parse into a valid JSON or YAML OpenAPI object.";
			throw new Error(`Failed to parse OpenAPI spec for ${apiName}: ${hint}`);
		}

		// Parse the OpenAPI spec using swagger-parser with lenient parsing
		try {
			// Use lenient parsing by default (similar to redocly behavior)
			spec = (await SwaggerParser.parse(source as any)) as IOpenApiSpec;
		} catch (parseError) {
			const parseErrorMessage =
				parseError instanceof Error ? parseError.message : String(parseError);
			throw new Error(
				`Failed to parse OpenAPI spec for ${apiName}: ${parseErrorMessage}`,
			);
		}

		// Verify explicit config pins (version/sha256) and --frozen lockfile match before writing
		verifySpecPinAndLock({
			apiName,
			spec,
			apiSource,
			frozen: plan.enforceLockfile,
		});
	}

	const writtenFiles: string[] = [];

	const folderPath = path.join(config?.folder || "", safeApiName);
	assertPathWithinBase(
		path.resolve(rootUsingCwd, config?.folder || ""),
		path.resolve(rootUsingCwd, folderPath),
		"API output directory",
	);
	const isPython = config?.language === "python";
	const ext = isPython ? "py" : "ts";
	const isFolderSplit = Boolean(
		config?.folderSplit?.byTags ||
		typeof config?.folderSplit?.customFolder === "function",
	);

	// Initialize folder splitting data structures
	const folderGroups: Record<
		string,
		{
			endpoints: string;
			types: string;
			validation: string;
			endpointDescriptors?: SharedPathEndpointDescriptor[];
		}
	> = Object.create(null);

	// Helper function to determine folder name for an endpoint
	const getFolderName = (endpointData: {
		method: Method;
		path: string;
		summary?: string;
		operationId?: string;
		tags?: string[];
		parameters?: IOpenApiParameterSpec[];
		requestBody?: IOpenApiRequestBodySpec;
		responses?: IOpenApiResponseSpec;
	}): string => {
		// Use custom folder function if provided
		if (config?.folderSplit?.customFolder) {
			const customFolder = config.folderSplit.customFolder(endpointData);
			// console.log("customFolder", customFolder);
			if (customFolder) return validateCustomFolderPath(customFolder);
		}

		// Use tag-based splitting if enabled
		if (
			config?.folderSplit?.byTags &&
			endpointData.tags &&
			endpointData.tags.length > 0
		) {
			return validateFolderSegment(endpointData.tags[0], "tag");
		}

		// Default folder
		return "default";
	};

	const serverUrl =
		typeof config?.server === "string"
			? config?.server
			: spec?.servers?.[config?.server || 0]?.url || "";
	const typePrefix =
		typeof config?.types?.name?.prefix === "string"
			? config?.types.name.prefix
			: "I";
	const endpointPrefix =
		typeof config?.endpoints?.name?.prefix === "string"
			? config?.endpoints.name.prefix
			: "";
	const isSharedPaths = Boolean(config?.endpoints?.sharedPaths && !isPython);

	const getSharedComponentName = (
		componentName: string,
		componentType?:
			| "parameters"
			| "responses"
			| "schemas"
			| "requestBodies"
			| "headers"
			| "links"
			| "callbacks",
	) => {
		const defaultName = capitalize(componentName);
		if (config?.types?.name?.format) {
			const formattedName = config?.types.name.format(
				"shared",
				{
					name: componentName,
				},
				defaultName,
			);
			if (formattedName) return `${typePrefix}${formattedName}`;
		}
		return `${typePrefix}${defaultName}`;
	};

	const parseSchemaToType = (
		apiDoc: IOpenApiSpec,
		schema: IOpenApSchemaSpec,
		name: string,
		isRequired?: boolean,
		options?: {
			noSharedImport?: boolean;
			useComponentName?: boolean;
		},
		indentLevel: number = 0,
		visitedRefs: Set<string> = new Set(),
	) => {
		let overrideName = "";
		let componentName = "";
		let type = "";
		if (indentLevel > 25) {
			return "any";
		}
		if (schema) {
			if (schema.$ref) {
				if (schema.$ref[0] === "#") {
					let pathToComponentParts = parseJsonPointerParts(schema.$ref || "");

					// Handle both Swagger 2.0 (#/definitions/) and OpenAPI 3.x (#/components/schemas/)
					// For Swagger 2.0: ["definitions", "Pet"]
					// For OpenAPI 3.x: ["components", "schemas", "Pet"]
					const isSwagger2 = pathToComponentParts[0] === "definitions";

					// A "deep" $ref points into a nested property beyond a top-level component,
					// e.g. #/components/schemas/Dashboard/properties/kpis (5 parts).
					// Top-level refs are exactly 3 parts: ["components", "schemas", "Name"] or
					// 2 parts for Swagger 2: ["definitions", "Name"].
					const topLevelDepth = isSwagger2 ? 2 : 3;
					const isDeepRef = pathToComponentParts.length > topLevelDepth;

					const component = resolveLocalJsonPointer(
						apiDoc,
						schema.$ref,
					) as IOpenApSchemaSpec;

					if (component) {
						if (isDeepRef) {
							if (visitedRefs.has(schema.$ref)) {
								type += "any";
							} else {
								const nextVisited = new Set(visitedRefs);
								nextVisited.add(schema.$ref);
								// Deep pointer (e.g. into /properties/…): inline the resolved schema
								// instead of emitting a named reference that was never declared.
								type += parseSchemaToType(apiDoc, component, "", isRequired, {
									...options,
									useComponentName: false,
								}, indentLevel, nextVisited);
							}
						} else {
							if ((component as any)?.name) {
								overrideName = (component as any).name;
							}
							componentName =
								pathToComponentParts[pathToComponentParts.length - 1];

							let name = getSharedComponentName(componentName);
							if (name.includes(".")) {
								const nameParts = name.split(".");
								name = nameParts
									.map((part, i) => {
										if (i === 0) {
											return sanitizeTsIdentifier(
												part,
												`${typePrefix || "I"}Schema`,
											);
										}
										return `[${serializeJsString(part)}]`;
									})
									.join("");
							} else {
								name = sanitizeTsIdentifier(name, `${typePrefix || "I"}Schema`);
							}
							// Reference component via import instead of parsing
							type += `${options?.noSharedImport ? "" : "Shared."}${name}`;
						}
					}
				} else {
					type += "";
					//TODO $ref is a uri - use axios to fetch doc
				}
			} else if (schema.anyOf) {
				type += `(${schema.anyOf
					.map((v) =>
						parseSchemaToType(apiDoc, v, "", isRequired, {
							...options,
							useComponentName: false,
						}, indentLevel + 1, visitedRefs),
					)
					.filter((v) => !!v)
					.join("|")})`;
			} else if (schema.oneOf) {
				type += `(${schema.oneOf
					.map((v) =>
						parseSchemaToType(apiDoc, v, "", isRequired, {
							...options,
							useComponentName: false,
						}, indentLevel + 1, visitedRefs),
					)
					.filter((v) => !!v)
					.join("|")})`;
			} else if (schema.allOf) {
				type += `(${schema.allOf
					.map((v) =>
						parseSchemaToType(apiDoc, v, "", isRequired, {
							...options,
							useComponentName: false,
						}, indentLevel + 1, visitedRefs),
					)
					.filter((v) => !!v)
					.join("&")})`;
			} else if (schema.items) {
				type += `${parseSchemaToType(apiDoc, schema.items, "", false, {
					...options,
					useComponentName: false,
				}, indentLevel + 1, visitedRefs)}[]`;
			} else if (schema.properties) {
				//parse object key one at a time
				const objKeys = Object.keys(schema.properties);
				const requiredKeys = schema.required || [];
				let typeCnt = "";
				objKeys.forEach((key) => {
					let doc: string = "";

					if (
						!config?.types?.doc?.disable &&
						schema.properties?.[key]?.description
					) {
						doc = formatTypeJsDoc(schema.properties?.[key].description);
					}

					typeCnt +=
						(doc ? `/**\n${doc}\n */\n` : "") +
						`${parseSchemaToType(
							apiDoc,
							schema.properties?.[key] as IOpenApSchemaSpec,
							key,
							requiredKeys.includes(key),
							options,
							indentLevel + 1,
							visitedRefs,
						)}`;
				});
				if (typeCnt.length > 0) {
					type += `{\n${"    ".repeat(indentLevel)}${typeCnt}${"    ".repeat(
						indentLevel,
					)}}`;
				} else {
					type += "{[k: string]: any}";
				}
			} else if (schema.enum && schema.enum.length > 0) {
				// @ts-ignoreCheck if null is in the enum array
				const hasNullInEnum = schema.enum.includes(null);
				// Separate null from other enum values
				const nonNullValues = schema.enum
					.filter((v) => v !== null)
					.map((v) => serializeJsLiteral(v))
					.filter((v): v is string => v !== undefined);

				const needsParens =
					nonNullValues.length > 1 ||
					(nonNullValues.length > 0 && hasNullInEnum);

				if (needsParens) {
					type += "(";
				}

				// Add non-null enum values
				nonNullValues.forEach((v, i) => {
					type += `${i === 0 ? "" : "|"}${v}`;
				});

				// Add null if it's in the enum
				if (hasNullInEnum) {
					type += `${nonNullValues.length > 0 ? "|" : ""}null`;
				}

				if (needsParens) {
					type += ")";
				}
			} else if (schema.type) {
				const handleType = (_type: typeof schema.type) => {
					let typeCnt = "";
					if (typeof _type === "string") {
						if (
							[
								"string",
								"integer",
								"number",
								"array",
								"boolean",
								"null",
							].includes(_type)
						) {
							if (["integer", "number"].includes(_type)) {
								typeCnt += `number`;
							} else if (_type === "array") {
								//Since we would have already parsed the arrays keys above "schema.items" if it exists
								typeCnt += "any[]";
								/* if (schema.items) {
              typeCnt += `${parseSchemaToType(
                apiDoc,
                schema.items,
                "",
                false,
                options
              )}[]`;
            } else {
              typeCnt += "any[]";
            } */
							} else if (_type === "string" && schema.format === "binary") {
								typeCnt += "(File | Blob | string)";
							} else {
								typeCnt += _type;
							}
						} else if (_type === "object") {
							//Since we would have already parsed the object keys above "schema.properties" if it exists
							if (schema.additionalProperties) {
								typeCnt += `{[k: string]: ${
									parseSchemaToType(
										apiDoc,
										schema.additionalProperties,
										"",
										true,
										{ ...options, useComponentName: false },
									) || "any"
								}}`;
							} else {
								typeCnt += "{[k: string]: any}";
							}
						}
					} else if (Array.isArray(_type)) {
						const arrType = _type
							.map((v) => handleType(v))
							.filter((v) => v !== "");
						if (arrType.length > 1) typeCnt += "(" + arrType.join("|") + ")";
						else typeCnt += arrType[0] || "any";
					} else {
						typeCnt += "any";
					}

					return typeCnt;
				};
				type = handleType(schema.type);
			} else {
				type += "any";
			}
		} else {
			//Default type to string if no schema provided
			type = "string";
		}

		let _name = overrideName || name;
		if (options?.useComponentName && !_name) {
			_name = componentName;
		}

		let typeName = _name
			? `\t${serializeJsString(_name)}${isRequired ? "" : "?"}: `
			: "";

		// @ts-ignore Check if null is already in the enum (to avoid adding it twice)
		const hasNullInEnum = schema?.enum && schema.enum.includes(null);
		const nullable = schema?.nullable && !hasNullInEnum ? " | null" : "";
		return type.length > 0
			? `${typeName}${type}${nullable}${_name ? ";\n" : ""}`
			: "";
	};

	const parseSchemaToPythonType = (
		apiDoc: IOpenApiSpec,
		schema: IOpenApSchemaSpec,
		name: string,
		isRequired?: boolean,
		options?: {
			noSharedImport?: boolean;
			useComponentName?: boolean;
		},
		indentLevel: number = 0,
		visitedRefs: Set<string> = new Set(),
	): string => {
		let overrideName = "";
		let componentName = "";
		let type = "";
		if (indentLevel > 25) {
			return "Any";
		}
		if (schema) {
			if (schema.$ref) {
				if (schema.$ref[0] === "#") {
					let pathToComponentParts = parseJsonPointerParts(schema.$ref || "");

					const isSwagger2 = pathToComponentParts[0] === "definitions";

					// A "deep" $ref points into a nested property beyond a top-level component.
					const topLevelDepth = isSwagger2 ? 2 : 3;
					const isDeepRef = pathToComponentParts.length > topLevelDepth;

					const component = resolveLocalJsonPointer(
						apiDoc,
						schema.$ref,
					) as IOpenApSchemaSpec;

					if (component) {
						if (isDeepRef) {
							if (visitedRefs.has(schema.$ref)) {
								type += "Any";
							} else {
								const nextVisited = new Set(visitedRefs);
								nextVisited.add(schema.$ref);
								// Deep pointer: inline the resolved schema to avoid emitting an
								// undeclared named reference (e.g. IKpis that was never defined).
								type += parseSchemaToPythonType(apiDoc, component, "", isRequired, {
									...options,
									useComponentName: false,
								}, indentLevel, nextVisited);
							}
						} else {
							if ((component as any)?.name) {
								overrideName = (component as any).name;
							}
							componentName =
								pathToComponentParts[pathToComponentParts.length - 1];

							let cname = getSharedComponentName(componentName);
							cname = sanitizePythonIdentifier(cname);

							type += `${options?.noSharedImport ? "" : "Shared."}${cname}`;
						}
					}
				} else {
					type += "Any";
				}
			} else if (schema.anyOf) {
				type += `Union[${schema.anyOf
					.map((v) =>
						parseSchemaToPythonType(apiDoc, v, "", isRequired, {
							...options,
							useComponentName: false,
						}, indentLevel + 1, visitedRefs),
					)
					.filter((v) => !!v)
					.join(", ")}]`;
			} else if (schema.oneOf) {
				type += `Union[${schema.oneOf
					.map((v) =>
						parseSchemaToPythonType(apiDoc, v, "", isRequired, {
							...options,
							useComponentName: false,
						}, indentLevel + 1, visitedRefs),
					)
					.filter((v) => !!v)
					.join(", ")}]`;
			} else if (schema.allOf) {
				type += `Dict[str, Any]`;
			} else if (schema.items) {
				type += `List[${parseSchemaToPythonType(apiDoc, schema.items, "", false, { ...options, useComponentName: false }, indentLevel + 1, visitedRefs)}]`;
			} else if (schema.properties) {
				const objKeys = Object.keys(schema.properties);
				const requiredKeys = schema.required || [];
				let typeCnt = "";
				objKeys.forEach((key) => {
					typeCnt += parseSchemaToPythonType(
						apiDoc,
						schema.properties?.[key] as IOpenApSchemaSpec,
						key,
						requiredKeys.includes(key),
						options,
						indentLevel + 1,
						visitedRefs,
					);
				});
				if (typeCnt.length > 0) {
					if (name) {
						type += `Dict[str, Any]`;
					} else {
						type += `\n${typeCnt}`;
					}
				} else {
					type += "Dict[str, Any]";
				}
			} else if (schema.enum && schema.enum.length > 0) {
				const literalValues = schema.enum
					.filter((v) => v !== null)
					.map((v) => {
						if (typeof v === "string") return serializePythonString(v);
						if (typeof v === "boolean") return v ? "True" : "False";
						if (typeof v === "number" && Number.isFinite(v)) return String(v);
						return null;
					})
					.filter((v): v is string => v !== null);
				if (literalValues.length > 0)
					type += `Literal[${literalValues.join(", ")}]`;
				else type += `Any`;
			} else if (schema.type) {
				const handleType = (_type: typeof schema.type) => {
					let typeCnt = "";
					if (typeof _type === "string") {
						if (["integer", "number"].includes(_type))
							typeCnt += _type === "number" ? `float` : `int`;
						else if (_type === "string") typeCnt += `str`;
						else if (_type === "boolean") typeCnt += `bool`;
						else if (_type === "array") typeCnt += `List[Any]`;
						else if (_type === "object") typeCnt += `Dict[str, Any]`;
						else if (_type === "null") typeCnt += `None`;
						else typeCnt += `Any`;
					} else if (Array.isArray(_type)) {
						const arrType = _type
							.map((v) => handleType(v))
							.filter((v) => v !== "");
						if (arrType.length > 1) typeCnt += `Union[${arrType.join(", ")}]`;
						else typeCnt += arrType[0] || "Any";
					} else typeCnt += "Any";
					return typeCnt;
				};
				type = handleType(schema.type);
			} else {
				type += "Any";
			}
		} else {
			type = "str";
		}

		let _name = overrideName || name;
		if (options?.useComponentName && !_name) {
			_name = componentName;
		}

		let typeName = "";
		if (_name) {
			let validName = _name.replace(/[^a-zA-Z0-9_]/g, "_");
			if (/^[0-9]/.test(validName)) {
				validName = `_${validName}`;
			}
			validName = validName || "_field";
			typeName = `    ${validName}: `;
		}

		let nullable = type;
		const isInlineDataclassBody = !_name && type.includes("\n");
		if (schema?.nullable && !isInlineDataclassBody) {
			if (type.startsWith("Union[")) {
				nullable = type.replace("Union[", "Union[None, ");
			} else {
				nullable = `Optional[${type}]`;
			}
		}

		return type.length > 0 ? `${typeName}${nullable}${_name ? "\n" : ""}` : "";
	};

	const toPythonDataclassBody = (typeContent: string): string => {
		const normalized = (typeContent || "").replace(/^\n+/, "").trimEnd();
		if (!normalized) return "    pass\n";

		const lines = normalized.split("\n");
		const fieldRegex = /^[A-Za-z_][A-Za-z0-9_]*\s*:\s*.+$/;
		const nonEmptyNonDocLines = lines
			.map((line) => line.trim())
			.filter((line) => !!line)
			.filter((line) => !line.startsWith('"""') && !line.endsWith('"""'));

		const hasFieldLine = nonEmptyNonDocLines.some((line) => fieldRegex.test(line));

		if (!hasFieldLine && nonEmptyNonDocLines.length === 1) {
			return `    value: ${nonEmptyNonDocLines[0]}\n`;
		}

		const indented = normalized
			.split("\n")
			.map((line) => {
				if (!line.trim()) return line;
				return /^\s/.test(line) ? line : `    ${line}`;
			})
			.join("\n");

		return `${indented}\n`;
	};

	const getSinglePythonTypeExpression = (typeContent: string): string | null => {
		const normalized = (typeContent || "").replace(/^\n+/, "").trimEnd();
		if (!normalized) return null;

		const lines = normalized.split("\n");
		const fieldRegex = /^[A-Za-z_][A-Za-z0-9_]*\s*:\s*.+$/;
		const nonEmptyNonDocLines = lines
			.map((line) => line.trim())
			.filter((line) => !!line)
			.filter((line) => !line.startsWith('"""') && !line.endsWith('"""'));

		const hasFieldLine = nonEmptyNonDocLines.some((line) => fieldRegex.test(line));

		if (!hasFieldLine && nonEmptyNonDocLines.length === 1) {
			return nonEmptyNonDocLines[0];
		}

		return null;
	};

	const toPythonDataclass = (
		name: string,
		body: string,
		options?: {
			inheritSingleTypeExpression?: boolean;
		},
	) => {
		const singleTypeExpression = getSinglePythonTypeExpression(body);
		const shouldInheritSingleType =
			options?.inheritSingleTypeExpression === true && !!singleTypeExpression;

		if (shouldInheritSingleType) {
			return `@dataclass\nclass ${name}(${singleTypeExpression}):\n    pass\n`;
		}

		return `@dataclass\nclass ${name}:\n${toPythonDataclassBody(body)}`;
	};

	const getPythonTypingImportLine = (typeContent: string): string => {
		const typingNames = [
			"Any",
			"List",
			"Dict",
			"Union",
			"Optional",
			"Literal",
		];
		const used = typingNames.filter((name) =>
			new RegExp(`\\b${name}\\b`).test(typeContent),
		);
		return used.length > 0 ? `from typing import ${used.join(", ")}\n` : "";
	};

	const wrapPythonDocText = (text: string, maxWidth: number = 72): string[] => {
		const words = (text || "").replace(/\s+/g, " ").trim().split(" ");
		if (!words[0]) return [];

		const lines: string[] = [];
		let line = "";
		words.forEach((word) => {
			const candidate = line ? `${line} ${word}` : word;
			if (candidate.length > maxWidth && line) {
				lines.push(line);
				line = word;
			} else {
				line = candidate;
			}
		});
		if (line) lines.push(line);
		return lines;
	};

	const buildPythonClassDoc = (schema?: IOpenApSchemaSpec): string => {
		if (!schema || config?.types?.doc?.disable) return "";

		const classDesc = (schema.description || "").trim();
		const attrs = Object.entries(schema.properties || {})
			.map(([name, prop]) => ({
				name: name.replace(/[\r\n]+/g, " "),
				desc: (prop?.description || "").trim(),
			}))
			.filter((item) => item.desc.length > 0);

		if (!classDesc && attrs.length === 0) return "";

		const bodyLines: string[] = [];

		if (classDesc) {
			wrapPythonDocText(classDesc).forEach((line) => bodyLines.push(`    ${line}`));
		}

		if (attrs.length > 0) {
			if (classDesc) bodyLines.push("");
			bodyLines.push("    Attributes:");
			attrs.forEach((attr) => {
				const wrapped = wrapPythonDocText(attr.desc);
				if (!wrapped.length) return;
				bodyLines.push(`        ${attr.name}: ${wrapped[0]}`);
				wrapped.slice(1).forEach((extra) => bodyLines.push(`            ${extra}`));
			});
		}

		const safeBody = escapePythonDocstring(bodyLines.join("\n"));
		return `    """\n${safeBody}\n    """\n`;
	};

	const getSchemaExamples = (
		apiDoc: IOpenApiSpec,
		schema: IOpenApSchemaSpec,
		visitedRefs: Set<string> = new Set(),
		depth: number = 0,
	) => {
		let type = "";
		if (depth > 12) {
			return "{}";
		}
		if (schema) {
			if (schema.$ref) {
				if (schema.$ref[0] === "#") {
					if (visitedRefs.has(schema.$ref)) {
						return "{}";
					}
					const component = resolveLocalJsonPointer(
						apiDoc,
						schema.$ref,
					) as IOpenApSchemaSpec;

					if (component) {
						const nextVisited = new Set(visitedRefs);
						nextVisited.add(schema.$ref);
						type += getSchemaExamples(apiDoc, component, nextVisited, depth + 1);
					}
				} else {
					type += "";
					//TODO $ref is a uri - use axios to fetch doc
				}
			} else if (schema.anyOf) {
				type += getSchemaExamples(apiDoc, schema.anyOf[0], visitedRefs, depth + 1);
			} else if (schema.oneOf) {
				type += getSchemaExamples(apiDoc, schema.oneOf[0], visitedRefs, depth + 1);
			} else if (schema.allOf) {
				type += `{${schema.allOf
					.map((v) => `...(${getSchemaExamples(apiDoc, v, visitedRefs, depth + 1)})`)
					.join(",")}}`;
			} else if (schema.items) {
				type += `[${getSchemaExamples(apiDoc, schema.items, visitedRefs, depth + 1)}]`;
			} else if (schema.properties) {
				//parse object key one at a time
				const objKeys = Object.keys(schema.properties);
				const arr = objKeys.map((key) => {
					return `        ${serializeJsString(key)}: ${getSchemaExamples(
						apiDoc,
						schema.properties?.[key] as IOpenApSchemaSpec,
						visitedRefs,
						depth + 1,
					)}`;
				});
				let typeCnt = arr.join(",\n");
				if (typeCnt.length > 0) {
					type += `{\n${typeCnt}\n     }`;
				} else {
					type += "{}";
				}
			} else if (schema.enum && schema.enum.length > 0) {
				if (schema.enum.length > 1) type += schema.enum[0];
			} else if (schema.type) {
				if (schema.example) {
					type += JSON.stringify(schema.example);
				} else {
					const handleType = (_type: typeof schema.type) => {
						let typeCnt = "";
						if (typeof _type === "string") {
							if (
								[
									"string",
									"integer",
									"number",
									"array",
									"boolean",
									"null",
								].includes(_type)
							) {
								if (["integer", "number"].includes(_type)) {
									typeCnt += `123`;
								} else if (_type === "array") {
									//Since we would have already parsed the arrays keys above "schema.items" if it exists
									typeCnt += "[]";
								} else if (_type === "boolean") {
									typeCnt += `true`;
								} else if (_type === "null") {
									typeCnt += `null`;
								} else {
									typeCnt += `"${_type}"`;
								}
							} else if (_type === "object") {
								//Since we would have already parsed the object keys above "schema.properties" if it exists
								typeCnt += "{}";
							}
						} else if (Array.isArray(_type)) {
							const arrType = _type
								.map((v) => handleType(v))
								.filter((v) => v !== "");
							if (arrType.length > 1) typeCnt += arrType.join("|");
							else typeCnt += arrType[0] || "any";
						} else {
							typeCnt += "any";
						}

						return typeCnt;
					};
					type = handleType(schema.type);
				}
			} else {
				type += "any";
			}
		} else {
			//Default type to string if no schema provided
			type = "string";
		}

		return type;
	};

	// compare new spec with old spec in live mode only (frozen/snapshot never touch cache.json)
	// Note: cache persistence (setState) happens after successful generation/writes at the end.
	if (plan.usePersistentStateCache) {
		const prevSpec = getState(apiName);
		if (isEqual(prevSpec, spec)) {
			return { success: true, filesWritten: [], warnings: [] };
		}
	}

	let endpointsFileContent = "";
	const rootEndpointDescriptors: SharedPathEndpointDescriptor[] = [];
	let typesFileContent = "";
	let sharedTypesFileContent: Record<string, string> = {};
	const collectedEndpoints: EndpointInfo[] = [];

	// Helper function to process schemas (works for both OpenAPI 3.x components and Swagger 2.0 definitions)
	const processSchemas = (
		schemas: Record<string, IOpenApiMediaTypeSpec>,
		sourceType: "components" | "definitions",
	) => {
		const componentInterfaces: Record<string, string> = Object.create(null);
		const componentSchema: Record<string, string> = Object.create(null);

		const contentKeys = Object.keys(schemas);

		// Process each schema
		contentKeys.forEach((contentKey) => {
			const schema = (
				schemas[contentKey]?.schema
					? schemas[contentKey].schema
					: schemas[contentKey]
			) as IOpenApSchemaSpec;

			const typeCnt = isPython
				? `${parseSchemaToPythonType(spec, schema, "", true, {
						noSharedImport: true,
						useComponentName: false,
					})}`
				: `${parseSchemaToType(spec, schema, "", true, {
						noSharedImport: true,
						useComponentName: false,
					})}`;

			if (typeCnt) {
				const parts = contentKey.split(".");
				let currentLevel: any = componentInterfaces;
				let currentSchemaLevel: any = componentSchema;

				// Navigate or create the nested structure
				for (let i = 0; i < parts.length; i++) {
					const part = parts[i];
					if (i < parts.length - 1) {
						// If it's not the last part, create a nested object if it doesn't exist
						if (!Object.prototype.hasOwnProperty.call(currentLevel, part)) {
							currentLevel[part] = Object.create(null);
							currentSchemaLevel[part] = Object.create(null);
						}
						currentLevel = currentLevel[part];
						currentSchemaLevel = currentSchemaLevel[part];
					} else {
						// This is the last part, assign the original schema value
						currentLevel[part] = typeCnt;
						currentSchemaLevel[part] = schema;
					}
				}
			}
		});

		// Generate TypeScript interfaces for each component
		Object.keys(componentInterfaces).forEach((key) => {
			let name = getSharedComponentName(key);
			if (isPython) {
				name = sanitizePythonIdentifier(name);
			} else {
				name = sanitizeTsIdentifier(name, `${typePrefix || "I"}Schema`);
			}
			const cnt = componentInterfaces[key];
			const schemaEntry = (schemas as Record<string, any>)[key];
			const sourceSchema = (schemaEntry?.schema
				? schemaEntry.schema
				: schemaEntry) as IOpenApSchemaSpec | undefined;
			let docTs: string = "";
			let docPy = "";
			if (
				!config?.types?.doc?.disable &&
				key in schemas &&
				//@ts-expect-error
				schemas[key]?.description
			) {
				//@ts-expect-error
				docTs = formatTypeJsDoc(schemas[key].description);
			}

			docPy = buildPythonClassDoc(sourceSchema);

			if (isPython) {
				if (!sharedTypesFileContent[name]) {
					sharedTypesFileContent[name] =
						`@dataclass\nclass ${name}:\n` +
						(docPy || "") +
						toPythonDataclassBody(typeof cnt === "string" ? cnt : "") +
						"\n";
				}
			} else {
				const isBetterDefinition =
					typeof cnt === "string" &&
					cnt !== "any" &&
					(!sharedTypesFileContent[name] || sharedTypesFileContent[name].includes("= any;"));
				if (!sharedTypesFileContent[name] || isBetterDefinition) {
					sharedTypesFileContent[name] =
						(docTs ? `/**\n${docTs}\n */\n` : "") +
						"export type " +
						name +
						" = " +
						(typeof cnt === "string" ? cnt : JSONStringify(cnt)) +
						";\n";
				}
			}
		});
	};

	// Process Swagger 2.0 definitions (if present)
	if (spec.definitions) {
		processSchemas(
			spec.definitions as Record<string, IOpenApiMediaTypeSpec>,
			"definitions",
		);
	}

	// Process OpenAPI 3.x components (if present, schemas first then others)
	if (spec.components) {
		const componentSections = [
			"schemas",
			"responses",
			"parameters",
			"examples",
			"requestBodies",
			"headers",
			"links",
			"callbacks",
		];
		componentSections.forEach((key) => {
			if (spec.components && spec.components[key]) {
				const components: Record<string, IOpenApiMediaTypeSpec> =
					spec.components[key];
				processSchemas(components, "components");
			}
		});
	}

	const selectPrimaryRequestBodyContentType = (
		content?: Record<string, any>
	): string | undefined => {
		if (!content) return undefined;
		const keys = Object.keys(content);
		if (keys.length === 0) return undefined;
		if (keys.length === 1) return keys[0];
		const jsonKey = keys.find((k) =>
			/^application\/([a-z0-9.+-]+\+)?json\b/i.test(k.trim())
		);
		if (jsonKey) return jsonKey;
		const multipartKey = keys.find((k) =>
			/^multipart\/form-data\b/i.test(k.trim())
		);
		if (multipartKey) return multipartKey;
		const formKey = keys.find((k) =>
			/^application\/x-www-form-urlencoded\b/i.test(k.trim())
		);
		if (formKey) return formKey;
		return keys[0];
	};

	const getBodySchemaType = (requestBody: IOpenApiRequestBodySpec) => {
		let typeCnt = "";
		if (requestBody.content) {
			const primaryContentType = selectPrimaryRequestBodyContentType(
				requestBody.content
			);
			if (primaryContentType && requestBody.content[primaryContentType]?.schema) {
				typeCnt += isPython
					? `${parseSchemaToPythonType(spec, requestBody.content[primaryContentType].schema as IOpenApSchemaSpec, "")}`
					: `${parseSchemaToType(spec, requestBody.content[primaryContentType].schema as IOpenApSchemaSpec, "")}`;
			}
		}
		return typeCnt;
	};

	const isFiniteNumber = (v: unknown): v is number =>
		typeof v === "number" && Number.isFinite(v);

	const buildZodEnumExpression = (
		enumValuesList: any[],
		hasNull: boolean,
	): string => {
		if (enumValuesList.length === 0) {
			return hasNull ? "z.null()" : "z.any()";
		}
		const allStrings = enumValuesList.every((v) => typeof v === "string");
		if (allStrings) {
			const serialized = enumValuesList
				.map((v) => serializeJsLiteral(v))
				.filter((v): v is string => v !== undefined)
				.join(", ");
			let result = `z.enum([${serialized}])`;
			if (hasNull) result += ".nullable()";
			return result;
		}
		const literals = enumValuesList
			.map((v) => serializeJsLiteral(v))
			.filter((v): v is string => v !== undefined)
			.map((v) => `z.literal(${v})`);
		if (literals.length === 0) {
			return hasNull ? "z.null()" : "z.any()";
		}
		let result =
			literals.length === 1
				? literals[0]
				: `z.union([${literals.join(", ")}])`;
		if (hasNull) result += ".nullable()";
		return result;
	};

	// Helper function to convert OpenAPI schema to validation schema
	const convertToValidationSchema = (
		schema: IOpenApSchemaSpec,
		library: "zod" | "yup" | "joi",
		depth: number = 0,
		visitedRefs: Set<string> = new Set(),
	): string => {
		const fallbackAny =
			library === "joi"
				? "Joi.any()"
				: library === "yup"
					? "yup.mixed()"
					: "z.any()";

		if (!schema || depth > 20) {
			return fallbackAny;
		}

		// Handle $ref - resolve and inline (with cycle guard)
		if (schema.$ref) {
			if (schema.$ref[0] === "#") {
				if (visitedRefs.has(schema.$ref)) {
					return fallbackAny;
				}
				const referencedSchema = resolveLocalJsonPointer(
					spec,
					schema.$ref,
				) as IOpenApSchemaSpec;
				if (referencedSchema) {
					const nextVisited = new Set(visitedRefs);
					nextVisited.add(schema.$ref);
					return convertToValidationSchema(
						referencedSchema,
						library,
						depth + 1,
						nextVisited,
					);
				}
			}
			return fallbackAny;
		}

		// Handle anyOf/oneOf
		if (schema.anyOf || schema.oneOf) {
			const schemas = (schema.anyOf || schema.oneOf)!;

			// Special handling for enum with nullable/optional pattern
			const allAreEnums = schemas.every(
				(s) => s.enum !== undefined && Array.isArray(s.enum),
			);
			// console.log("zod enum", { schemas, library });
			if (allAreEnums) {
				// Collect all enum values
				const allEnumValues: any[] = [];
				let hasNull = false;

				schemas.forEach((s) => {
					if (s.enum) {
						s.enum.forEach((value: any) => {
							if (value === null) {
								hasNull = true;
							} else if (!allEnumValues.includes(value)) {
								allEnumValues.push(value);
							}
						});
					}
				});

				// Generate enum schema with proper nullable handling
				if (allEnumValues.length > 0) {
					const enumValues = allEnumValues
						.map((v) => serializeJsLiteral(v))
						.filter((v): v is string => v !== undefined)
						.join(", ");
					if (library === "zod") {
						return buildZodEnumExpression(allEnumValues, hasNull);
					} else if (library === "yup") {
						let result = `yup.mixed().oneOf([${enumValues}])`;
						if (hasNull) result += ".nullable()";
						return result;
					} else {
						// Joi
						if (hasNull) {
							return `Joi.valid(${enumValues}, null)`;
						}
						return `Joi.valid(${enumValues})`;
					}
				} else if (hasNull) {
					// If only null values, return nullable schema
					if (library === "zod") {
						return "z.null()";
					} else if (library === "yup") {
						return "yup.mixed().nullable()";
					} else {
						return "Joi.valid(null)";
					}
				}
			}

			// Default union handling for non-enum cases
			if (library === "zod") {
				const unionSchemasw = schemas.map((s) =>
					convertToValidationSchema(s, library, depth + 1, visitedRefs),
				);
				// console.log("zod enum 2", { schemas, library, unionSchemasw });

				const unionSchemas = unionSchemasw.join(", ");
				return `z.union([${unionSchemas}])`;
			} else if (library === "yup") {
				const unionSchemasw = schemas.map((s) =>
					convertToValidationSchema(s, library, depth + 1, visitedRefs),
				);
				// console.log("zod enum 2", { schemas, library, unionSchemasw });

				const unionSchemas = unionSchemasw.join(", ");
				return `yup.mixed().oneOf([${unionSchemas}])`;
			} else {
				const alternatives = schemas
					.map((s) => convertToValidationSchema(s, library, depth + 1, visitedRefs))
					.join(", ");
				return `Joi.alternatives().try(${alternatives})`;
			}
		}

		// Handle allOf
		if (schema.allOf) {
			if (!Array.isArray(schema.allOf) || schema.allOf.length === 0) {
				return fallbackAny;
			}
			if (library === "zod") {
				const intersections = schema.allOf.map((s) =>
					convertToValidationSchema(s, library, depth + 1, visitedRefs),
				);
				let result = intersections[0];
				for (let i = 1; i < intersections.length; i++) {
					result = `${result}.merge(${intersections[i]})`;
				}
				return result;
			} else {
				return convertToValidationSchema(
					schema.allOf[0],
					library,
					depth + 1,
					visitedRefs,
				);
			}
		}

		// Handle arrays
		if (schema.items) {
			const itemSchema = convertToValidationSchema(
				schema.items,
				library,
				depth + 1,
				visitedRefs,
			);
			if (library === "zod") {
				let arraySchema = `z.array(${itemSchema})`;
				if (isFiniteNumber(schema.minItems))
					arraySchema += `.min(${schema.minItems})`;
				if (isFiniteNumber(schema.maxItems))
					arraySchema += `.max(${schema.maxItems})`;
				return arraySchema;
			} else if (library === "yup") {
				let arraySchema = `yup.array().of(${itemSchema})`;
				if (isFiniteNumber(schema.minItems))
					arraySchema += `.min(${schema.minItems})`;
				if (isFiniteNumber(schema.maxItems))
					arraySchema += `.max(${schema.maxItems})`;
				return arraySchema;
			} else {
				let arraySchema = `Joi.array().items(${itemSchema})`;
				if (isFiniteNumber(schema.minItems))
					arraySchema += `.min(${schema.minItems})`;
				if (isFiniteNumber(schema.maxItems))
					arraySchema += `.max(${schema.maxItems})`;
				return arraySchema;
			}
		}

		// Handle objects with properties
		if (schema.properties) {
			const requiredKeys = schema.required || [];
			const indent = "  ".repeat(depth + 1);
			const properties = Object.entries(schema.properties)
				.map(([key, prop]) => {
					const isRequired = requiredKeys.includes(key);
					let propSchema = convertToValidationSchema(
						prop,
						library,
						depth + 1,
						visitedRefs,
					);
					if (!isRequired) propSchema += ".optional()";
					const safeKey = isValidJsIdentifier(key) ? key : serializeJsString(key);
					return `${indent}${safeKey}: ${propSchema}`;
				})
				.join(",\n");

			if (library === "zod") {
				return `z.object({\n${properties}\n${"  ".repeat(depth)}})`;
			} else if (library === "yup") {
				return `yup.object({\n${properties}\n${"  ".repeat(depth)}})`;
			} else {
				return `Joi.object({\n${properties}\n${"  ".repeat(depth)}})`;
			}
		}

		// Handle enums
		if (schema.enum && schema.enum.length > 0) {
			const allEnumValues: any[] = [];
			let hasNull = false;

			schema.enum.forEach((value: any) => {
				if (value === null) {
					hasNull = true;
				} else if (!allEnumValues.includes(value)) {
					allEnumValues.push(value);
				}
			});

			const enumValues = allEnumValues
				.map((v) => serializeJsLiteral(v))
				.filter((v): v is string => v !== undefined)
				.join(", ");

			if (library === "zod") {
				return buildZodEnumExpression(allEnumValues, hasNull);
			} else if (library === "yup") {
				if (allEnumValues.length === 0) {
					return hasNull ? "yup.mixed().nullable()" : "yup.mixed()";
				}
				let result = `yup.mixed().oneOf([${enumValues}])`;
				if (hasNull) result += ".nullable()";
				return result;
			} else {
				if (allEnumValues.length === 0) {
					return hasNull ? "Joi.valid(null)" : "Joi.any()";
				}
				let result = `Joi.valid(${enumValues})`;
				if (hasNull) result += ".allow(null)";
				return result;
			}
		}

		// Handle primitive types
		if (schema.type) {
			const handleType = (type: string): string => {
				switch (type) {
					case "string":
						if (schema.format === "binary") {
							if (library === "zod") {
								return "z.union([z.custom<Blob | File>((v) => typeof Blob !== 'undefined' && v instanceof Blob, 'Expected a File or Blob'), z.string()])";
							}
							return library === "yup" ? "yup.mixed()" : "Joi.any()";
						}
						if (library === "zod") {
							let str = "z.string()";
							if (schema.format === "email") str += ".email()";
							else if (schema.format === "uuid") str += ".uuid()";
							else if (schema.format === "url" || schema.format === "uri")
								str += ".url()";
							else if (schema.format === "date-time") str += ".datetime()";
							else if (schema.format === "date") str += ".date()";
							if (isFiniteNumber(schema.minLength) && schema.minLength)
								str += `.min(${schema.minLength})`;
							if (isFiniteNumber(schema.maxLength) && schema.maxLength)
								str += `.max(${schema.maxLength})`;
							if (typeof (schema as any).pattern === "string")
								str += `.regex(new RegExp(${serializeJsString((schema as any).pattern)}))`;
							return str;
						} else if (library === "yup") {
							let str = "yup.string()";
							if (schema.format === "email") str += ".email()";
							else if (schema.format === "url" || schema.format === "uri")
								str += ".url()";
							if (isFiniteNumber(schema.minLength) && schema.minLength)
								str += `.min(${schema.minLength})`;
							if (isFiniteNumber(schema.maxLength) && schema.maxLength)
								str += `.max(${schema.maxLength})`;
							if (typeof (schema as any).pattern === "string")
								str += `.matches(new RegExp(${serializeJsString((schema as any).pattern)}))`;
							return str;
						} else {
							let str = "Joi.string()";
							if (schema.format === "email") str += ".email()";
							else if (schema.format === "url" || schema.format === "uri")
								str += ".uri()";
							else if (schema.format === "uuid")
								str += ".guid({ version: 'uuidv4' })";
							else if (schema.format === "date-time") str += ".isoDate()";
							if (isFiniteNumber(schema.minLength) && schema.minLength)
								str += `.min(${schema.minLength})`;
							if (isFiniteNumber(schema.maxLength) && schema.maxLength)
								str += `.max(${schema.maxLength})`;
							if (typeof (schema as any).pattern === "string")
								str += `.pattern(new RegExp(${serializeJsString((schema as any).pattern)}))`;
							return str;
						}
					case "integer":
					case "number":
						if (library === "zod") {
							let num = "z.number()";
							if (type === "integer") num += ".int()";
							if (isFiniteNumber(schema.minimum)) {
								if ((schema as any).exclusiveMinimum)
									num += `.gt(${schema.minimum})`;
								else num += `.min(${schema.minimum})`;
							}
							if (isFiniteNumber(schema.maximum)) {
								if ((schema as any).exclusiveMaximum)
									num += `.lt(${schema.maximum})`;
								else num += `.max(${schema.maximum})`;
							}
							return num;
						} else if (library === "yup") {
							let num = "yup.number()";
							if (type === "integer") num += ".integer()";
							if (isFiniteNumber(schema.minimum))
								num += `.min(${schema.minimum})`;
							if (isFiniteNumber(schema.maximum))
								num += `.max(${schema.maximum})`;
							return num;
						} else {
							let num = "Joi.number()";
							if (type === "integer") num += ".integer()";
							if (isFiniteNumber(schema.minimum)) {
								if ((schema as any).exclusiveMinimum)
									num += `.greater(${schema.minimum})`;
								else num += `.min(${schema.minimum})`;
							}
							if (isFiniteNumber(schema.maximum)) {
								if ((schema as any).exclusiveMaximum)
									num += `.less(${schema.maximum})`;
								else num += `.max(${schema.maximum})`;
							}
							return num;
						}
					case "boolean":
						return library === "joi"
							? "Joi.boolean()"
							: library === "yup"
								? "yup.boolean()"
								: "z.boolean()";
					case "null":
						return library === "joi"
							? "Joi.any().allow(null)"
							: library === "yup"
								? "yup.mixed().nullable()"
								: "z.null()";
					default:
						return library === "joi"
							? "Joi.any()"
							: library === "yup"
								? "yup.mixed()"
								: "z.any()";
				}
			};

			let result = handleType(
				typeof schema.type === "string" ? schema.type : schema.type[0],
			);
			if (schema.nullable && library !== "joi") {
				result += ".nullable()";
			} else if (schema.nullable && library === "joi") {
				result += ".allow(null)";
			}
			return result;
		}

		return library === "joi"
			? "Joi.any()"
			: library === "yup"
				? "yup.mixed()"
				: "z.any()";
	};

	const treatEndpointUrl = (endpointUrl: string) => {
		if (
			config?.endpoints?.value?.replaceWords &&
			Array.isArray(config?.endpoints.value.replaceWords)
		) {
			let newEndpointUrl = endpointUrl;
			config?.endpoints?.value?.replaceWords?.forEach(
				(replaceWord: IConfigReplaceWord, indx) => {
					const regexp = compileConfigRegex(
						replaceWord.replace,
						"g",
						`endpoints.value.replaceWords[${indx}].replace`,
					);
					newEndpointUrl = newEndpointUrl.replace(
						regexp,
						replaceWord.with || "",
					);
				},
			);
			return newEndpointUrl;
		} else {
			return endpointUrl;
		}
	};

	// Helper function to check if an endpoint should be excluded
	const shouldExcludeEndpoint = (
		path: string,
		method: Method,
		tags: string[] = [],
	) => {
		const excludeConfig = config?.endpoints?.exclude;
		const includeConfig = config?.endpoints?.include;

		// If include is specified
		if (includeConfig) {
			// Check if endpoint matches include criteria
			const matchesIncludeTags =
				includeConfig.tags && includeConfig.tags.length > 0
					? tags.some((tag) => includeConfig.tags!.includes(tag))
					: true;

			const matchesIncludeEndpoints =
				includeConfig.endpoints && includeConfig.endpoints.length > 0
					? includeConfig.endpoints.some((endpoint) => {
							const methodMatches =
								!endpoint.method ||
								endpoint.method.toLowerCase() === method.toLowerCase();

							// Use exact path match if path is provided
							if (endpoint.path) {
								return path === endpoint.path && methodMatches;
							}
							// Use regex match if regex is provided
							else if (endpoint.regex) {
								const pathRegex = compileConfigRegex(
									endpoint.regex,
									undefined,
									"endpoints.include.endpoints.regex",
								);
								return pathRegex.test(path) && methodMatches;
							}

							return false;
						})
					: true;

			// If include is specified but endpoint doesn't match, exclude it
			if (!matchesIncludeTags || !matchesIncludeEndpoints) {
				return true;
			}
		}

		// Check exclude criteria, it takes precedence over include
		if (excludeConfig) {
			// Check tags exclusion
			if (excludeConfig.tags && excludeConfig.tags.length > 0) {
				const hasExcludedTag = tags.some((tag) =>
					excludeConfig.tags!.includes(tag),
				);
				if (hasExcludedTag) return true;
			}

			// Check endpoint exclusion
			if (excludeConfig.endpoints && excludeConfig.endpoints.length > 0) {
				const matchesExcludedEndpoint = excludeConfig.endpoints.some(
					(endpoint) => {
						const methodMatches =
							!endpoint.method ||
							endpoint.method.toLowerCase() === method.toLowerCase();

						// Use exact path match if path is provided
						if (endpoint.path) {
							return path === endpoint.path && methodMatches;
						}

						// Use regex match if regex is provided
						else if (endpoint.regex) {
							const pathRegex = compileConfigRegex(
								endpoint.regex,
								undefined,
								"endpoints.exclude.endpoints.regex",
							);
							return pathRegex.test(path) && methodMatches;
						}

						return false;
					},
				);
				if (matchesExcludedEndpoint) return true;
			}
		}

		return false;
	};

	const HTTP_METHODS = ["get", "post", "put", "delete", "patch", "options", "head", "trace"];

	Object.keys(spec.paths || {}).forEach((endpointPath) => {
		const endpointSpec = spec.paths[endpointPath];
		if (!endpointSpec || typeof endpointSpec !== "object") return;

		const endpointMethods = Object.keys(endpointSpec);
		endpointMethods.forEach((_method) => {
			if (!HTTP_METHODS.includes(_method.toLowerCase())) return;
			const method = _method as Method;
			const endpoint = getEndpointDetails(endpointPath, method);

			// Get endpoint tags for filtering
			const endpointTags = endpointSpec[method]?.tags || [];

			// Check if this endpoint should be excluded
			if (shouldExcludeEndpoint(endpointPath, method, endpointTags)) {
				return; // Skip this endpoint
			}

			// Determine folder name for this endpoint
			const enSpec = endpointSpec[method];
			const folderName = getFolderName({
				method,
				path: endpointPath,
				summary: enSpec?.summary,
				operationId: enSpec?.operationId,
				tags: endpointTags,
				parameters: enSpec?.parameters,
				requestBody: enSpec?.requestBody,
				responses: enSpec?.responses,
			});

			// Initialize folder group if it doesn't exist
			if (!folderGroups[folderName]) {
				folderGroups[folderName] = {
					endpoints: "",
					types: "",
					validation: "",
					endpointDescriptors: [],
				};
			}

			const eSpec = endpointSpec[method];

			// Extract and resolve all parameters (path-item level + operation level)
			const rawParameters: any[] = [
				...(endpointSpec.parameters || []),
				...(eSpec?.parameters || []),
			];

			const paramMap = new Map<string, any>();
			for (const rawParam of rawParameters) {
				const resolved = resolveParameterSpec(spec, rawParam);
				if (resolved && resolved.name && resolved.in) {
					const key = `${resolved.in}:${resolved.name}`;
					paramMap.set(key, resolved);
				}
			}

			// Infer missing path parameters from endpoint.variables
			endpoint.variables.forEach((v) => {
				const key = `path:${v}`;
				if (!paramMap.has(key)) {
					paramMap.set(key, {
						name: v,
						in: "path",
						required: true,
						schema: { type: "string" },
					});
				}
			});

			const allResolvedParams = Array.from(paramMap.values());
			const pathParams = allResolvedParams.filter((p) => p.in === "path");
			const queryParams = allResolvedParams.filter((p) => p.in === "query");
			const headerParams = allResolvedParams.filter((p) => p.in === "header");

			const usedParamNames = new Set<string>();
			const safeVarNames = endpoint.variables.map((v) => {
				const base = sanitizeTsIdentifier(v, "param");
				let candidate = base;
				let dupIdx = 2;
				while (usedParamNames.has(candidate)) {
					candidate = `${base}_${dupIdx++}`;
				}
				usedParamNames.add(candidate);
				return candidate;
			});

			const relPathParts: Array<
				{ kind: "static"; value: string } | { kind: "var"; name: string }
			> = [];
			const appendStaticPart = (chunk: string) => {
				if (!chunk && relPathParts.length > 0) return;
				const last = relPathParts[relPathParts.length - 1];
				if (last && last.kind === "static") {
					last.value += chunk;
				} else {
					relPathParts.push({ kind: "static", value: chunk });
				}
			};

			let varIdx = 0;
			const relPathTxt = endpoint.pathParts
				.map((part, idx) => {
					if (idx > 0) {
						appendStaticPart("/");
					}
					const isBraceVar = part[0] === "{" && part[part.length - 1] === "}";
					const isAngleVar = part[0] === "<" && part[part.length - 1] === ">";
					const isColonVar = part[0] === ":";
					if (isBraceVar || isAngleVar || isColonVar) {
						const safeVar = safeVarNames[varIdx++] || "param";
						relPathParts.push({ kind: "var", name: safeVar });
						return `\${${safeVar}}`;
					}
					appendStaticPart(part);
					return part;
				})
				.join("");

			let params = "";
			if (endpoint.variables.length > 0) {
				params = endpoint.variables
					.map((v, idx) => {
						const param = pathParams.find((p) => p.name === v);
						const schema = resolveSchemaSpec(spec, param?.schema || param);
						const { tsType } = resolveOpenApiParamType(schema);
						const safeVar = safeVarNames[idx] || sanitizeTsIdentifier(v, "param");
						return `${safeVar}:${tsType}`;
					})
					.join(",");
			}

			let endpointUrl: string;
			if (endpoint.variables.length > 0) {
				const prefixUrl = config?.endpoints?.value?.includeServer
					? serverUrl
					: "";
				const templateParts = relPathParts.map((part) => ({ ...part }));
				if (prefixUrl) {
					if (templateParts.length > 0 && templateParts[0].kind === "static") {
						templateParts[0].value = prefixUrl + templateParts[0].value;
					} else {
						templateParts.unshift({ kind: "static", value: prefixUrl });
					}
				}
				const escapedTemplateBody = templateParts
					.map((part) =>
						part.kind === "static"
							? escapeJsTemplateLiteral(treatEndpointUrl(part.value))
							: `\${${part.name}}`,
					)
					.join("");
				endpointUrl = `(${params})=> \`${escapedTemplateBody}\``;
			} else {
				const rawEndpointUrl = treatEndpointUrl(
					(config?.endpoints?.value?.includeServer ? serverUrl : "") +
						endpointPath,
				);
				endpointUrl = serializeJsString(rawEndpointUrl);
			}

			let pathTypeCnt = "";
			if (pathParams.length > 0) {
				pathParams.forEach((param) => {
					const paramSchema = resolveSchemaSpec(spec, param.schema || param);
					pathTypeCnt += isPython
						? `${parseSchemaToPythonType(spec, paramSchema, param.name, param.required)}`
						: `${parseSchemaToType(spec, paramSchema, param.name, param.required)}`;
				});
				if (pathTypeCnt) {
					const pathTypeBody = pathTypeCnt;
					pathTypeCnt = isPython ? pathTypeBody : `{\n${pathTypeCnt}}`;
				}
			}

			let queryTypeCnt = "";
			let queryTypeNameForClient: string | undefined;

			if (queryParams.length > 0) {
				queryParams.forEach((param) => {
					const paramSchema = resolveSchemaSpec(spec, param.schema || param);
					queryTypeCnt += isPython
						? `${parseSchemaToPythonType(spec, paramSchema, param.name, param.required)}`
						: `${parseSchemaToType(spec, paramSchema, param.name, param.required)}`;
				});

				if (queryTypeCnt) {
					const queryTypeBody = queryTypeCnt;
					queryTypeCnt = isPython ? queryTypeBody : `{\n${queryTypeCnt}}`;
					let name = `${endpoint.name}Query`;

					// Use operationId if configured and available
					if (config?.types?.name?.useOperationId && eSpec?.operationId) {
						name = `${eSpec.operationId}Query`;
					}
					name = capitalize(`${typePrefix}${name}`);
					if (isPython) {
						name = sanitizePythonIdentifier(name);
					}

					if (config?.types?.name?.format) {
						const formattedName = config?.types.name.format(
							"endpoint",
							{
								code: "",
								type: "query",
								method,
								path: endpointPath,
								summary: eSpec?.summary,
								operationId: eSpec?.operationId,
							},
							name,
						);
						if (formattedName) name = `${typePrefix}${formattedName}`;
					}
					if (!isPython) {
						name = sanitizeTsIdentifier(name, `${typePrefix || "I"}Query`);
					}
					queryTypeNameForClient = name;
					const typeContent = isPython
						? `${toPythonDataclass(name, queryTypeCnt)}\n`
						: `export type ${name} = ${queryTypeCnt};\n`;
					if (isFolderSplit) {
						folderGroups[folderName].types += typeContent;
					} else {
						typesFileContent += typeContent;
					}
				}
			}

			// Generate query validation inline (right after query types)
			if (
				config?.validations?.disable !== true &&
				config?.validations?.generate?.query !== false &&
				queryParams.length > 0
			) {
				const validationLibrary = config.validations?.library || "zod";
				const validationNameConfig =
					config?.validations?.name || config?.types?.name;
				const validationPrefix =
					typeof validationNameConfig?.prefix === "string"
						? validationNameConfig.prefix
						: "I";
				const validationSuffix =
					typeof config?.validations?.name?.suffix === "string"
						? config.validations.name.suffix
						: "Schema";

				let validationName = `${endpoint.name}Query`;
				if (validationNameConfig?.useOperationId && eSpec?.operationId) {
					validationName = `${eSpec.operationId}Query`;
				}
				validationName = capitalize(
					`${validationPrefix}${validationName}${validationSuffix}`,
				);

				if (config?.validations?.name?.format) {
					const formattedName = config.validations.name.format(
						{
							code: "",
							type: "query",
							method,
							path: endpointPath,
							summary: eSpec?.summary,
							operationId: eSpec?.operationId,
						},
						validationName,
					);
					if (formattedName)
						validationName = `${validationPrefix}${formattedName}${validationSuffix}`;
				} else if (config?.types?.name?.format) {
					const formattedName = config.types.name.format(
						"endpoint",
						{
							code: "",
							type: "query",
							method,
							path: endpointPath,
							summary: eSpec?.summary,
							operationId: eSpec?.operationId,
						},
						validationName,
					);
					if (formattedName)
						validationName = `${validationPrefix}${formattedName}${validationSuffix}`;
				}
				validationName = sanitizeTsIdentifier(validationName, "IQuerySchema");

				const properties = queryParams
					.map((param) => {
						const paramSchema = resolveSchemaSpec(spec, param?.schema || param);
						const schema = paramSchema
							? convertToValidationSchema(paramSchema, validationLibrary)
							: validationLibrary === "joi"
								? "Joi.string()"
								: validationLibrary === "yup"
									? "yup.string()"
									: "z.string()";
						const optional = param.required ? "" : ".optional()";
						const safeParamKey = isValidJsIdentifier(param.name)
							? param.name
							: serializeJsString(param.name);
						return `  ${safeParamKey}: ${schema}${optional}`;
					})
					.join(",\n");

				const objMethod =
					validationLibrary === "joi"
						? "Joi.object"
						: validationLibrary === "yup"
							? "yup.object"
							: "z.object";
				const validationContent = `export const ${validationName} = ${objMethod}({\n${properties}\n});\n\n`;

				if (isFolderSplit) {
					folderGroups[folderName].validation += validationContent;
				} else {
					if (!folderGroups[folderName]) {
						folderGroups[folderName] = {
							endpoints: "",
							types: "",
							validation: "",
						};
					}
					folderGroups[folderName].validation += validationContent;
				}
			}

			const requestBody: IOpenApiRequestBodySpec = resolveSchemaSpec(
				spec,
				eSpec?.requestBody
			);
			let dtoTypeCnt = "";
			let dtoTypeNameForClient: string | undefined;
			if (requestBody) {
				//create requestBody types
				dtoTypeCnt = getBodySchemaType(requestBody);

				if (dtoTypeCnt) {
					let name = `${endpoint.name}DTO`;

					// Use operationId if configured and available
					if (config?.types?.name?.useOperationId && eSpec?.operationId) {
						name = `${eSpec.operationId}DTO`;
					}

					name = capitalize(`${typePrefix}${name}`);
					if (isPython) {
						name = sanitizePythonIdentifier(name);
					}

					if (config?.types?.name?.format) {
						const formattedName = config?.types.name.format(
							"endpoint",
							{
								code: "",
								type: "dto",
								method,
								path: endpointPath,
								summary: eSpec?.summary,
								operationId: eSpec?.operationId,
							},
							name,
						);
						if (formattedName) name = `${typePrefix}${formattedName}`;
					}
					if (!isPython) {
						name = sanitizeTsIdentifier(name, `${typePrefix || "I"}DTO`);
					}
					dtoTypeNameForClient = name;
					const typeContent = isPython
						? `${toPythonDataclass(name, dtoTypeCnt, {
								inheritSingleTypeExpression: true,
						  })}\n`
						: `export type ${name} = ${dtoTypeCnt};\n`;
					if (isFolderSplit) {
						folderGroups[folderName].types += typeContent;
					} else {
						typesFileContent += typeContent;
					}
				}
			}

			// Generate DTO validation inline (right after DTO types)
			// Validation generation is strictly opt-in: the user must have an explicit
			// `validations` block in their config.
			if (
				config?.validations &&
				config.validations.disable !== true &&
				config.validations?.generate?.dto !== false &&
				requestBody
			) {
				const validationLibrary = config.validations?.library || "zod";

				if (requestBody.content) {
					const primaryContentType = selectPrimaryRequestBodyContentType(
						requestBody.content,
					);
					if (
						primaryContentType &&
						requestBody.content[primaryContentType]?.schema
					) {
						const validationNameConfig =
							config?.validations?.name || config?.types?.name;
						const validationPrefix =
							typeof validationNameConfig?.prefix === "string"
								? validationNameConfig.prefix
								: "I";
						const validationSuffix =
							typeof config?.validations?.name?.suffix === "string"
								? config.validations.name.suffix
								: "Schema";

						let validationName = `${endpoint.name}DTO`;
						if (validationNameConfig?.useOperationId && eSpec?.operationId) {
							validationName = `${eSpec.operationId}DTO`;
						}
						validationName = capitalize(
							`${validationPrefix}${validationName}${validationSuffix}`,
						);

						if (config?.validations?.name?.format) {
							const formattedName = config.validations.name.format(
								{
									code: "",
									type: "dto",
									method,
									path: endpointPath,
									summary: eSpec?.summary,
									operationId: eSpec?.operationId,
								},
								validationName,
							);
							if (formattedName)
								validationName = `${validationPrefix}${formattedName}${validationSuffix}`;
						} else if (config?.types?.name?.format) {
							const formattedName = config.types.name.format(
								"endpoint",
								{
									code: "",
									type: "dto",
									method,
									path: endpointPath,
									summary: eSpec?.summary,
									operationId: eSpec?.operationId,
								},
								validationName,
							);
							if (formattedName)
								validationName = `${validationPrefix}${formattedName}${validationSuffix}`;
						}
						validationName = sanitizeTsIdentifier(validationName, "IDTOSchema");

						const dtoSchema = convertToValidationSchema(
							requestBody.content[primaryContentType].schema as IOpenApSchemaSpec,
							validationLibrary,
						);
						const validationContent = `export const ${validationName} = ${dtoSchema};\n\n`;

						if (isFolderSplit) {
							folderGroups[folderName].validation += validationContent;
						} else {
							if (!folderGroups[folderName]) {
								folderGroups[folderName] = {
									endpoints: "",
									types: "",
									validation: "",
								};
							}
							folderGroups[folderName].validation += validationContent;
						}
					}
				}
			}

			const responseTypeObject: Record<string, string> = {};

			let responseTypeCnt = "";
			let responseTypeNameForClient = ""; // Store the type name for client generation
			if (eSpec?.responses) {
				// create request response types
				const responses: IOpenApiResponseSpec = eSpec?.responses;
				const resCodes = Object.keys(responses);
				resCodes.forEach((code) => {
					responseTypeCnt = getBodySchemaType(responses[code]);
					responseTypeObject[code] = responseTypeCnt;
					if (responseTypeCnt) {
						let name = `${endpoint.name}${code}Response`;

						// Use operationId if configured and available
						if (config?.types?.name?.useOperationId && eSpec?.operationId) {
							name = `${eSpec.operationId}${code}Response`;
						}

						name = capitalize(`${typePrefix}${name}`);
						if (isPython) {
							name = sanitizePythonIdentifier(name);
						}

						if (config?.types?.name?.format) {
							const formattedName = config?.types.name.format(
								"endpoint",
								{
									code,
									type: "response",
									method,
									path: endpointPath,
									summary: eSpec?.summary,
									operationId: eSpec?.operationId,
								},
								name,
							);
							if (formattedName) name = `${typePrefix}${formattedName}`;
						}
						if (!isPython) {
							name = sanitizeTsIdentifier(name, `${typePrefix || "I"}Response`);
						}
						// Use 200/201 response as the main response type for client generation
						if (code === "200" || code === "201" || !responseTypeNameForClient) {
							responseTypeNameForClient = name;
						}
						const typeContent = isPython
							? `${toPythonDataclass(name, responseTypeCnt, {
									inheritSingleTypeExpression: true,
							  })}\n`
							: `export type ${name} = ${responseTypeCnt};\n`;
						if (isFolderSplit) {
							folderGroups[folderName].types += typeContent;
						} else {
							typesFileContent += typeContent;
						}

						// Update responseTypeObject with the generated type name
						responseTypeObject[code] = name;
					}
				});
			}

			// Format security requirements for markdown documentation
			const formatSecuritySpec = (
				security: Record<string, string[]>[],
			): string => {
				return security
					.map((item) => {
						const schemes = Object.keys(item);
						const requirements = schemes
							.map((scheme) => {
								const scopes = item[scheme];
								if (scopes.length === 0) {
									return `\n    - **${scheme}**  `;
								}
								return `\n    - **${scheme}**: [${scopes.join(", ")}]  `;
							})
							.join("");
						return requirements;
					})
					.join("\n");
			};

			// Get formatted security specification
			const securitySpec = eSpec?.security
				? formatSecuritySpec(eSpec.security)
				: "";

			let doc = "";
			if (!config?.endpoints?.doc?.disable) {
				let curl = "";
				if (config?.endpoints?.doc?.showCurl || isPython) {
					// console.log("cirl data", {
					//   body: eSpec?.requestBody,
					//   bodyContent:
					//     eSpec?.requestBody?.content["application/json"]?.schema
					//       ?.properties,
					//   security: eSpec?.security,
					// });
					const headers: Record<string, string | string[]> = {};
					let body = "";
					let extras = "";

					if (requestBody?.content) {
						const contentTypes = Object.keys(requestBody.content);
						contentTypes.forEach((contentType) => {
							const schema = requestBody.content[contentType].schema;
							if (schema) {
								if (Array.isArray(headers["Content-type"])) {
									headers["Content-type"].push(contentType);
								} else {
									headers["Content-type"] = [contentType];
								}
								const schemaType = getSchemaExamples(
									spec,
									schema as IOpenApSchemaSpec,
								);
								if (schemaType) body = schemaType;
							}
						});
					}

					if (eSpec?.security) {
						eSpec.security.forEach((securityItem: Record<string, string[]>) => {
							Object.keys(securityItem).forEach((security) => {
								const securitySchema: IOpenApiSecuritySchemes[string] =
									spec.components?.securitySchemes?.[security];

								if (securitySchema) {
									// headers["Authorization"] = securitySchema;
									if (securitySchema.type === "mutualTLS") {
										extras += `\n--cert client-certificate.crt \
--key client-private-key.key \
--cacert ca-certificate.crt`;
									} else if (securitySchema.type === "apiKey") {
										headers[securitySchema?.name || "X-API-KEY"] =
											`{API_KEY_VALUE}`;
									} else {
										headers["Authorization"] = `${
											securitySchema?.scheme === "basic" ? "Basic" : "Bearer"
										} {${
											securitySchema?.scheme === "basic" ? "VALUE" : "TOKEN"
										}}`;
									}
								}
							});
						});
					}

					const curlHeaders: Record<string, string> = {};
					Object.keys(headers).forEach((header) => {
						if (Array.isArray(headers[header])) {
							curlHeaders[header] = headers[header].join("; ");
						} else {
							curlHeaders[header] = headers[header];
						}
					});

					// console.log("curlHeaders", { headers, curlHeaders, body });

					const generatedCurl = CurlGenerator({
						url: serverUrl + endpointPath,
						method: method.toUpperCase() as any,
						headers: curlHeaders,
						body,
					}) as unknown as string;
					const curlCmd = `${generatedCurl || `curl ${serverUrl + endpointPath} -X ${method.toUpperCase()}`}${extras}`;
					curl = isPython
						? `\n\`\`\`bash\n${curlCmd}\n\`\`\``
						: `\n\`\`\`bash  \n${curlCmd}\n\`\`\``;
				}

				if (isPython) {
					const pyDocLines: string[] = [];
					if (eSpec?.description) pyDocLines.push(`* ${eSpec.description}`);
					pyDocLines.push(`* **Method**: ${method.toUpperCase()}`);
					pyDocLines.push(`* **Summary**: ${eSpec?.summary || ""}`);
					pyDocLines.push(`* **Tags**: [${eSpec?.tags?.join(", ") || ""}]`);
					pyDocLines.push(`* **OperationId**: ${eSpec?.operationId || ""}`);

					if (pathTypeCnt) {
						pyDocLines.push("* **Path**:");
						pyDocLines.push("```python");
						pathTypeCnt
							.split("\n")
							.filter((line) => line.trim().length > 0)
							.forEach((line) => pyDocLines.push(line));
						pyDocLines.push("```");
					}

					if (queryTypeCnt) {
						pyDocLines.push("* **Query**:");
						pyDocLines.push("```python");
						queryTypeCnt
							.split("\n")
							.filter((line) => line.trim().length > 0)
							.forEach((line) => pyDocLines.push(line));
						pyDocLines.push("```");
					}

					if (dtoTypeCnt) {
						pyDocLines.push("* **DTO**:");
						pyDocLines.push("```python");
						dtoTypeCnt
							.split("\n")
							.filter((line) => line.trim().length > 0)
							.forEach((line) => pyDocLines.push(line));
						pyDocLines.push("```");
					}

					if (responseTypeCnt) {
						pyDocLines.push("* **Response**:");
						pyDocLines.push("```python");
						Object.entries(responseTypeObject).forEach(([code, type]) => {
							pyDocLines.push(`${code}: ${String(type).replace(/\n/g, " ")}`);
						});
						pyDocLines.push("```");
					}

					if (securitySpec) {
						pyDocLines.push("* **Security**:");
						securitySpec
							.split("\n")
							.filter((line) => line.trim().length > 0)
							.forEach((line) => pyDocLines.push(line.replace(/\*\*/g, "")));
					}

					const rawPyDocBody = `${pyDocLines.join("\n")}${curl}`;
					doc = `"""\n${escapePythonDocstring(rawPyDocBody)}\n"""\n`;
				} else {
					const safeDescription = eSpec?.description
						? escapeJsDoc(eSpec.description)
						: "";
					const safeSummary = eSpec?.summary ? escapeJsDoc(eSpec.summary) : "";
					const safeTags = (eSpec?.tags || []).map(escapeJsDoc).join(", ");
					const safeOperationId = eSpec?.operationId
						? escapeJsDoc(eSpec.operationId)
						: "";
					const safeSecuritySpec = securitySpec
						? escapeJsDoc(securitySpec)
						: "";
					const safeCurl = curl ? escapeJsDoc(curl) : "";

					doc = `/**${safeDescription ? `\n* ${safeDescription}  ` : ""}
 * **Method**: \`${method.toUpperCase()}\`  
 * **Summary**: ${safeSummary}  
 * **Tags**: [${safeTags}]  
 * **OperationId**: ${safeOperationId}  ${
		pathTypeCnt ? `\n * **Path**: ${renderTypeRefMD(pathTypeCnt)}  ` : ""
 }${
		queryTypeCnt ? `\n * **Query**: ${renderTypeRefMD(queryTypeCnt)}  ` : ""
 }${dtoTypeCnt ? `\n * **DTO**: ${renderTypeRefMD(dtoTypeCnt)}  ` : ""}${
		responseTypeCnt
			? `\n * **Response**: ${Object.entries(responseTypeObject)
					.map(
						([code, type]) =>
							`\n    - **${escapeJsDoc(code)}**:  ${renderTypeRefMD(type, 2)}  `,
					)
					.join("")}`
			: ""
 }${safeSecuritySpec ? `\n * **Security**:  ${safeSecuritySpec}\n` : ""}${safeCurl}
 */\n`;
				}
			}

			let name =
				config?.endpoints?.name?.useOperationId &&
				eSpec?.operationId?.length > 0
					? eSpec.operationId
					: `${endpoint.name}`;

			if (config?.endpoints?.name?.format) {
				const formattedName = config?.endpoints.name.format(
					{
						method,
						path: endpointPath,
						summary: eSpec?.summary,
						operationId: eSpec?.operationId,
					},
					name,
				);
				if (formattedName) name = formattedName;
			}

			if (isPython) {
				name = sanitizePythonIdentifier(name);
			} else {
				name = sanitizeTsIdentifier(name, endpoint.name || "endpoint");
			}

			const exportedEndpointName = isPython
				? sanitizePythonIdentifier(`${endpointPrefix}${name}`)
				: sanitizeTsIdentifier(`${endpointPrefix}${name}`, "endpoint");

			const content = {
				method: serializeJsString(method),
				operationId: serializeJsString(eSpec?.operationId || ""),
				url: endpointUrl,
				tags: eSpec?.tags || [],
			};

			const pythonEndpointUrl = serializePythonString(
				treatEndpointUrl(
					(config?.endpoints?.value?.includeServer ? serverUrl : "") +
						endpointPath,
				),
			);
			const pythonEndpointObjectValue = `Endpoint(\n    method=${serializePythonString(method)},\n    operationId=${serializePythonString(eSpec?.operationId || "")},\n    url=${pythonEndpointUrl},\n    tags=[${(eSpec?.tags || []).map((tag: string) => serializePythonString(tag)).join(", ")}]\n)`;

			if (isSharedPaths) {
				const sharedRelPathParts = relPathParts.map((part) =>
					part.kind === "static"
						? { kind: "static" as const, value: treatEndpointUrl(part.value) }
						: part,
				);
				const descriptor: SharedPathEndpointDescriptor = {
					doc,
					name: exportedEndpointName,
					method,
					endpointPath,
					relPath: treatEndpointUrl(relPathTxt),
					relPathParts: sharedRelPathParts,
					variables: safeVarNames,
					paramSignature: params,
					isObject: config?.endpoints?.value?.type === "object",
					content,
				};
				if (isFolderSplit) {
					if (!folderGroups[folderName].endpointDescriptors) {
						folderGroups[folderName].endpointDescriptors = [];
					}
					folderGroups[folderName].endpointDescriptors!.push(descriptor);
				} else {
					rootEndpointDescriptors.push(descriptor);
				}
			} else {
				const endpointContent = isPython
					? `${exportedEndpointName} = ${pythonEndpointObjectValue}\n${doc ? `${doc}` : ""}\n\n`
					: `${doc}export const ${exportedEndpointName} = ${config?.endpoints?.value?.type === "object" ? JSONStringify(content) : endpointUrl};\n`;

				if (isFolderSplit) {
					folderGroups[folderName].endpoints += endpointContent;
				} else {
					endpointsFileContent += endpointContent;
				}
			}

			const selectedContentType = requestBody?.content
				? selectPrimaryRequestBodyContentType(requestBody.content)
				: undefined;
			const rawEncoding = selectedContentType
				? (requestBody.content?.[selectedContentType] as any)?.encoding
				: undefined;
			const encodingMap: Record<string, string> = {};
			if (rawEncoding && typeof rawEncoding === "object") {
				Object.entries(rawEncoding).forEach(([field, enc]: [string, any]) => {
					if (typeof enc?.contentType === "string" && enc.contentType.trim()) {
						encodingMap[field] = enc.contentType.trim();
					}
				});
			}

			// Collect endpoint information for client generation
			const endpointInfo: EndpointInfo = {
				name: exportedEndpointName,
				method,
				path: endpointPath,
				summary: eSpec?.summary,
				operationId: eSpec?.operationId,
				tags: endpointTags,
				parameters: allResolvedParams.map((p: any) => {
					const schema = resolveSchemaSpec(spec, p.schema || p);
					const { rawType } = resolveOpenApiParamType(schema);
					return {
						name: p.name,
						in: p.in,
						required: p.required,
						type: rawType,
					};
				}),
				requestBody: requestBody
					? {
							type: dtoTypeCnt,
							required: requestBody.required,
							contentType: selectedContentType,
							...(Object.keys(encodingMap).length > 0
								? { encoding: encodingMap }
								: {}),
						}
					: undefined,
				responses: responseTypeObject
					? Object.entries(responseTypeObject).reduce(
							(acc, [code, type]) => {
								acc[code] = { type };
								return acc;
							},
							{} as Record<string, { type: string }>,
						)
					: undefined,
				queryType: queryTypeNameForClient,
				dtoType: dtoTypeNameForClient,
				responseType: responseTypeNameForClient || undefined,
			};
			collectedEndpoints.push(endpointInfo);
		});
	});

	// Store collected endpoints for client generation and inspect queries
	storeEndpoints(apiName, collectedEndpoints, plan.writeGeneratedFiles);

	if (!plan.writeGeneratedFiles) {
		return { success: true, filesWritten: [], warnings: [] };
	}

	// Write files based on folder splitting configuration
	if (isFolderSplit) {
		const pythonEndpointsHeader =
			"from dataclasses import dataclass\nfrom typing import List\n\n@dataclass\nclass Endpoint:\n    method: str\n    operationId: str\n    url: str\n    tags: List[str]\n\n\n\n";
		const apiBaseDir = path.resolve(rootUsingCwd, folderPath);
		// Write files for each folder group
		for (const [folderName, group] of Object.entries(folderGroups)) {
			if (group.endpoints || group.types || (group.endpointDescriptors && group.endpointDescriptors.length > 0)) {
				const folderPathForGroup = assertPathWithinBase(
					apiBaseDir,
					path.resolve(apiBaseDir, folderName),
					"folderSplit directory",
				);

				// Write endpoints file
				if (group.endpoints || (group.endpointDescriptors && group.endpointDescriptors.length > 0)) {
					const endpointsFilePath = assertPathWithinBase(
						apiBaseDir,
						path.resolve(folderPathForGroup, `endpoints.${ext}`),
						"folderSplit endpoints file",
					);
					await fs.promises.mkdir(path.dirname(endpointsFilePath), {
						recursive: true,
					});
					const endpointsBody = isSharedPaths
						? renderEndpointsWithSharedPaths(
								group.endpointDescriptors || [],
								serverUrl,
								Boolean(config?.endpoints?.value?.includeServer),
							)
						: (isPython ? `${pythonEndpointsHeader}${group.endpoints}` : group.endpoints);
					writtenFiles.push(await writeFileWithCustomCode(
						endpointsFilePath,
						endpointsBody,
						config,
					));
				}

				// Write types file
				if (group.types || group.endpoints || (group.endpointDescriptors && group.endpointDescriptors.length > 0)) {
					const typesFilePath = assertPathWithinBase(
						apiBaseDir,
						path.resolve(folderPathForGroup, `types.${ext}`),
						"folderSplit types file",
					);
					await fs.promises.mkdir(path.dirname(typesFilePath), {
						recursive: true,
					});

					const typesContent = group.types
						? (Object.values(sharedTypesFileContent).length > 0
							? isPython
								? `from __future__ import annotations\nfrom dataclasses import dataclass\nfrom . import shared as Shared\n${getPythonTypingImportLine(group.types)}\n${group.types}`
								: `import * as Shared from "../shared";\n\n${group.types}`
							: group.types)
						: (isPython
							? `from __future__ import annotations\n`
							: `export {};\n`);

					writtenFiles.push(await writeFileWithCustomCode(typesFilePath, typesContent, config));
				}

				// Write validation file (inline generation) — only when explicitly configured
				if (
					config?.validations &&
					config.validations.disable !== true &&
					group.validation &&
					!isPython
				) {
					const validationLibrary = config.validations?.library || "zod";
					const importStatement =
						validationLibrary === "joi"
							? 'import Joi from "joi";'
							: validationLibrary === "yup"
								? 'import * as yup from "yup";'
								: 'import { z } from "zod";';

					const validationFilePath = assertPathWithinBase(
						apiBaseDir,
						path.resolve(folderPathForGroup, "validations.ts"),
						"folderSplit validations file",
					);
					await fs.promises.mkdir(path.dirname(validationFilePath), {
						recursive: true,
					});

					writtenFiles.push(await writeFileWithCustomCode(
						validationFilePath,
						`${importStatement}\n\n${group.validation}`,
						config,
					));
				}
			}
		}
	}

	if (endpointsFileContent.length > 0 || rootEndpointDescriptors.length > 0) {
		const pythonEndpointsHeader =
			"from dataclasses import dataclass\nfrom typing import List\n\n@dataclass\nclass Endpoint:\n    method: str\n    operationId: str\n    url: str\n    tags: List[str]\n\n\n\n";
		// Original behavior - write to single files
		const endpointsFilePath = path.resolve(
			rootUsingCwd,
			folderPath,
			`endpoints.${ext}`,
		);
		await fs.promises.mkdir(path.dirname(endpointsFilePath), {
			recursive: true,
		});
		const endpointsBody = isSharedPaths
			? renderEndpointsWithSharedPaths(
					rootEndpointDescriptors,
					serverUrl,
					Boolean(config?.endpoints?.value?.includeServer),
				)
			: (isPython ? `${pythonEndpointsHeader}${endpointsFileContent}` : endpointsFileContent);
		writtenFiles.push(await writeFileWithCustomCode(
			endpointsFilePath,
			endpointsBody,
			config,
		));
	}
	if (Object.values(sharedTypesFileContent).length > 0) {
		const sharedTypesBody = Object.values(sharedTypesFileContent).join("\n");
		const sharedTypesFilePath = path.resolve(
			rootUsingCwd,
			folderPath,
			!isFolderSplit ? "types" : "",
			`shared.${ext}`,
		);
		await fs.promises.mkdir(path.dirname(sharedTypesFilePath), {
			recursive: true,
		});
		writtenFiles.push(await writeFileWithCustomCode(
			sharedTypesFilePath,
			(isPython
				? `from __future__ import annotations\nfrom dataclasses import dataclass\n${getPythonTypingImportLine(sharedTypesBody)}\n`
				: "") + sharedTypesBody,
			config,
		));
	}

	if (typesFileContent.length > 0) {
		const typesFilePath = path.resolve(
			rootUsingCwd,
			folderPath,
			"types",
			`index.${ext}`,
		);
		await fs.promises.mkdir(path.dirname(typesFilePath), { recursive: true });
		writtenFiles.push(await writeFileWithCustomCode(
			typesFilePath,
			(Object.values(sharedTypesFileContent).length > 0
				? isPython
					? `from __future__ import annotations\nfrom dataclasses import dataclass\nfrom . import shared as Shared\n${getPythonTypingImportLine(typesFileContent)}\n`
					: `import * as Shared from "./shared";\n\n`
				: "") + typesFileContent,
			config,
		));
	}

	// Write validation file for non-folder-split (inline generation)
	// Only written when the user has explicitly set a `validations` config block.
	// Skip if folder splitting is enabled (each folder has its own validations.ts)
	if (
		config?.validations &&
		config.validations.disable !== true &&
		!isFolderSplit &&
		!isPython
	) {
		const validationLibrary = config.validations?.library || "zod";
		const importStatement =
			validationLibrary === "joi"
				? 'import Joi from "joi";'
				: validationLibrary === "yup"
					? 'import * as yup from "yup";'
					: 'import { z } from "zod";';

		const allValidation = Object.values(folderGroups)
			.map((g) => g.validation)
			.filter((v) => v.length > 0)
			.join("");

		if (allValidation) {
			const validationFilePath = path.resolve(
				rootUsingCwd,
				folderPath,
				"validations.ts",
			);
			await fs.promises.mkdir(path.dirname(validationFilePath), {
				recursive: true,
			});

			writtenFiles.push(await writeFileWithCustomCode(
				validationFilePath,
				`${importStatement}\n\n${allValidation}`,
				config,
			));
		}
	}

	// ── Post-generation integrity check (Issue #6) ───────────────────────────
	// Collect all declared type names from the generated shared + index content,
	// then scan every emitted string for Shared.<Name> or bare <Name> references
	// that were never declared.  Mismatches are returned as warnings so the
	// caller can surface them without aborting the sync.
	const integrityWarnings: string[] = [];

	if (isPython && config?.validations && config.validations.disable !== true) {
		integrityWarnings.push(
			`[${apiName}] NOTE: Runtime validation schemas (Zod/Yup/Joi) are TypeScript-only and skipped for Python targets.`
		);
	}
	if (!isPython) {
		// Gather declared names: everything after "export type " or "export interface "
		const declaredNames = new Set<string>();
		const declareRegex = /export\s+(?:type|interface)\s+(\w+)/g;
		const allGeneratedContent = [
			...Object.values(sharedTypesFileContent),
			typesFileContent,
			...Object.values(folderGroups).map((g) => g.types),
		].join("\n");

		let m: RegExpExecArray | null;
		while ((m = declareRegex.exec(allGeneratedContent)) !== null) {
			declaredNames.add(m[1]);
		}

		// Scan for Shared.<Name> references
		const refRegex = /\bShared\.(\w+)/g;
		const undeclaredRefs = new Set<string>();
		while ((m = refRegex.exec(allGeneratedContent)) !== null) {
			const refName = m[1];
			// Strip bracket-accessor suffix if present (e.g. IFoo["bar"] → IFoo)
			const baseName = refName.split('[')[0];
			if (!declaredNames.has(baseName)) {
				undeclaredRefs.add(baseName);
			}
		}

		for (const name of undeclaredRefs) {
			integrityWarnings.push(
				`[${apiName}] INTEGRITY_WARNING: Type "${name}" is referenced but never declared. ` +
				`Add it manually or check for unresolved $ref pointers in your OpenAPI spec.`,
			);
		}
	}

	if (plan.usePersistentStateCache) {
		setState(apiName, spec);
	}

	if (plan.updateLockAndSnapshot) {
		recordSpecLockAndSnapshot(apiName, spec, apiSource, collectedEndpoints.length);
	}

	log.info(`✅ Successfully synced ${apiName}`);
	return { success: true, filesWritten: writtenFiles, warnings: integrityWarnings };
};

export default OpenapiSync;
