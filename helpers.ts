import fs from "fs";
import path from "path";
import { variableNameChar } from "./regex";
import * as yaml from "js-yaml";

const JS_RESERVED_WORDS = new Set([
  "break",
  "case",
  "catch",
  "class",
  "const",
  "continue",
  "debugger",
  "default",
  "delete",
  "do",
  "else",
  "enum",
  "export",
  "extends",
  "false",
  "finally",
  "for",
  "function",
  "if",
  "import",
  "in",
  "instanceof",
  "new",
  "null",
  "return",
  "super",
  "switch",
  "this",
  "throw",
  "true",
  "try",
  "typeof",
  "var",
  "void",
  "while",
  "with",
  "as",
  "implements",
  "interface",
  "let",
  "package",
  "private",
  "protected",
  "public",
  "static",
  "yield",
  "any",
  "boolean",
  "constructor",
  "declare",
  "get",
  "module",
  "require",
  "number",
  "set",
  "string",
  "symbol",
  "type",
  "from",
  "of",
  "await",
  "async",
  "eval",
  "arguments",
]);

/**
 * Serialize a string as a safe JS/TS string literal (including quotes),
 * escaping line/paragraph separators U+2028 and U+2029.
 */
export const serializeJsString = (text: string): string =>
  JSON.stringify(String(text ?? ""))
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");

/**
 * Serialize an arbitrary JSON value into a safe JS/TS literal, or undefined if non-serializable.
 */
export const serializeJsLiteral = (value: unknown): string | undefined => {
  const serialized = JSON.stringify(value);
  if (typeof serialized !== "string") return undefined;
  return serialized
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");
};

/**
 * Escape text for safe placement inside a JS/TS backtick template literal.
 */
export const escapeJsTemplateLiteral = (text: string): string =>
  String(text ?? "")
    .replace(/\\/g, "\\\\")
    .replace(/`/g, "\\`")
    .replace(/\$\{/g, "\\${")
    .replace(/\r/g, "\\r")
    .replace(/\n/g, "\\n")
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");

/**
 * Escape text for safe placement inside a single-quoted JS/TS string literal.
 */
export const escapeSingleQuotedJsString = (text: string): string =>
  String(text ?? "")
    .replace(/\\/g, "\\\\")
    .replace(/'/g, "\\'")
    .replace(/\r/g, "\\r")
    .replace(/\n/g, "\\n")
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");

/**
 * Serialize a string as a safe double-quoted Python 3 string literal.
 */
export const serializePythonString = (text: string): string => {
  const str = String(text ?? "");
  let escaped = "";
  for (let i = 0; i < str.length; i++) {
    const ch = str[i];
    const code = str.charCodeAt(i);
    if (ch === "\\") escaped += "\\\\";
    else if (ch === '"') escaped += '\\"';
    else if (ch === "\r") escaped += "\\r";
    else if (ch === "\n") escaped += "\\n";
    else if (ch === "\t") escaped += "\\t";
    else if (
      (code >= 0x00 && code <= 0x08) ||
      code === 0x0b ||
      code === 0x0c ||
      (code >= 0x0e && code <= 0x1f) ||
      code === 0x7f
    ) {
      escaped += `\\x${code.toString(16).padStart(2, "0")}`;
    } else {
      escaped += ch;
    }
  }
  return `"${escaped}"`;
};

/**
 * Escape text for safe inclusion inside a Python triple-double-quoted docstring (`"""..."""`).
 */
export const escapePythonDocstring = (text: string): string =>
  String(text ?? "")
    .replace(/\\/g, "\\\\")
    .replace(/"{3,}|"$/g, (match) => '\\"'.repeat(match.length));

/**
 * Check whether a string is a syntactically valid JS/TS identifier.
 */
export const isValidJsIdentifier = (name: string): boolean =>
  /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(name);

/**
 * Sanitize an arbitrary string into a valid JS/TS identifier.
 */
export const sanitizeTsIdentifier = (
  name: string,
  fallback = "_",
  options?: { allowReserved?: boolean }
): string => {
  const raw = String(name ?? "");
  if (isValidJsIdentifier(raw)) {
    return !options?.allowReserved && JS_RESERVED_WORDS.has(raw)
      ? `${raw}_`
      : raw;
  }

  let sanitized = raw.replace(/[^A-Za-z0-9_$]+/g, "_").replace(/^_+|_+$/g, "");
  if (!sanitized) {
    sanitized = fallback;
  }
  if (/^[0-9]/.test(sanitized)) {
    sanitized = `_${sanitized}`;
  }
  if (!options?.allowReserved && JS_RESERVED_WORDS.has(sanitized)) {
    sanitized = `${sanitized}_`;
  }
  return sanitized;
};

/**
 * Validate and normalize a single folder segment derived from an OpenAPI tag.
 */
export const validateFolderSegment = (
  rawName: string,
  source = "tag"
): string => {
  const normalized = String(rawName ?? "")
    .trim()
    .toLowerCase()
    .replace(/\s+/g, "-");

  if (
    !normalized ||
    normalized === "." ||
    normalized === ".." ||
    normalized.includes("..") ||
    normalized.includes("/") ||
    normalized.includes("\\") ||
    normalized.includes("\0") ||
    /[:*?"<>|\r\n]/.test(normalized)
  ) {
    throw new Error(
      `Invalid folderSplit ${source} "${rawName}": path traversal and path separators are not allowed.`
    );
  }

  return normalized;
};

/**
 * Validate a relative customFolder path returned by folderSplit.customFolder.
 */
export const validateCustomFolderPath = (rawFolder: string): string => {
  const trimmed = String(rawFolder ?? "").trim();
  if (
    !trimmed ||
    path.isAbsolute(trimmed) ||
    trimmed.startsWith("/") ||
    trimmed.startsWith("\\") ||
    trimmed.includes("\\") ||
    trimmed.includes("\0") ||
    /[:*?"<>|\r\n]/.test(trimmed)
  ) {
    throw new Error(
      `Invalid customFolder "${rawFolder}": must be a safe relative folder path inside the output directory.`
    );
  }

  const segments = trimmed.split("/");
  for (const seg of segments) {
    if (!seg || seg === "." || seg === "..") {
      throw new Error(
        `Invalid customFolder "${rawFolder}": empty or dot segments are not allowed.`
      );
    }
  }

  return segments.join("/");
};

/**
 * Ensure targetPath stays strictly contained within baseDir.
 */
export const assertPathWithinBase = (
  baseDir: string,
  targetPath: string,
  label = "output path"
): string => {
  const resolvedBase = path.resolve(baseDir);
  const resolvedTarget = path.resolve(targetPath);
  const rel = path.relative(resolvedBase, resolvedTarget);

  if (
    rel === "" ||
    rel === ".." ||
    rel.startsWith(`..${path.sep}`) ||
    path.isAbsolute(rel)
  ) {
    throw new Error(
      `Refusing to access ${label} outside base directory "${resolvedBase}": "${resolvedTarget}".`
    );
  }

  return resolvedTarget;
};

/**
 * Escape all special regular-expression metacharacters in a literal string.
 */
export const escapeRegExp = (value: string): string =>
  String(value ?? "").replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * Type guard checking that a parsed JSON value is a non-null plain object (not an array).
 */
export const isPlainObject = (value: unknown): value is Record<string, any> =>
  Boolean(value) && typeof value === "object" && !Array.isArray(value);

/**
 * Validate an API identifier so it cannot traverse outside its output root.
 * Permits harmless characters such as dots and hyphens (e.g. "api.v2", "my-api")
 * while blocking empty names, path separators, "..", control chars, and null bytes.
 */
export const validateApiName = (apiName: string): string => {
  const raw = String(apiName ?? "");
  const trimmed = raw.trim();
  if (
    !trimmed ||
    trimmed === "." ||
    trimmed === ".." ||
    trimmed.includes("..") ||
    trimmed.includes("/") ||
    trimmed.includes("\\") ||
    trimmed.includes("\0") ||
    /[:*?"<>|\r\n]/.test(trimmed)
  ) {
    throw new Error(
      `Invalid API name "${apiName}": path traversal and path separators are not allowed.`
    );
  }
  return trimmed;
};

/**
 * Resolve symlinks for an existing path (or its nearest existing ancestor)
 * so containment checks work reliably on symlinked roots like macOS /var -> /private/var.
 */
export const canonicalizePath = (targetPath: string): string => {
  const resolved = path.resolve(targetPath);
  try {
    return fs.realpathSync(resolved);
  } catch (_) {
    let current = resolved;
    const suffix: string[] = [];
    while (current) {
      try {
        const real = fs.realpathSync(current);
        return suffix.length > 0 ? path.join(real, ...suffix.reverse()) : real;
      } catch (_) {
        const parent = path.dirname(current);
        if (!parent || parent === current) break;
        suffix.push(path.basename(current));
        current = parent;
      }
    }
    return resolved;
  }
};

/**
 * Ensure targetPath is strictly contained within at least one directory in baseDirs.
 */
export const assertPathWithinAnyBase = (
  baseDirs: string[],
  targetPath: string,
  label = "output path"
): string => {
  const resolvedTarget = canonicalizePath(targetPath);
  for (const baseDir of baseDirs) {
    if (!baseDir) continue;
    const resolvedBase = canonicalizePath(baseDir);
    const rel = path.relative(resolvedBase, resolvedTarget);
    if (
      rel !== "" &&
      rel !== ".." &&
      !rel.startsWith(`..${path.sep}`) &&
      !path.isAbsolute(rel)
    ) {
      return resolvedTarget;
    }
  }
  throw new Error(
    `Refusing to access ${label} outside allowed base directories: "${resolvedTarget}".`
  );
};

const SENSITIVE_QUERY_PARAM_REGEX =
  /(?:^|[_-])(key|api[_-]?key|token|access[_-]?token|auth|secret|password|passwd|pwd|sig|signature|credential|jwt)(?:$|[_-])/i;

/**
 * Strip embedded userinfo and redact sensitive query parameters from HTTP/HTTPS URLs.
 */
export const redactUrl = (rawUrl: string): string => {
  if (!rawUrl || typeof rawUrl !== "string") return rawUrl;
  if (!rawUrl.startsWith("http://") && !rawUrl.startsWith("https://")) {
    return rawUrl;
  }
  try {
    const parsed = new URL(rawUrl);
    parsed.username = "";
    parsed.password = "";
    for (const key of Array.from(parsed.searchParams.keys())) {
      if (SENSITIVE_QUERY_PARAM_REGEX.test(key)) {
        parsed.searchParams.set(key, "REDACTED");
      }
    }
    return parsed.toString();
  } catch (_) {
    return rawUrl.replace(/\/\/[^/@]+@/g, "//");
  }
};

/**
 * Redact secrets from an IApiSource value while preserving its original string-vs-object shape.
 */
export const redactApiSourceForDisplay = <
  T extends string | { url: string; auth?: { type: string } & Record<string, any>; [k: string]: any }
>(
  source: T
): T => {
  if (typeof source === "string") {
    return redactUrl(source) as T;
  }
  if (!source || typeof source !== "object") {
    return source;
  }
  return {
    ...source,
    url: typeof source.url === "string" ? redactUrl(source.url) : source.url,
    ...(source.auth ? { auth: { type: source.auth.type } } : {}),
  } as T;
};

/**
 * Check if a value is a JSON object
 *
 * @param {any} value - Value to check
 * @returns {boolean} True if the value is an object and not a Blob
 *
 * @public
 */
export const isJson = (value: any) => {
  return ["object"].includes(typeof value) && !(value instanceof Blob);
};

/**
 * Check if a string is valid YAML
 *
 * Attempts to parse the string as YAML and returns true if successful.
 *
 * @param {string} fileContent - String content to check
 * @returns {boolean} True if the string can be parsed as YAML
 *
 * @public
 */
export const isYamlString = (fileContent: string) => {
  try {
    yaml.load(fileContent);
    return true;
  } catch (en) {
    const e = en as any;
    if (e instanceof yaml.YAMLException) {
      return false;
    } else {
      throw e;
    }
  }
};

/**
 * Convert YAML string to JSON object
 *
 * Parses a YAML string and returns a JSON object representation.
 * Returns undefined if the string is not valid YAML.
 *
 * @param {string} fileContent - YAML string content
 * @returns {any | undefined} Parsed JSON object, or undefined if invalid YAML
 *
 * @public
 */
export const yamlStringToJson = (fileContent: string) => {
  if (isYamlString(fileContent)) {
    const content = yaml.load(fileContent);

    const jsonString = JSON.stringify(content, null, 2);
    const json = JSON.parse(jsonString);
    return json;
  }
};

/**
 * Capitalize the first letter of a string
 *
 * @param {string} text - Text to capitalize
 * @returns {string} Text with first letter capitalized
 *
 * @public
 */
export const capitalize = (text: string) => {
  const capitalizedWord =
    text.substring(0, 1).toUpperCase() + text.substring(1);
  return capitalizedWord;
};

/**
 * Extract endpoint details from path and method
 *
 * Parses an API path to generate a function name and extract path variables.
 * Handles multiple path variable formats: {id}, <id>, and :id.
 *
 * @param {string} path - API endpoint path (e.g., "/users/{userId}/posts")
 * @param {string} method - HTTP method (GET, POST, etc.)
 * @returns {{ name: string; variables: string[]; pathParts: string[] }} Object containing generated name, path variables, and path parts
 *
 * @example
 * getEndpointDetails("/users/{userId}", "GET")
 * // Returns: { name: "GetUsers$userId", variables: ["userId"], pathParts: [...] }
 *
 * @public
 */
export const getEndpointDetails = (path: string, method: string) => {
  const pathParts = path.split("/");
  let name = `${capitalize(method)}`;
  const variables: string[] = [];
  pathParts.forEach((part) => {
    // check if part is a variable
    //api/{userId}
    if (part[0] === "{" && part[part.length - 1] === "}") {
      const s = part.replace(/{/, "").replace(/}/, "");
      variables.push(s);
      part = `$${s}`;
    }

    //api/<userId>
    else if (part[0] === "<" && part[part.length - 1] === ">") {
      const s = part.replace(/</, "").replace(/>/, "");
      variables.push(s);
      part = `$${s}`;
    }

    //api/:userId
    else if (part[0] === ":") {
      const s = part.replace(/:/, "");
      variables.push(s);
      part = `$${s}`;
    }

    // parse to variable name
    let partVal = "";
    part.split("").forEach((char) => {
      let c = char;
      if (!variableNameChar.test(char)) c = "/";
      partVal += c;
    });

    partVal.split("/").forEach((val) => {
      name += capitalize(val);
    });
  });

  return { name, variables, pathParts };
};

/**
 * Convert object to formatted TypeScript string
 *
 * Creates a human-readable TypeScript object representation with proper indentation.
 * Used for generating type definitions in generated code.
 *
 * @param {Record<string, any>} obj - Object to stringify
 * @param {number} [indent=1] - Current indentation level
 * @returns {string} Formatted TypeScript object string
 *
 * @public
 */
export const JSONStringify = (obj: Record<string, any>, indent = 1) => {
  let result = "{";
  const keys = Object.keys(obj);

  for (let i = 0; i < keys.length; i++) {
    const key = keys[i];
    const value = obj[key];
    const safeKey = isValidJsIdentifier(key) ? key : serializeJsString(key);

    result += "\n" + "    ".repeat(indent) + safeKey + ": ";

    if (Array.isArray(value)) {
      result += "[";
      for (let j = 0; j < value.length; j++) {
        const item = value[j];
        if (typeof item === "object" && item !== null) {
          result += JSONStringify(item, indent + 1);
        } else {
          result +=
            typeof item === "string"
              ? serializeJsString(item)
              : (serializeJsLiteral(item) ?? "undefined");
        }
        if (j < value.length - 1) {
          result += ", ";
        }
      }
      result += "]";
    } else if (typeof value === "object" && value !== null) {
      result += "" + JSONStringify(value, indent + 1);
    } else {
      result += value
        .split("\n")
        .filter((line: string) => line.trim() !== "")
        .join(`\n${"    ".repeat(indent)}`);
    }

    if (i < keys.length - 1) {
      result += ", ";
    }
  }

  result += `\n${"    ".repeat(indent - 1)}}`;
  return result;
};

/**
 * Escape block-comment closing sequences for safe inclusion inside JSDoc comments.
 *
 * Replaces `*` followed by `/` with `*\/` so OpenAPI descriptions, summaries, tags, or examples
 * containing globs (e.g. `src/**` + `/*.ts`) cannot close a JSDoc block early.
 *
 * @param {string} text - Text to escape for JSDoc interpolation
 * @returns {string} Escaped text safe for JSDoc comments
 *
 * @public
 */
export const escapeJsDoc = (text: string): string => {
  if (!text) return text;
  return text.replace(/\*\//g, "*\\/");
};

/**
 * Render TypeScript type reference as markdown code block
 *
 * Formats a TypeScript type definition for inclusion in markdown documentation.
 * Converts multiline/JSDoc comments to single-line comments to prevent breaking outer JSDoc.
 *
 * @param {string} typeRef - TypeScript type definition
 * @param {number} [indent=1] - Indentation level
 * @returns {string} Markdown formatted code block
 *
 * @public
 */
export const renderTypeRefMD = (typeRef: string, indent = 1) => {
  // Convert all block comments (/* */ and /** */) to single-line comments (//)
  const sanitizedTypeRef = escapeJsDoc(
    typeRef.replace(/\/\*\*?[\s\S]*?\*\//g, (match) => {
      // Extract content between /* and */
      const content = match
        .replace(/^\/\*\*?\s*/, "") // Remove opening /* or /**
        .replace(/\s*\*\/$/, "") // Remove closing */
        .split("\n")
        .map((line) => line.replace(/^\s*\*\s?/, "").trim()) // Remove leading * from each line
        .filter((line) => line.length > 0)
        .map((line) => `// ${line}`)
        .join("\n");
      return content;
    })
  );

  return `\n\`\`\`typescript\n${"  ".repeat(indent)}  ${sanitizedTypeRef
    .split("\n")
    .filter((line) => line.trim() !== "")
    .join(`\n${"  ".repeat(indent)}  `)}\n\`\`\``;
};

/**
 * Get nested value from object using dot notation path
 *
 * Safely retrieves a deeply nested value from an object using a string path.
 * Returns undefined if the path doesn't exist.
 *
 * @template T - Type of the expected return value
 * @param {object} obj - Object to navigate
 * @param {string} path - Dot-notation path (e.g., "user.address.city")
 * @returns {T | undefined} The value at the path, or undefined if not found
 *
 * @example
 * getNestedValue<string>({ user: { name: "John" } }, "user.name")
 * // Returns: "John"
 *
 * @public
 */
export function getNestedValue<T>(obj: object, path: string): T | undefined {
  // Split the path string into an array of keys
  const keys = path.split(".");

  // Use the reduce method to navigate the object
  return keys.reduce((currentObj: any, key: string) => {
    // If the current object is not null or undefined,
    // return the value of the next key. Otherwise, return undefined.
    return currentObj && currentObj[key] !== undefined
      ? currentObj[key]
      : undefined;
  }, obj) as T | undefined;
}

// ============================================================
// Custom Code Preservation Functions
// ============================================================

export interface ExtractedCustomCode {
  beforeGenerated: string;
  afterGenerated: string;
}

/**
 * Extract custom code from existing file using comment markers
 *
 * Scans an existing file for custom code blocks marked with special comments
 * and extracts them for preservation during regeneration.
 *
 * @param {string} fileContent - The content of the existing file
 * @param {string} [markerText="CUSTOM CODE"] - The marker text to look for
 * @returns {ExtractedCustomCode} Object containing custom code sections before and after generated code
 *
 * @public
 */
export const extractCustomCode = (
  fileContent: string,
  markerText: string = "CUSTOM CODE"
): ExtractedCustomCode => {
  const markerPrefixes = ["//", "#"];
  const markerPairs = markerPrefixes.map((prefix) => ({
    start: `${prefix} 🔒 ${markerText} START`,
    end: `${prefix} 🔒 ${markerText} END`,
  }));

  const result: ExtractedCustomCode = {
    beforeGenerated: "",
    afterGenerated: "",
  };

  // Find all custom code blocks
  let searchPos = 0;
  const blocks: Array<{ start: number; end: number; content: string }> = [];

  while (searchPos < fileContent.length) {
    let selectedPair: { start: string; end: string } | null = null;
    let startIndex = -1;

    for (const pair of markerPairs) {
      const idx = fileContent.indexOf(pair.start, searchPos);
      if (idx !== -1 && (startIndex === -1 || idx < startIndex)) {
        startIndex = idx;
        selectedPair = pair;
      }
    }

    if (startIndex === -1 || !selectedPair) break;

    const endIndex = fileContent.indexOf(selectedPair.end, startIndex);
    if (endIndex === -1) break;

    let blockEnd = endIndex + selectedPair.end.length;

    // Include the closing separator line if it exists
    const afterEndMarker = fileContent.substring(blockEnd, blockEnd + 100);
    const closingSeparatorMatch = afterEndMarker.match(
      /^\s*\n\s*((?:\/\/|#)\s*=+)/
    );
    if (closingSeparatorMatch) {
      // Find the end of the closing separator line
      const separatorEnd = afterEndMarker.indexOf(
        "\n",
        closingSeparatorMatch.index! + 1
      );
      if (separatorEnd !== -1) {
        blockEnd += separatorEnd + 1;
      } else {
        // No newline after separator, include it anyway
        blockEnd += closingSeparatorMatch[0].length;
      }
    }

    // Find the actual start of the block (including any preceding comment lines)
    let blockStart = startIndex;
    // Look back for the separator line (a line of "=" signs)
    const precedingText = fileContent.substring(
      Math.max(0, startIndex - 200),
      startIndex
    );
    const separatorRegex = /(^|\n)\s*(?:\/\/|#)\s*=+/g;
    let separatorMatch: RegExpExecArray | null;
    let lastSeparatorIndex = -1;
    while ((separatorMatch = separatorRegex.exec(precedingText)) !== null) {
      lastSeparatorIndex = separatorMatch.index + separatorMatch[1].length;
    }
    if (lastSeparatorIndex !== -1) {
      blockStart = Math.max(0, startIndex - 200) + lastSeparatorIndex;
    }

    const customBlock = fileContent.substring(blockStart, blockEnd).trim();
    blocks.push({ start: blockStart, end: blockEnd, content: customBlock });

    searchPos = blockEnd;
  }

  // Assign blocks to before/after based on their position
  // Check if there's actual code before the first block
  if (blocks.length > 0) {
    const textBeforeFirstBlock = fileContent.substring(0, blocks[0].start);
    // Remove comments and whitespace to check for actual code
    const codeBeforeBlock = textBeforeFirstBlock
      .split("\n")
      .filter((line) => {
        const trimmed = line.trim();
        return (
          trimmed.length > 0 &&
          !trimmed.startsWith("//") &&
          !trimmed.startsWith("#")
        );
      })
      .join("");

    // If there's code before the block, it's "after", otherwise "before"
    if (codeBeforeBlock.length === 0) {
      result.beforeGenerated = blocks[0].content;
      if (blocks.length > 1) {
        result.afterGenerated = blocks[1].content;
      }
    } else {
      result.afterGenerated = blocks[0].content;
      if (blocks.length > 1 && !result.beforeGenerated) {
        // This shouldn't normally happen, but handle it
        result.beforeGenerated = blocks[1].content;
      }
    }
  }

  return result;
};

/**
 * Create an empty custom code marker section
 *
 * Generates the comment markers that delineate custom code sections in
 * generated files. These markers tell the regeneration process where
 * user-added code should be preserved.
 *
 * @param {"top" | "bottom"} position - Position of the marker in the file
 * @param {string} [markerText="CUSTOM CODE"] - The marker text to use
 * @param {boolean} [includeInstructions=true] - Whether to include helpful instructions
 * @returns {string} The marker section as a string
 *
 * @public
 */
export const createCustomCodeMarker = (
  position: "top" | "bottom",
  markerText: string = "CUSTOM CODE",
  includeInstructions: boolean = true,
  commentPrefix: "//" | "#" = "//"
): string => {
  const instructions = includeInstructions
    ? `${commentPrefix} ${
        position === "top"
          ? "Add your custom code below this line"
          : "Add your custom code above this line"
      }\n${commentPrefix} This section will be preserved during regeneration\n`
    : "";

  return `${commentPrefix} ${"=".repeat(60)}
${commentPrefix} 🔒 ${markerText} START
${instructions}${commentPrefix} ${"=".repeat(60)}

${commentPrefix} 🔒 ${markerText} END
${commentPrefix} ${"=".repeat(60)}`;
};

const normalizeMarkerCommentPrefix = (
  block: string,
  markerText: string,
  commentPrefix: "//" | "#"
): string => {
  if (!block) return block;

  const escapedMarker = escapeRegExp(markerText);
  const markerLineRegex = new RegExp(
    `^\\s*//\\s*(?:={3,}|🔒\\s+${escapedMarker}\\s+(?:START|END)|Add your custom code (?:below|above) this line|This section will be preserved during regeneration)\\s*$`
  );

  return block
    .split("\n")
    .map((line) =>
      markerLineRegex.test(line)
        ? line.replace(/^\s*\/\//, commentPrefix)
        : line
    )
    .join("\n");
};

/**
 * Merge generated content with preserved custom code
 *
 * The core function for custom code preservation. Extracts custom code from
 * existing files and merges it with newly generated content, ensuring user
 * modifications survive regeneration.
 *
 * @param {string} generatedContent - The newly generated content
 * @param {string | null} existingFileContent - The existing file content (null if file doesn't exist)
 * @param {Object} [config] - Configuration options
 * @param {"top" | "bottom" | "both"} [config.position="bottom"] - Where to place custom code markers
 * @param {string} [config.markerText="CUSTOM CODE"] - Custom marker text
 * @param {boolean} [config.includeInstructions=true] - Whether to include helpful instructions
 * @returns {string} The merged content with custom code preserved
 *
 * @public
 */
export const mergeCustomCode = (
  generatedContent: string,
  existingFileContent: string | null,
  config: {
    position?: "top" | "bottom" | "both";
    markerText?: string;
    includeInstructions?: boolean;
    commentPrefix?: "//" | "#";
  } = {}
): string => {
  const {
    position = "bottom",
    markerText = "CUSTOM CODE",
    includeInstructions = true,
    commentPrefix = "//",
  } = config;

  let customCode: ExtractedCustomCode = {
    beforeGenerated: "",
    afterGenerated: "",
  };

  // Extract existing custom code if file exists
  if (existingFileContent) {
    customCode = extractCustomCode(existingFileContent, markerText);
    customCode.beforeGenerated = normalizeMarkerCommentPrefix(
      customCode.beforeGenerated,
      markerText,
      commentPrefix
    );
    customCode.afterGenerated = normalizeMarkerCommentPrefix(
      customCode.afterGenerated,
      markerText,
      commentPrefix
    );
  }

  // If no existing custom code, create empty markers
  if (!customCode.beforeGenerated && !customCode.afterGenerated) {
    if (position === "top" || position === "both") {
      customCode.beforeGenerated = createCustomCodeMarker(
        "top",
        markerText,
        includeInstructions,
        commentPrefix
      );
    }
    if (position === "bottom" || position === "both") {
      customCode.afterGenerated = createCustomCodeMarker(
        "bottom",
        markerText,
        includeInstructions,
        commentPrefix
      );
    }
  }

  // Assemble final content with consistent single blank line separation
  const parts: string[] = [];

  const normalizedBefore = customCode.beforeGenerated.trim();
  const normalizedGenerated = generatedContent.trim();
  const normalizedAfter = customCode.afterGenerated.trim();

  if (normalizedBefore) {
    parts.push(normalizedBefore);
  }

  if (normalizedGenerated) {
    parts.push(normalizedGenerated);
  }

  if (normalizedAfter) {
    parts.push(normalizedAfter);
  }

  return parts.join("\n\n");
};

/**
 * Sanitize a string to be a valid Python identifier
 *
 * Replaces template variables like {projectId}, <id>, $var with PascalCase identifiers,
 * converts separators (-, ., /, etc.) into valid characters, and ensures the result starts with
 * a valid letter or underscore.
 *
 * @param {string} name - String to sanitize
 * @returns {string} Valid Python identifier
 *
 * @example
 * sanitizePythonIdentifier("GetProjects$projectId") // "GetProjectsProjectId"
 * sanitizePythonIdentifier("IGetProjects$projectId200Response") // "IGetProjectsProjectId200Response"
 *
 * @public
 */
export const sanitizePythonIdentifier = (name: string): string => {
  if (!name) return "_";

  // Replace ${var}, {var}, <var> with Capitalized var
  let result = name
    .replace(/\$\{([^}]+)\}/g, (_, v) => capitalize(v))
    .replace(/\{([^}]+)\}/g, (_, v) => capitalize(v))
    .replace(/<([^>]+)>/g, (_, v) => capitalize(v))
    // Replace $var with Capitalized var (e.g. $projectId -> ProjectId)
    .replace(/\$([a-zA-Z0-9_]+)/g, (_, v) => capitalize(v));

  // Convert separators (-, ., /, :, space) by capitalizing the next alphanumeric char
  result = result.replace(/[-.:/\\ ]+([a-zA-Z0-9])/g, (_, char) =>
    char.toUpperCase()
  );

  result = capitalize(result);

  // Remove any remaining invalid characters
  result = result.replace(/[^a-zA-Z0-9_]/g, "");

  // Python identifier cannot start with a digit
  if (/^[0-9]/.test(result)) {
    result = `_${result}`;
  }

  return result || "_";
};

/**
 * Resolve parameter schema type to TypeScript and Python type names
 *
 * @param {any} schema - OpenAPI parameter schema
 * @returns {{ tsType: string; pyType: string; rawType: string }} Mapped types
 *
 * @public
 */
export const resolveOpenApiParamType = (
  schema?: any
): { tsType: string; pyType: string; rawType: string } => {
  if (!schema) {
    return { tsType: "string", pyType: "str", rawType: "string" };
  }

  const rawType =
    schema.type || (typeof schema === "string" ? schema : "string");

  switch (rawType) {
    case "integer":
      return { tsType: "number", pyType: "int", rawType: "integer" };
    case "number":
      return { tsType: "number", pyType: "float", rawType: "number" };
    case "boolean":
      return { tsType: "boolean", pyType: "bool", rawType: "boolean" };
    case "array":
      return { tsType: "any[]", pyType: "List[Any]", rawType: "array" };
    case "object":
      return {
        tsType: "Record<string, any>",
        pyType: "Dict[str, Any]",
        rawType: "object",
      };
    case "string":
    default:
      return { tsType: "string", pyType: "str", rawType: rawType || "string" };
  }
};
