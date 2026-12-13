import fs from "fs";
import path from "path";
import { IConfig, IConfigClientGeneration } from "../types";
import {
  EndpointInfo,
  filterEndpoints,
  generateFetchClient,
  generateAxiosClient,
  generateReactQueryHooks,
  generateSWRHooks,
  generateRTKQuery,
} from "../client-generators";
import { makeLogger, ProgressLogger } from "../logger";
import {
  assertPathWithinBase,
  escapeSingleQuotedJsString,
  mergeCustomCode,
  sanitizeTsIdentifier,
  validateApiName,
  validateCustomFolderPath,
  validateFolderSegment,
} from "../helpers";

/**
 * Check if required peer dependencies are installed in the host project.
 * Returns an array of warning messages for missing packages.
 *
 * @param {string} [clientType] - The client generator type
 * @param {string} [validationLibrary] - The validation schema library
 * @returns {string[]} Warning messages
 * @public
 */
export const checkPeerDependencies = (
  clientType?: string,
  validationLibrary?: string
): string[] => {
  const warnings: string[] = [];

  const checkModule = (modName: string, installCmd: string) => {
    try {
      require.resolve(modName, { paths: [process.cwd()] });
    } catch (_) {
      try {
        const pkgJsonPath = path.join(process.cwd(), "package.json");
        if (fs.existsSync(pkgJsonPath)) {
          const pkg = JSON.parse(fs.readFileSync(pkgJsonPath, "utf-8"));
          const allDeps = {
            ...(pkg.dependencies || {}),
            ...(pkg.devDependencies || {}),
            ...(pkg.peerDependencies || {}),
          };
          if (allDeps[modName]) return;
        }
      } catch (_) {}
      warnings.push(`[peer-dep] '${modName}' is not installed in the project. Run: ${installCmd}`);
    }
  };

  if (clientType === "react-query") {
    checkModule("@tanstack/react-query", "npm install @tanstack/react-query");
  } else if (clientType === "swr") {
    checkModule("swr", "npm install swr");
  } else if (clientType === "axios") {
    checkModule("axios", "npm install axios");
  } else if (clientType === "rtk-query") {
    checkModule("@reduxjs/toolkit", "npm install @reduxjs/toolkit react-redux");
  }

  if (validationLibrary === "zod") {
    checkModule("zod", "npm install zod");
  } else if (validationLibrary === "yup") {
    checkModule("yup", "npm install yup");
  } else if (validationLibrary === "joi") {
    checkModule("joi", "npm install joi");
  }

  return warnings;
};


/**
 * Get folder name for an endpoint based on config
 */
const getFolderForEndpoint = (
  endpoint: EndpointInfo,
  config: IConfig
): string => {
  // Use custom folder function if provided
  if (config?.folderSplit?.customFolder) {
    const customFolder = config.folderSplit.customFolder({
      method: endpoint.method,
      path: endpoint.path,
      tags: endpoint.tags,
      operationId: endpoint.operationId,
      summary: endpoint.summary,
    });
    if (customFolder) return validateCustomFolderPath(customFolder);
  }

  // Use tag-based splitting if enabled
  if (
    config?.folderSplit?.byTags &&
    endpoint.tags &&
    endpoint.tags.length > 0
  ) {
    return validateFolderSegment(endpoint.tags[0], "tag");
  }

  // Default folder
  return "default";
};

export type IResolvedClientConfig = Omit<IConfigClientGeneration, "baseURL" | "outputDir"> & {
  baseURL?: string;
  outputDir?: string;
};

/**
 * Resolves API-specific client configuration options (such as baseURL and outputDir)
 * from global values, per-API record maps, or perApi override blocks.
 *
 * Priority order for baseURL and outputDir:
 * 1. clientConfig.perApi?.[apiName]?.[prop]
 * 2. clientConfig[prop]?.[apiName] (when clientConfig[prop] is an object map)
 * 3. clientConfig[prop] (when clientConfig[prop] is a string)
 *
 * @param {IConfigClientGeneration} clientConfig - Client generation configuration
 * @param {string} apiName - Name of the target API
 * @returns {IResolvedClientConfig} Normalized client configuration with resolved strings for the target API
 * @public
 */
export const resolveClientConfigForApi = (
  clientConfig: IConfigClientGeneration,
  apiName: string
): IResolvedClientConfig => {
  if (!clientConfig) return clientConfig as any;

  let resolvedBaseURL: string | undefined;
  if (clientConfig.perApi?.[apiName]?.baseURL !== undefined) {
    resolvedBaseURL = clientConfig.perApi[apiName].baseURL;
  } else if (typeof clientConfig.baseURL === "object" && clientConfig.baseURL !== null) {
    resolvedBaseURL = (clientConfig.baseURL as Record<string, string>)[apiName];
  } else if (typeof clientConfig.baseURL === "string") {
    resolvedBaseURL = clientConfig.baseURL;
  }

  let resolvedOutputDir: string | undefined;
  if (clientConfig.perApi?.[apiName]?.outputDir !== undefined) {
    resolvedOutputDir = clientConfig.perApi[apiName].outputDir;
  } else if (typeof clientConfig.outputDir === "object" && clientConfig.outputDir !== null) {
    resolvedOutputDir = (clientConfig.outputDir as Record<string, string>)[apiName];
  } else if (typeof clientConfig.outputDir === "string") {
    resolvedOutputDir = clientConfig.outputDir;
  }

  return {
    ...clientConfig,
    baseURL: resolvedBaseURL,
    outputDir: resolvedOutputDir,
  };
};

/**
 * Generate API client files based on configuration
 *
 * Main orchestration function for client generation. Handles folder-split and
 * single-folder modes, filters endpoints, invokes appropriate generator, and
 * creates index files, README documentation, and root aggregators for folder-split mode.
 *
 * @param {EndpointInfo[]} endpoints - Complete array of endpoint information from OpenAPI spec
 * @param {IConfig} config - Full OpenAPI sync configuration
 * @param {IConfigClientGeneration} rawClientConfig - Specific client generation configuration
 * @param {string} apiName - Name of the API being generated
 * @param {string} outputFolder - Base output folder path for generated files
 * @returns {Promise<void>}
 * @throws {Error} When client generation or file writing fails
 *
 * @public
 */
export const generateClients = async (
  endpoints: EndpointInfo[],
  config: IConfig,
  rawClientConfig: IConfigClientGeneration,
  apiName: string,
  outputFolder: string,
  silent = false
): Promise<string[]> => {
  const safeApiName = validateApiName(apiName);
  const clientConfig = resolveClientConfigForApi(rawClientConfig, safeApiName);
  const log = makeLogger(silent);
  const writtenFiles: string[] = [];
  // Filter endpoints based on config
  const filteredEndpoints = filterEndpoints(endpoints, clientConfig);

  if (filteredEndpoints.length === 0) {
    log.log("⚠️  No endpoints match the filter criteria");
    return writtenFiles;
  }

  const rawType = clientConfig.type || "fetch";
  const isNextFetch = rawType === "next-fetch" || Boolean(clientConfig.next);
  const clientType = rawType === "next-fetch" ? "fetch" : rawType;
  if (isNextFetch) {
    clientConfig.next = true;
  }
  const clientOutputDir =
    (typeof clientConfig.outputDir === "string" ? clientConfig.outputDir : undefined) ||
    path.join(outputFolder, safeApiName, "client");

  // Check if folder splitting is enabled
  const isFolderSplitEnabled = !!(
    config?.folderSplit &&
    (config.folderSplit.byTags || config.folderSplit.customFolder)
  );

  log.log(
    `\n🚀 Generating ${clientType} client for ${filteredEndpoints.length} endpoint(s)...`
  );

  if (isFolderSplitEnabled) {
    // Group endpoints by folder
    const endpointsByFolder: Record<string, EndpointInfo[]> = Object.create(null);
    filteredEndpoints.forEach((endpoint) => {
      const folderName = getFolderForEndpoint(endpoint, config);
      if (!endpointsByFolder[folderName]) {
        endpointsByFolder[folderName] = [];
      }
      endpointsByFolder[folderName].push(endpoint);
    });

    const clientBaseDir = clientConfig.outputDir || path.join(outputFolder, safeApiName);
    const syncBaseDir = path.join(outputFolder, safeApiName);
    const resolvedClientBaseDir = path.resolve(clientBaseDir);
    const resolvedSyncBaseDir = path.resolve(syncBaseDir);

    // Generate clients for each folder
    const folderNames = Object.keys(endpointsByFolder);
    for (const [folderName, folderEndpoints] of Object.entries(
      endpointsByFolder
    )) {
      const tagFolderPath = assertPathWithinBase(
        resolvedClientBaseDir,
        path.resolve(resolvedClientBaseDir, folderName),
        "folderSplit client directory"
      );
      const syncTagFolderPath = assertPathWithinBase(
        resolvedSyncBaseDir,
        path.resolve(resolvedSyncBaseDir, folderName),
        "folderSplit sync directory"
      );
      await fs.promises.mkdir(tagFolderPath, { recursive: true });

      log.log(
        `\n📁 Generating ${clientType} client for folder "${folderName}" (${folderEndpoints.length} endpoints)...`
      );

      await generateClientForFolder(
        folderEndpoints,
        config,
        clientConfig,
        tagFolderPath,
        clientType,
        folderName,
        true, // isFolderSplit
        log,
        writtenFiles,
        syncTagFolderPath
      );
    }

    // Generate root clients.ts file at client base folder level
    await generateRootAggregatorClient(
      clientBaseDir,
      folderNames,
      clientType,
      config,
      writtenFiles
    );

    if (clientType === "rtk-query") {
      log.log(`\n✅ Generated RTK Query APIs: ${clientBaseDir}/apis.ts`);
    } else {
      log.log(
        `\n✅ Generated centralized clients: ${clientBaseDir}/clients.ts`
      );
      if (clientType === "react-query" || clientType === "swr") {
        log.log(`✅ Generated centralized hooks: ${clientBaseDir}/hooks.ts`);
      }
    }

    log.log(`\n✨ Client generation complete!\n`);
    return writtenFiles;
  }

  // Non-folder-split mode: Generate single clients.ts and hooks.ts at API folder level or custom outputDir
  const apiFolderPath = path.join(outputFolder, safeApiName);
  const destDir = clientConfig.outputDir
    ? (path.isAbsolute(clientConfig.outputDir)
        ? clientConfig.outputDir
        : path.join(process.cwd(), clientConfig.outputDir))
    : apiFolderPath;
  await fs.promises.mkdir(destDir, { recursive: true });

  let typesImportPath = "./types";
  let endpointsImportPath = "./endpoints";

  if (path.resolve(destDir) !== path.resolve(apiFolderPath)) {
    let rel = path.relative(path.resolve(destDir), path.resolve(apiFolderPath)).replace(/\\/g, "/");
    if (!rel.startsWith(".")) rel = "./" + rel;
    typesImportPath = `${rel}/types`;
    endpointsImportPath = `${rel}/endpoints`;
  }
  const safeTypesImportPath = escapeSingleQuotedJsString(typesImportPath);
  const safeEndpointsImportPath = escapeSingleQuotedJsString(endpointsImportPath);

  const endpointValueType =
    config?.endpoints?.value?.type === "object" ? "object" : "string";

  // Generate based on type
  switch (clientType) {
    case "fetch":
      let fetchContent = generateFetchClient(
        filteredEndpoints,
        clientConfig,
        false,
        endpointValueType
      );
      // Update import paths to be relative to the destination directory
      fetchContent = fetchContent
        .replace(`} from '../types';`, `} from '${safeTypesImportPath}';`)
        .replace(`} from '../endpoints';`, `} from '${safeEndpointsImportPath}';`);
      await writeClientFile(
        path.join(destDir, "clients.ts"),
        fetchContent,
        config,
        writtenFiles
      );
      log.log(`✅ Generated fetch client: ${destDir}/clients.ts`);
      break;

    case "axios":
      let axiosContent = generateAxiosClient(
        filteredEndpoints,
        clientConfig,
        false,
        endpointValueType
      );
      // Update import paths to be relative to the destination directory
      axiosContent = axiosContent
        .replace(`} from '../types';`, `} from '${safeTypesImportPath}';`)
        .replace(`} from '../endpoints';`, `} from '${safeEndpointsImportPath}';`);
      await writeClientFile(
        path.join(destDir, "clients.ts"),
        axiosContent,
        config,
        writtenFiles
      );
      log.log(`✅ Generated axios client: ${destDir}/clients.ts`);
      break;

    case "react-query":
      // Generate axios client first
      let rqClientContent = generateAxiosClient(
        filteredEndpoints,
        clientConfig,
        false,
        endpointValueType
      );
      // Update import paths to be relative to the destination directory
      rqClientContent = rqClientContent
        .replace(`} from '../types';`, `} from '${safeTypesImportPath}';`)
        .replace(`} from '../endpoints';`, `} from '${safeEndpointsImportPath}';`);
      await writeClientFile(
        path.join(destDir, "clients.ts"),
        rqClientContent,
        config,
        writtenFiles
      );
      log.log(`✅ Generated axios client: ${destDir}/clients.ts`);

      // Then generate React Query hooks
      let rqHooksContent = generateReactQueryHooks(
        filteredEndpoints,
        clientConfig
      );
      // Update imports to use destination directory and clients.ts instead of client.ts
      rqHooksContent = rqHooksContent
        .replace(`} from '../types';`, `} from '${safeTypesImportPath}';`)
        .replace(`} from '../endpoints';`, `} from '${safeEndpointsImportPath}';`)
        .replace(
          `import apiClient from './client';`,
          `import apiClient from './clients';`
        );
      await writeClientFile(
        path.join(destDir, "hooks.ts"),
        rqHooksContent,
        config,
        writtenFiles
      );
      log.log(`✅ Generated React Query hooks: ${destDir}/hooks.ts`);
      break;

    case "swr":
      // Generate axios client first
      let swrClientContent = generateAxiosClient(
        filteredEndpoints,
        clientConfig,
        false,
        endpointValueType
      );
      // Update import paths to be relative to the destination directory
      swrClientContent = swrClientContent
        .replace(`} from '../types';`, `} from '${safeTypesImportPath}';`)
        .replace(`} from '../endpoints';`, `} from '${safeEndpointsImportPath}';`);
      await writeClientFile(
        path.join(destDir, "clients.ts"),
        swrClientContent,
        config,
        writtenFiles
      );
      log.log(`✅ Generated axios client: ${destDir}/clients.ts`);

      // Then generate SWR hooks
      let swrHooksContent = generateSWRHooks(filteredEndpoints, clientConfig);
      // Update imports to use destination directory and clients.ts instead of client.ts
      swrHooksContent = swrHooksContent
        .replace(`} from '../types';`, `} from '${safeTypesImportPath}';`)
        .replace(`} from '../endpoints';`, `} from '${safeEndpointsImportPath}';`)
        .replace(
          `import apiClient from './client';`,
          `import apiClient from './clients';`
        );
      await writeClientFile(
        path.join(destDir, "hooks.ts"),
        swrHooksContent,
        config,
        writtenFiles
      );
      log.log(`✅ Generated SWR hooks: ${destDir}/hooks.ts`);
      break;

    case "rtk-query":
      let rtkContent = generateRTKQuery(
        filteredEndpoints,
        clientConfig,
        endpointValueType
      );
      // Update import paths to be relative to the destination directory
      rtkContent = rtkContent
        .replace(`} from '../types';`, `} from '${safeTypesImportPath}';`)
        .replace(`} from '../endpoints';`, `} from '${safeEndpointsImportPath}';`);
      await writeClientFile(
        path.join(destDir, "api.ts"),
        rtkContent,
        config,
        writtenFiles
      );
      log.log(`✅ Generated RTK Query API: ${destDir}/api.ts`);
      break;

    default:
      throw new Error(`Unknown client type: ${clientType}`);
  }

  log.log(`\n✨ Client generation complete!\n`);
  return writtenFiles;
};

/**
 * Write client file with custom code preservation
 *
 * Writes generated client code to a file while preserving any custom code sections.
 * Handles merging of existing custom code with newly generated content.
 *
 * @param {string} filePath - Absolute path to the file to write
 * @param {string} content - Newly generated client code
 * @param {IConfig} config - OpenAPI sync configuration with custom code settings
 * @returns {Promise<void>}
 * @throws {Error} When file write operations fail
 *
 * @internal
 */
const writeClientFile = async (
  filePath: string,
  content: string,
  config: IConfig,
  sink?: string[]
): Promise<void> => {
  const customCodeEnabled = config?.customCode?.enabled !== false;

  if (!customCodeEnabled) {
    await fs.promises.writeFile(filePath, content);
    sink?.push(filePath);
    return;
  }

  // Read existing file if it exists
  let existingContent: string | null = null;
  try {
    existingContent = await fs.promises.readFile(filePath, "utf-8");
  } catch (error) {
    // File doesn't exist yet
  }

  // Merge with custom code
  const finalContent = mergeCustomCode(content, existingContent, {
    position: config?.customCode?.position || "bottom",
    markerText: config?.customCode?.markerText,
    includeInstructions: config?.customCode?.includeInstructions,
  });

  await fs.promises.writeFile(filePath, finalContent);
  sink?.push(filePath);
};

/**
 * Generate index file for easy imports
 *
 * Creates an index.ts file that re-exports the generated client code,
 * providing a convenient single import point for consumers.
 *
 * @param {string} outputDir - Directory where the index file should be created
 * @param {string} clientType - Type of client being generated (fetch, axios, react-query, etc.)
 * @param {IConfig} config - OpenAPI sync configuration
 * @returns {Promise<void>}
 * @throws {Error} When file write operations fail
 *
 * @internal
 */
const generateIndexFile = async (
  outputDir: string,
  clientType: string,
  config: IConfig,
  sink?: string[]
): Promise<void> => {
  let content = `// Generated API Client Exports\n`;
  content += `// This file was auto-generated.\n\n`;

  switch (clientType) {
    case "fetch":
    case "axios":
      content += `export * from './client';\n`;
      content += `export { default } from './client';\n`;
      break;

    case "react-query":
    case "swr":
      content += `export * from './client';\n`;
      content += `export * from './hooks';\n`;
      break;

    case "rtk-query":
      content += `export * from './api';\n`;
      break;
  }

  await writeClientFile(path.join(outputDir, "index.ts"), content, config, sink);
};

/**
 * Generate README with usage instructions
 *
 * Creates a README.md file with comprehensive usage examples and instructions
 * for the generated client. Includes client-specific examples and configuration guidance.
 *
 * @param {string} outputDir - Directory where the README should be created
 * @param {string} clientType - Type of client (fetch, axios, react-query, swr, rtk-query)
 * @param {number} endpointCount - Number of endpoints in the generated client
 * @param {IConfig} config - OpenAPI sync configuration
 * @returns {Promise<void>}
 * @throws {Error} When file write operations fail
 *
 * @internal
 */
const generateClientReadme = async (
  outputDir: string,
  clientType: string,
  endpointCount: number,
  config: IConfig
): Promise<void> => {
  let content = `# Generated API Client\n\n`;
  content += `This client was automatically generated by openapi-sync.\n\n`;
  content += `**Client Type:** ${clientType}\n`;
  content += `**Endpoints:** ${endpointCount}\n\n`;

  content += `## Usage\n\n`;

  switch (clientType) {
    case "fetch":
      content += `### Fetch Client\n\n`;
      content += `\`\`\`typescript\n`;
      content += `import { setApiConfig, getPetById } from './client';\n\n`;
      content += `// Configure the client\n`;
      content += `setApiConfig({\n`;
      content += `  baseURL: 'https://api.example.com',\n`;
      content += `  auth: { token: 'your-token' },\n`;
      content += `});\n\n`;
      content += `// Use the client\n`;
      content += `const pet = await getPetById({ petId: '123' });\n`;
      content += `\`\`\`\n\n`;
      break;

    case "axios":
      content += `### Axios Client\n\n`;
      content += `\`\`\`typescript\n`;
      content += `import apiClient from './client';\n\n`;
      content += `// Configure the client\n`;
      content += `apiClient.updateConfig({\n`;
      content += `  baseURL: 'https://api.example.com',\n`;
      content += `  headers: {\n`;
      content += `    'Authorization': 'Bearer your-token',\n`;
      content += `  },\n`;
      content += `});\n\n`;
      content += `// Use the client\n`;
      content += `const pet = await apiClient.getPetById({ petId: '123' });\n`;
      content += `\`\`\`\n\n`;
      break;

    case "react-query":
      content += `### React Query Hooks\n\n`;
      content += `\`\`\`typescript\n`;
      content += `import { QueryClient, QueryClientProvider } from '@tanstack/react-query';\n`;
      content += `import { useGetPetById, useCreatePet } from './hooks';\n`;
      content += `import apiClient from './client';\n\n`;
      content += `// Setup QueryClient\n`;
      content += `const queryClient = new QueryClient();\n\n`;
      content += `// Configure API client\n`;
      content += `apiClient.updateConfig({\n`;
      content += `  baseURL: 'https://api.example.com',\n`;
      content += `  headers: {\n`;
      content += `    'Authorization': 'Bearer your-auth-token',\n`;
      content += `  },\n`;
      content += `});\n\n`;
      content += `function App() {\n`;
      content += `  return (\n`;
      content += `    <QueryClientProvider client={queryClient}>\n`;
      content += `      <YourComponent />\n`;
      content += `    </QueryClientProvider>\n`;
      content += `  );\n`;
      content += `}\n\n`;
      content += `// Use in component\n`;
      content += `function YourComponent() {\n`;
      content += `  // GET with path/query parameters\n`;
      content += `  const { data, isLoading } = useGetPetById({\n`;
      content += `    url: { petId: '123' },      // Path parameters\n`;
      content += `    query: { include: 'owner' } // Query parameters (if any)\n`;
      content += `  });\n\n`;
      content += `  // Mutation hook for POST/PUT/DELETE\n`;
      content += `  const createPet = useCreatePet({\n`;
      content += `    onSuccess: () => console.log('Created!'),\n`;
      content += `  });\n\n`;
      content += `  const handleCreate = () => {\n`;
      content += `    createPet.mutate({\n`;
      content += `      data: { name: 'Fluffy', species: 'cat' } // Request body\n`;
      content += `    });\n`;
      content += `  };\n\n`;
      content += `  return <div>{/* Your UI */}</div>;\n`;
      content += `}\n`;
      content += `\`\`\`\n\n`;
      break;

    case "swr":
      content += `### SWR Hooks\n\n`;
      content += `\`\`\`typescript\n`;
      content += `import { SWRConfig } from 'swr';\n`;
      content += `import { useGetPetById, useCreatePet } from './hooks';\n`;
      content += `import apiClient from './client';\n\n`;
      content += `// Configure API client\n`;
      content += `apiClient.updateConfig({\n`;
      content += `  baseURL: 'https://api.example.com',\n`;
      content += `  headers: {\n`;
      content += `    'Authorization': 'Bearer your-auth-token',\n`;
      content += `  },\n`;
      content += `});\n\n`;
      content += `// Use in component\n`;
      content += `function YourComponent() {\n`;
      content += `  // GET with path/query parameters\n`;
      content += `  const { data, error, isLoading } = useGetPetById({\n`;
      content += `    url: { petId: '123' },      // Path parameters\n`;
      content += `    query: { include: 'owner' } // Query parameters (if any)\n`;
      content += `  });\n\n`;
      content += `  // Mutation hook\n`;
      content += `  const { trigger } = useCreatePet();\n\n`;
      content += `  const handleCreate = async () => {\n`;
      content += `    await trigger({\n`;
      content += `      arg: { data: { name: 'Fluffy', species: 'cat' } } // Request body\n`;
      content += `    });\n`;
      content += `  };\n\n`;
      content += `  return <div>{/* Your UI */}</div>;\n`;
      content += `}\n`;
      content += `\`\`\`\n\n`;
      break;

    case "rtk-query":
      content += `### RTK Query\n\n`;
      content += `\`\`\`typescript\n`;
      content += `import { configureStore } from '@reduxjs/toolkit';\n`;
      content += `import apiApi from './api';\n\n`;
      content += `// Setup store\n`;
      content += `export const store = configureStore({\n`;
      content += `  reducer: {\n`;
      content += `    [apiApi.reducerPath]: apiApi.reducer,\n`;
      content += `  },\n`;
      content += `  middleware: (getDefaultMiddleware) =>\n`;
      content += `    getDefaultMiddleware().concat(apiApi.middleware),\n`;
      content += `});\n\n`;
      content += `// Use in component - import hooks or use default export\n`;
      content += `import { useGetPetByIdQuery, useCreatePetMutation } from './api';\n`;
      content += `// Or: import apiApi from './api';\n\n`;
      content += `function YourComponent() {\n`;
      content += `  // GET with path/query parameters\n`;
      content += `  const { data, isLoading } = useGetPetByIdQuery({\n`;
      content += `    url: { petId: '123' },      // Path parameters\n`;
      content += `    query: { include: 'owner' } // Query parameters (if any)\n`;
      content += `  });\n\n`;
      content += `  const [createPet] = useCreatePetMutation();\n\n`;
      content += `  const handleCreate = async () => {\n`;
      content += `    await createPet({\n`;
      content += `      data: { name: 'Fluffy', species: 'cat' } // Request body\n`;
      content += `    });\n`;
      content += `  };\n\n`;
      content += `  return <div>{/* Your UI */}</div>;\n`;
      content += `}\n`;
      content += `\`\`\`\n\n`;
      break;
  }

  content += `## Custom Code\n\n`;
  content += `You can add custom code to the generated files. Your custom code will be preserved during regeneration if placed within the marked sections:\n\n`;
  content += `\`\`\`typescript\n`;
  content += `// ============================================================\n`;
  content += `// 🔒 CUSTOM CODE START\n`;
  content += `// Add your custom code below this line\n`;
  content += `// This section will be preserved during regeneration\n`;
  content += `// ============================================================\n\n`;
  content += `// Your custom code here\n\n`;
  content += `// 🔒 CUSTOM CODE END\n`;
  content += `// ============================================================\n`;
  content += `\`\`\`\n\n`;

  content += `## Regeneration\n\n`;
  content += `To regenerate the client, run:\n\n`;
  content += `\`\`\`bash\n`;
  content += `npx openapi-sync generate-client --type ${clientType}\n`;
  content += `\`\`\`\n`;

  // Don't use custom code preservation for README
  await fs.promises.writeFile(path.join(outputDir, "README.md"), content);
};

/**
 * Generate client for a specific folder
 *
 * Creates client code for a specific folder in folder-split mode. Generates
 * the main client file and hooks file (if applicable) for endpoints grouped
 * into this folder.
 *
 * @param {string} folderName - Name of the folder being generated
 * @param {EndpointInfo[]} folderEndpoints - Endpoints assigned to this folder
 * @param {string} clientOutputDir - Base output directory for clients
 * @param {string} clientType - Type of client to generate
 * @param {IConfigClientGeneration} clientConfig - Client generation configuration
 * @param {IConfig} config - Full OpenAPI sync configuration
 * @param {boolean} isFolderSplit - Whether folder splitting is enabled
 * @returns {Promise<void>}
 * @throws {Error} When file generation or write operations fail
 *
 * @internal
 */
const generateClientForFolder = async (
  endpoints: EndpointInfo[],
  config: IConfig,
  clientConfig: IConfigClientGeneration,
  outputDir: string,
  clientType: string,
  folderName: string,
  isFolderSplit: boolean = false,
  log: ProgressLogger = makeLogger(false),
  sink: string[] = [],
  syncTagDir?: string
): Promise<void> => {
  let clientContent = "";
  let hooksContent = "";

  // Determine the correct import path for types and endpoints
  // If folder split: files are in the same folder, so use './types' unless outputDir is relocated
  // If not folder split: use '../types'
  let typesImportPath = isFolderSplit ? "./types" : "../types";
  let endpointsImportPath = isFolderSplit ? "./endpoints" : "../endpoints";

  if (isFolderSplit && syncTagDir && path.resolve(outputDir) !== path.resolve(syncTagDir)) {
    let rel = path.relative(outputDir, syncTagDir).replace(/\\/g, "/");
    if (!rel.startsWith(".")) rel = "./" + rel;
    typesImportPath = `${rel}/types`;
    endpointsImportPath = `${rel}/endpoints`;
  }
  const safeTypesImportPath = escapeSingleQuotedJsString(typesImportPath);
  const safeEndpointsImportPath = escapeSingleQuotedJsString(endpointsImportPath);
  const safeFolderNameIdent = sanitizeTsIdentifier(
    folderName.replace(/-/g, "_"),
    "folder",
    { allowReserved: true }
  );

  const endpointValueType =
    config?.endpoints?.value?.type === "object" ? "object" : "string";

  // Generate based on type
  switch (clientType) {
    case "fetch":
      clientContent = generateFetchClient(
        endpoints,
        clientConfig,
        isFolderSplit,
        endpointValueType
      );
      // Update the import paths
      clientContent = clientContent
        .replace(`} from '../types';`, `} from '${safeTypesImportPath}';`)
        .replace(`} from '../endpoints';`, `} from '${safeEndpointsImportPath}';`);
      await writeClientFile(
        path.join(outputDir, "client.ts"),
        clientContent,
        config,
        sink
      );
      log.log(`  ✅ client.ts`);
      break;

    case "axios":
      clientContent = generateAxiosClient(
        endpoints,
        clientConfig,
        isFolderSplit,
        endpointValueType
      );
      // Update the import paths
      clientContent = clientContent
        .replace(`} from '../types';`, `} from '${safeTypesImportPath}';`)
        .replace(`} from '../endpoints';`, `} from '${safeEndpointsImportPath}';`);
      await writeClientFile(
        path.join(outputDir, "client.ts"),
        clientContent,
        config,
        sink
      );
      log.log(`  ✅ client.ts`);
      break;

    case "react-query":
      // Generate axios client first
      clientContent = generateAxiosClient(
        endpoints,
        clientConfig,
        isFolderSplit,
        endpointValueType
      );
      // Update the import paths
      clientContent = clientContent
        .replace(`} from '../types';`, `} from '${safeTypesImportPath}';`)
        .replace(`} from '../endpoints';`, `} from '${safeEndpointsImportPath}';`);
      await writeClientFile(
        path.join(outputDir, "client.ts"),
        clientContent,
        config,
        sink
      );
      log.log(`  ✅ client.ts`);

      // Then generate React Query hooks
      hooksContent = generateReactQueryHooks(endpoints, clientConfig);
      // Update the import paths
      hooksContent = hooksContent
        .replace(`} from '../types';`, `} from '${safeTypesImportPath}';`)
        .replace(`} from '../endpoints';`, `} from '${safeEndpointsImportPath}';`);

      // When folder-split, import from centralized clients
      if (isFolderSplit) {
        hooksContent = hooksContent.replace(
          `import apiClient from './client';`,
          `import { ${safeFolderNameIdent}Client as apiClient } from '../clients';`
        );
      }

      await writeClientFile(
        path.join(outputDir, "hooks.ts"),
        hooksContent,
        config,
        sink
      );
      log.log(`  ✅ hooks.ts`);
      break;

    case "swr":
      // Generate axios client first
      clientContent = generateAxiosClient(
        endpoints,
        clientConfig,
        isFolderSplit,
        endpointValueType
      );
      // Update the import paths
      clientContent = clientContent
        .replace(`} from '../types';`, `} from '${safeTypesImportPath}';`)
        .replace(`} from '../endpoints';`, `} from '${safeEndpointsImportPath}';`);
      await writeClientFile(
        path.join(outputDir, "client.ts"),
        clientContent,
        config,
        sink
      );
      log.log(`  ✅ client.ts`);

      // Then generate SWR hooks
      hooksContent = generateSWRHooks(endpoints, clientConfig);
      // Update the import paths
      hooksContent = hooksContent
        .replace(`} from '../types';`, `} from '${safeTypesImportPath}';`)
        .replace(`} from '../endpoints';`, `} from '${safeEndpointsImportPath}';`);

      // When folder-split, import from centralized clients
      if (isFolderSplit) {
        hooksContent = hooksContent.replace(
          `import apiClient from './client';`,
          `import { ${safeFolderNameIdent}Client as apiClient } from '../clients';`
        );
      }

      await writeClientFile(
        path.join(outputDir, "hooks.ts"),
        hooksContent,
        config,
        sink
      );
      log.log(`  ✅ hooks.ts`);
      break;

    case "rtk-query":
      // For folder-split mode, use folder name as API name to ensure unique reducerPaths
      const folderApiConfig = isFolderSplit
        ? {
            ...clientConfig,
            rtkQuery: {
              ...clientConfig.rtkQuery,
              apiName: safeFolderNameIdent,
            },
          }
        : clientConfig;

      hooksContent = generateRTKQuery(
        endpoints,
        folderApiConfig,
        endpointValueType
      );
      // Update the import paths
      hooksContent = hooksContent
        .replace(`} from '../types';`, `} from '${safeTypesImportPath}';`)
        .replace(`} from '../endpoints';`, `} from '${safeEndpointsImportPath}';`);
      await writeClientFile(
        path.join(outputDir, "api.ts"),
        hooksContent,
        config,
        sink
      );
      log.log(`  ✅ api.ts`);
      break;

    default:
      throw new Error(`Unknown client type: ${clientType}`);
  }
};

/**
 * Generate root client aggregator that imports all folder clients
 *
 * Creates a centralized clients.ts file at the API root that imports all
 * individual folder client classes, instantiates them, and provides a
 * unified configuration function. Also creates a hooks.ts aggregator for
 * React Query and SWR.
 *
 * @param {string} outputDir - Root directory where clients.ts should be created
 * @param {string[]} folderNames - Array of folder names containing clients
 * @param {string} clientType - Type of client being generated
 * @param {IConfig} config - Full OpenAPI sync configuration
 * @returns {Promise<void>}
 * @throws {Error} When file generation or write operations fail
 *
 * @internal
 */
const generateRootAggregatorClient = async (
  outputDir: string,
  folderNames: string[],
  clientType: string,
  config: IConfig,
  sink: string[] = []
): Promise<void> => {
  const toSafeFolderIdent = (name: string) =>
    sanitizeTsIdentifier(name.replace(/-/g, "_"), "folder", {
      allowReserved: true,
    });

  // Special handling for RTK Query - generate apis.ts
  if (clientType === "rtk-query") {
    let apisContent = `// Generated RTK Query APIs\n`;
    apisContent += `// This file was auto-generated.\n`;
    apisContent += `// Aggregates all API slices for easy Redux store setup\n\n`;

    // Import all API slices
    folderNames.forEach((folderName) => {
      const safeFolderName = toSafeFolderIdent(folderName);
      apisContent += `import ${safeFolderName}Api from './${escapeSingleQuotedJsString(folderName)}/api';\n`;
    });

    apisContent += `\n// Export all API slices\n`;
    folderNames.forEach((folderName) => {
      const safeFolderName = toSafeFolderIdent(folderName);
      apisContent += `export { default as ${safeFolderName}Api } from './${escapeSingleQuotedJsString(folderName)}/api';\n`;
    });

    // Generate helper to configure store with minimal code
    apisContent += `\n/**\n`;
    apisContent += ` * Configure Redux store with all API slices\n`;
    apisContent += ` * \n`;
    apisContent += ` * @example\n`;
    apisContent += ` * import { configureStore } from '@reduxjs/toolkit';\n`;
    apisContent += ` * import { setupApiStore } from './apis';\n`;
    apisContent += ` * \n`;
    apisContent += ` * export const store = configureStore({\n`;
    apisContent += ` *   reducer: setupApiStore.reducer,\n`;
    apisContent += ` *   middleware: (getDefaultMiddleware) =>\n`;
    apisContent += ` *     getDefaultMiddleware().concat(setupApiStore.middleware),\n`;
    apisContent += ` * });\n`;
    apisContent += ` */\n`;
    apisContent += `export const setupApiStore = {\n`;
    apisContent += `  reducer: {\n`;
    folderNames.forEach((folderName) => {
      const safeFolderName = toSafeFolderIdent(folderName);
      apisContent += `    [${safeFolderName}Api.reducerPath]: ${safeFolderName}Api.reducer,\n`;
    });
    apisContent += `  },\n`;
    apisContent += `  middleware: [\n`;
    folderNames.forEach((folderName) => {
      const safeFolderName = toSafeFolderIdent(folderName);
      apisContent += `    ${safeFolderName}Api.middleware,\n`;
    });
    apisContent += `  ],\n`;
    apisContent += `};\n`;

    await writeClientFile(path.join(outputDir, "apis.ts"), apisContent, config, sink);

    return;
  }

  // Generate clients.ts that imports all clients
  let clientContent = `// Generated API Clients\n`;
  clientContent += `// This file was auto-generated.\n`;
  clientContent += `// Centralized client instances and configuration\n\n`;

  // Import all folder clients
  if (clientType === "fetch") {
    // For Fetch clients, import and re-export the default objects
    folderNames.forEach((folderName) => {
      const safeFolderName = toSafeFolderIdent(folderName);
      clientContent += `export { default as ${safeFolderName}Client } from './${escapeSingleQuotedJsString(folderName)}/client';\n`;
    });
  } else {
    // For Axios clients, import and re-export the classes
    folderNames.forEach((folderName) => {
      const safeFolderName = toSafeFolderIdent(folderName);
      const className = `${
        safeFolderName.charAt(0).toUpperCase() + safeFolderName.slice(1)
      }ApiClient`;
      clientContent += `import ${className} from './${escapeSingleQuotedJsString(folderName)}/client';\n`;
      clientContent += `export { ${className} };\n`;
    });

    // Create instances from classes
    clientContent += `\n// Create client instances\n`;
    folderNames.forEach((folderName) => {
      const safeFolderName = toSafeFolderIdent(folderName);
      const className = `${
        safeFolderName.charAt(0).toUpperCase() + safeFolderName.slice(1)
      }ApiClient`;
      clientContent += `export const ${safeFolderName}Client = new ${className}();\n`;
    });
  }

  // For Fetch, import the clients again for the aggregate object
  if (clientType === "fetch") {
    clientContent += `\n// Import clients for aggregation\n`;
    folderNames.forEach((folderName) => {
      const safeFolderName = toSafeFolderIdent(folderName);
      clientContent += `import ${safeFolderName}_client from './${escapeSingleQuotedJsString(folderName)}/client';\n`;
    });
  }

  clientContent += `\n// Aggregate all client instances\n`;
  clientContent += `export const clients = {\n`;
  folderNames.forEach((folderName) => {
    const safeFolderName = toSafeFolderIdent(folderName);
    if (clientType === "fetch") {
      clientContent += `  ${safeFolderName}: ${safeFolderName}_client,\n`;
    } else {
      clientContent += `  ${safeFolderName}: ${safeFolderName}Client,\n`;
    }
  });
  clientContent += `};\n\n`;

  // Generate centralized configuration functions
  if (clientType === "axios") {
    clientContent += `\n/**\n`;
    clientContent += ` * Configure all API clients at once\n`;
    clientContent += ` * @param config - Configuration to apply to all clients\n`;
    clientContent += ` */\n`;
    clientContent += `export const configureAllClients = (config: {\n`;
    clientContent += `  baseURL?: string;\n`;
    clientContent += `  headers?: Record<string, string>;\n`;
    clientContent += `  timeout?: number;\n`;
    clientContent += `}) => {\n`;
    folderNames.forEach((folderName) => {
      const safeFolderName = toSafeFolderIdent(folderName);
      clientContent += `  ${safeFolderName}Client.updateConfig(config);\n`;
    });
    clientContent += `};\n\n`;
  } else if (clientType === "fetch") {
    clientContent += `\n/**\n`;
    clientContent += ` * Configure all API clients at once\n`;
    clientContent += ` * @param config - Configuration to apply to all clients\n`;
    clientContent += ` */\n`;
    clientContent += `export const configureAllClients = (config: {\n`;
    clientContent += `  baseURL?: string;\n`;
    clientContent += `  headers?: Record<string, string>;\n`;
    clientContent += `  auth?: { token?: string };\n`;
    clientContent += `}) => {\n`;
    folderNames.forEach((folderName) => {
      const safeFolderName = toSafeFolderIdent(folderName);
      clientContent += `  ${safeFolderName}_client.setApiConfig(config);\n`;
    });
    clientContent += `};\n\n`;
  }

  clientContent += `// Example usage:\n`;
  clientContent += `// import { configureAllClients, clients } from './clients';\n`;
  clientContent += `//\n`;
  clientContent += `// // Configure all clients at once\n`;
  clientContent += `// configureAllClients({\n`;
  clientContent += `//   baseURL: 'https://api.example.com',\n`;
  clientContent += `//   timeout: 10000,\n`;
  clientContent += `// });\n`;
  clientContent += `//\n`;
  clientContent += `// // Use specific client\n`;
  clientContent += `// const data = await clients.${
    folderNames[0] ? toSafeFolderIdent(folderNames[0]) : "default"
  }.someMethod(...);\n`;

  await writeClientFile(
    path.join(outputDir, "clients.ts"),
    clientContent,
    config,
    sink
  );

  // Generate hooks.ts aggregator if using React Query or SWR
  if (clientType === "react-query" || clientType === "swr") {
    let hooksContent = `// Generated Hooks Aggregator\n`;
    hooksContent += `// This file was auto-generated.\n`;
    hooksContent += `// Aggregates all folder-split hooks\n\n`;

    folderNames.forEach((folderName) => {
      hooksContent += `export * from './${escapeSingleQuotedJsString(folderName)}/hooks';\n`;
    });

    hooksContent += `\n// Example usage:\n`;
    hooksContent += `// import { useGetSomething } from './hooks';\n`;

    await writeClientFile(
      path.join(outputDir, "hooks.ts"),
      hooksContent,
      config,
      sink
    );
  }
};

// ─────────────────────────────────────────────────────────────────────────────
// Dry-run helper — compute planned file paths without writing
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Compute the list of client file paths that *would* be written by
 * {@link generateClients} without actually writing any files to disk.
 *
 * Useful for dry-run output and size estimation.
 *
 * @param endpoints - Filtered endpoint list
 * @param config - Full OpenAPI sync configuration
 * @param clientConfig - Client generation configuration
 * @param apiName - Name of the API being generated
 * @param outputFolder - Base output folder path
 * @returns Array of absolute file paths that would be created
 *
 * @public
 */
export const dryRunClientFiles = (
  endpoints: EndpointInfo[],
  config: IConfig,
  clientConfig: IConfigClientGeneration,
  apiName: string,
  outputFolder: string
): string[] => {
  const filteredEndpoints = filterEndpoints(endpoints, clientConfig);
  if (filteredEndpoints.length === 0) return [];

  const rawType = clientConfig.type || "fetch";
  const clientType = rawType === "next-fetch" ? "fetch" : rawType;
  const apiFolderPath = path.join(outputFolder, apiName);

  const isFolderSplitEnabled = !!(
    config?.folderSplit &&
    (config.folderSplit.byTags || config.folderSplit.customFolder)
  );

  const files: string[] = [];

  if (isFolderSplitEnabled) {
    // Collect unique folder names
    const folderNames: string[] = [];
    const seen = new Set<string>();
    for (const ep of filteredEndpoints) {
      const folder = (() => {
        if (config?.folderSplit?.customFolder) {
          const cf = config.folderSplit.customFolder({
            method: ep.method,
            path: ep.path,
            tags: ep.tags,
            operationId: ep.operationId,
            summary: ep.summary,
          });
          if (cf) return validateCustomFolderPath(cf);
        }
        if (config?.folderSplit?.byTags && ep.tags && ep.tags.length > 0) {
          return validateFolderSegment(ep.tags[0], "tag");
        }
        return "default";
      })();
      if (!seen.has(folder)) { seen.add(folder); folderNames.push(folder); }
    }

    const resolvedApiFolderPath = path.resolve(apiFolderPath);
    for (const folderName of folderNames) {
      assertPathWithinBase(
        resolvedApiFolderPath,
        path.resolve(resolvedApiFolderPath, folderName),
        "folderSplit dry-run directory"
      );
      const tagDir = path.join(apiFolderPath, folderName);
      if (clientType === "rtk-query") {
        files.push(path.join(tagDir, "api.ts"));
      } else if (clientType === "react-query" || clientType === "swr") {
        files.push(path.join(tagDir, "client.ts"));
        files.push(path.join(tagDir, "hooks.ts"));
      } else {
        files.push(path.join(tagDir, "client.ts"));
      }
    }

    // Root aggregator
    if (clientType === "rtk-query") {
      files.push(path.join(apiFolderPath, "apis.ts"));
    } else {
      files.push(path.join(apiFolderPath, "clients.ts"));
      if (clientType === "react-query" || clientType === "swr") {
        files.push(path.join(apiFolderPath, "hooks.ts"));
      }
    }
  } else {
    // Non-split mode
    if (clientType === "rtk-query") {
      files.push(path.join(apiFolderPath, "api.ts"));
    } else if (clientType === "react-query" || clientType === "swr") {
      files.push(path.join(apiFolderPath, "clients.ts"));
      files.push(path.join(apiFolderPath, "hooks.ts"));
    } else {
      files.push(path.join(apiFolderPath, "clients.ts"));
    }
  }

  return files;
};

/**
 * Get endpoint name from config or use default
 *
 * Determines the function name for a generated endpoint method. Uses custom
 * name formatting if configured, falls back to snake_case or camelCase based
 * on configuration, and ultimately falls back to the provided default name.
 *
 * @param {string} method - HTTP method (GET, POST, etc.)
 * @param {string} path - API endpoint path
 * @param {string} summary - OpenAPI operation summary
 * @param {string} operationId - OpenAPI operation ID
 * @param {string[]} [tags] - OpenAPI tags associated with the endpoint
 * @param {IConfigClientGeneration} config - Client generation configuration
 * @param {string} defaultName - Default name to use if no custom formatting applies
 * @returns {string} The determined function name for the endpoint
 *
 * @public
 */
export const getClientFunctionName = (
  method: string,
  path: string,
  summary: string,
  operationId: string,
  tags: string[] | undefined,
  config: IConfigClientGeneration,
  defaultName: string
): string => {
  // Try custom format function first
  if (config.name?.format) {
    const customName = config.name.format(
      {
        method: method as any,
        path,
        summary,
        operationId,
        tags,
      },
      defaultName
    );
    if (customName) return customName;
  }

  // Use operation ID if configured
  if (config.name?.useOperationId && operationId) {
    return operationId;
  }

  // Apply prefix and suffix
  let name = defaultName;
  if (config.name?.prefix) {
    name = config.name.prefix + name;
  }
  if (config.name?.suffix) {
    name = name + config.name.suffix;
  }

  return name;
};
