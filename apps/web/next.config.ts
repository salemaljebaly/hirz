import type { NextConfig } from "next";
import createNextIntlPlugin from "next-intl/plugin";

const config: NextConfig = {
  output: "standalone",
  // The commit in an image, and otherwise a name that Next.js makes up.
  generateBuildId: () => process.env.SOURCE_COMMIT || null,
  poweredByHeader: false,
  reactStrictMode: true,
  typedRoutes: true,
  transpilePackages: ["@hirz/contracts", "@hirz/permissions"],
  // Pictures are never made smaller here, so the program for that stays out, which is another one for every processor.
  images: { unoptimized: true },
  outputFileTracingExcludes: { "/**": ["../../node_modules/**/@img/**", "../../node_modules/**/sharp/**"] },
  outputFileTracingIncludes: { "/{docs,docs-text}/**": ["../../docs/**/*.md"] },
  rewrites: async () => [{ source: "/docs/:page*.md", destination: "/docs-text/:page*" }],
};
export default createNextIntlPlugin("./i18n/request.ts")(config);
