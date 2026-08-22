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
};

export default nextConfig;
