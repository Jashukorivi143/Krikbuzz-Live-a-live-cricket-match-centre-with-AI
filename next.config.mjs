import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.dirname(fileURLToPath(import.meta.url));

/** @type {import("next").NextConfig} */
const nextConfig = {
  allowedDevOrigins: [
    "preview.vercel.run",
    "preview-check.vercel.run",
    "preview.p6.mlaiworld.com",
    "*.mlaiworld.com",
    "127.0.0.1",
    "localhost",
  ],
  turbopack: { root },
  outputFileTracingRoot: root,
  serverExternalPackages: ["better-sqlite3", "ws"],
  images: { unoptimized: true },
  poweredByHeader: false,
};

export default nextConfig;
