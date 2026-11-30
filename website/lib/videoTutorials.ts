// Centralized video tutorial configuration
// Self-hosted walkthrough MP4s live in /public/videos/*.mp4

export interface VideoTutorial {
  id: string;
  title: string;
  description: string;
  duration: string;
  src?: string; // Self-hosted MP4 path under /public
  poster?: string; // Self-hosted poster PNG path under /public
  videoId?: string; // Optional YouTube video ID fallback
  comingSoon?: boolean;
}

export const videoTutorials: Record<string, VideoTutorial> = {
  introduction: {
    id: "introduction",
    title: "Getting Started with OpenAPI Sync",
    description:
      "Learn the basics of OpenAPI Sync and how it can automate your API development workflow.",
    duration: "0:15",
    src: "/videos/introduction.mp4",
    poster: "/videos/introduction-poster.png",
    comingSoon: false,
  },
  installation: {
    id: "installation",
    title: "Installation & Setup",
    description:
      "Step-by-step guide to installing and configuring OpenAPI Sync in your project.",
    duration: "0:14",
    src: "/videos/installation.mp4",
    poster: "/videos/installation-poster.png",
    comingSoon: false,
  },
  quickStart: {
    id: "quick-start",
    title: "Quick Start Tutorial",
    description:
      "Get up and running with OpenAPI Sync in under 5 minutes with this quick start guide.",
    duration: "0:15",
    src: "/videos/quick-start.mp4",
    poster: "/videos/quick-start-poster.png",
    comingSoon: false,
  },
  basicConfig: {
    id: "basic-config",
    title: "Basic Configuration",
    description:
      "Learn how to configure OpenAPI Sync with JSON, TypeScript, or JavaScript config files.",
    duration: "0:15",
    src: "/videos/basic-config.mp4",
    poster: "/videos/basic-config-poster.png",
    comingSoon: false,
  },
  folderSplitting: {
    id: "folder-splitting",
    title: "Folder Splitting & Organization",
    description:
      "Organize your generated code by tags or custom logic for better project structure.",
    duration: "0:15",
    src: "/videos/folder-splitting.mp4",
    poster: "/videos/folder-splitting-poster.png",
    comingSoon: false,
  },
  validationSchemas: {
    id: "validation-schemas",
    title: "Runtime Validation with Zod, Yup & Joi",
    description:
      "Generate and use runtime validation schemas for type-safe API requests.",
    duration: "0:15",
    src: "/videos/validation-schemas.mp4",
    poster: "/videos/validation-schemas-poster.png",
    comingSoon: false,
  },
  customCode: {
    id: "custom-code",
    title: "Custom Code Preservation",
    description:
      "Learn how to add custom code that survives regeneration using special markers.",
    duration: "0:15",
    src: "/videos/custom-code.mp4",
    poster: "/videos/custom-code-poster.png",
    comingSoon: false,
  },
  endpointFiltering: {
    id: "endpoint-filtering",
    title: "Endpoint Filtering & Selection",
    description:
      "Filter endpoints by tags, paths, or regex patterns to control what gets generated.",
    duration: "0:15",
    src: "/videos/endpoint-filtering.mp4",
    poster: "/videos/endpoint-filtering-poster.png",
    comingSoon: false,
  },
  clientGenerationOverview: {
    id: "client-generation-overview",
    title: "API Client Generation Overview",
    description:
      "Introduction to generating fully-typed API clients from your OpenAPI specification.",
    duration: "0:16",
    src: "/videos/client-generation-overview.mp4",
    poster: "/videos/client-generation-overview-poster.png",
    comingSoon: false,
  },
  fetchClient: {
    id: "fetch-client",
    title: "Generating Fetch API Clients",
    description:
      "Generate native browser Fetch API clients with full TypeScript support and error handling.",
    duration: "0:16",
    src: "/videos/client-generation-overview.mp4",
    poster: "/videos/client-generation-overview-poster.png",
    comingSoon: false,
  },
  axiosClient: {
    id: "axios-client",
    title: "Generating Axios Clients",
    description:
      "Create Axios clients with interceptors, authentication, and custom configuration.",
    duration: "0:16",
    src: "/videos/client-generation-overview.mp4",
    poster: "/videos/client-generation-overview-poster.png",
    comingSoon: false,
  },
  reactQuery: {
    id: "react-query",
    title: "React Query / TanStack Query Hooks",
    description:
      "Generate React Query hooks for queries and mutations with full type safety.",
    duration: "0:16",
    src: "/videos/client-generation-overview.mp4",
    poster: "/videos/client-generation-overview-poster.png",
    comingSoon: false,
  },
  swrHooks: {
    id: "swr-hooks",
    title: "SWR Hooks Generation",
    description:
      "Create SWR hooks for data fetching with automatic caching and revalidation.",
    duration: "0:16",
    src: "/videos/client-generation-overview.mp4",
    poster: "/videos/client-generation-overview-poster.png",
    comingSoon: false,
  },
  rtkQuery: {
    id: "rtk-query",
    title: "RTK Query API Slices",
    description:
      "Generate Redux Toolkit Query API slices for seamless Redux integration.",
    duration: "0:16",
    src: "/videos/client-generation-overview.mp4",
    poster: "/videos/client-generation-overview-poster.png",
    comingSoon: false,
  },
  cliUsage: {
    id: "cli-usage",
    title: "CLI Commands & Options",
    description:
      "Master the OpenAPI Sync CLI with all available commands and options.",
    duration: "0:16",
    src: "/videos/cli-usage.mp4",
    poster: "/videos/cli-usage-poster.png",
    comingSoon: false,
  },
  programmaticUsage: {
    id: "programmatic-usage",
    title: "Programmatic API Usage",
    description:
      "Use OpenAPI Sync programmatically in your Node.js scripts and build tools.",
    duration: "0:15",
    src: "/videos/programmatic-usage.mp4",
    poster: "/videos/programmatic-usage-poster.png",
    comingSoon: false,
  },
  advancedConfig: {
    id: "advanced-config",
    title: "Advanced Configuration & Customization",
    description:
      "Deep dive into advanced configuration options, custom naming, and transformations.",
    duration: "0:15",
    src: "/videos/basic-config.mp4",
    poster: "/videos/basic-config-poster.png",
    comingSoon: false,
  },
  troubleshooting: {
    id: "troubleshooting",
    title: "Common Issues & Troubleshooting",
    description:
      "Learn how to debug and resolve common issues when using OpenAPI Sync.",
    duration: "0:15",
    src: "/videos/troubleshooting.mp4",
    poster: "/videos/troubleshooting-poster.png",
    comingSoon: false,
  },
};

// Helper function to get video tutorial by ID
export function getVideoTutorial(id: string): VideoTutorial | undefined {
  return videoTutorials[id];
}

// Get all video tutorials
export function getAllVideoTutorials(): VideoTutorial[] {
  return Object.values(videoTutorials);
}

// Get available (published) video tutorials
export function getAvailableVideos(): VideoTutorial[] {
  return Object.values(videoTutorials).filter((video) => !video.comingSoon);
}

// Get coming soon video tutorials
export function getComingSoonVideos(): VideoTutorial[] {
  return Object.values(videoTutorials).filter((video) => video.comingSoon);
}
