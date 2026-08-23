import path from 'node:path';

/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  // @ufuq/scoring and the seed catalog are consumed as raw TypeScript source
  // from the workspace, so they must be transpiled rather than treated as
  // prebuilt node_modules packages.
  transpilePackages: ['@ufuq/scoring', '@ufuq/database', '@ufuq/engine'],
  experimental: {
    externalDir: true, // allow imports from outside apps/web
  },
  // Without this, Next's file-tracing for the deployed serverless function
  // roots itself at apps/web and misses packages/* entirely — the build
  // succeeds locally but the deployed function throws "Cannot find module"
  // for @prisma/client's generated engine, cheerio, etc. at request time.
  outputFileTracingRoot: path.join(process.cwd(), '../../'),
};

export default nextConfig;
