import type { Metadata, Viewport } from "next";
import "@fontsource/archivo/600.css";
import "@fontsource/archivo/700.css";
import "@fontsource/archivo/800.css";
import "@fontsource/ibm-plex-sans/400.css";
import "@fontsource/ibm-plex-sans/500.css";
import "@fontsource/ibm-plex-sans/600.css";
import "@fontsource/ibm-plex-sans/700.css";
import "@fontsource/ibm-plex-mono/400.css";
import "@fontsource/ibm-plex-mono/500.css";
import "@fontsource/ibm-plex-mono/600.css";
import "./globals.css";
import Navbar from "@/components/Navbar";
import Footer from "@/components/Footer";
import ThemeProvider from "@/components/ThemeProvider";

export const viewport: Viewport = {
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#F5F3EE" },
    { media: "(prefers-color-scheme: dark)", color: "#111110" },
  ],
};

export const metadata: Metadata = {
  metadataBase: new URL("https://openapi-sync.com"),
  title:
    "OpenAPI Sync — Compile OpenAPI Specs into Typed Clients, Schemas & Lockfiles",
  description:
    "Compile OpenAPI 3.0, 3.1, and Swagger 2.0 specifications into TypeScript types, six typed API clients (Fetch, Next.js Fetch, Axios, React Query, SWR, RTK Query), runtime validation schemas (Zod, Yup, Joi), Python dataclasses, deterministic SHA-256 lockfiles, breaking-change CI diffing, and an 11-tool MCP server.",
  keywords: [
    "openapi",
    "swagger",
    "typescript",
    "api",
    "codegen",
    "type generation",
    "rest api",
    "documentation",
    "api client",
    "fetch",
    "next-fetch",
    "axios",
    "react-query",
    "swr",
    "rtk-query",
    "redux toolkit",
    "tanstack query",
    "type-safe",
    "hooks",
    "validation",
    "zod",
    "yup",
    "joi",
    "mcp",
    "openapi diff",
  ],
  icons: {
    icon: [
      { url: "/favicon.svg", type: "image/svg+xml" },
      { url: "/favicon.png", type: "image/png", sizes: "512x512" },
      { url: "/favicon.ico", sizes: "any" },
    ],
    shortcut: "/favicon.ico",
    apple: [
      { url: "/apple-touch-icon.png", sizes: "180x180", type: "image/png" },
    ],
  },
  openGraph: {
    title: "OpenAPI Sync — Specification-Driven Codegen & Contract Guardrails",
    description:
      "Compile OpenAPI specifications into TypeScript types, six typed API clients, runtime validation schemas, Python dataclasses, SHA-256 lockfiles, and an 11-tool MCP server.",
    url: "https://openapi-sync.com",
    siteName: "OpenAPI Sync",
    images: [
      {
        url: "/og-image.png",
        width: 1200,
        height: 630,
        alt: "OpenAPI Sync — Specification-Driven Codegen",
      },
    ],
    locale: "en_US",
    type: "website",
  },
  twitter: {
    card: "summary_large_image",
    title: "OpenAPI Sync — Specification-Driven Codegen & Contract Guardrails",
    description:
      "Compile OpenAPI specs into TypeScript types, six typed clients, runtime validators, SHA-256 lockfiles, and an 11-tool MCP server.",
    images: ["/og-image.png"],
  },
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en" suppressHydrationWarning>
      <body className="font-sans antialiased bg-[var(--bg)] text-[var(--ink)] selection:bg-[var(--accent)] selection:text-[#FDFCF9]">
        <ThemeProvider>
          <Navbar />
          <main>{children}</main>
          <Footer />
        </ThemeProvider>
      </body>
    </html>
  );
}
