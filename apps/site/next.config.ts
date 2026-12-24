import type { NextConfig } from "next";

/** Plain files, for any place that serves them. Nothing here talks to a server of Hirz. */
const config: NextConfig = {
  output: "export",
  // A folder with an index.html is found by every file server.
  trailingSlash: true,
  reactStrictMode: true,
  transpilePackages: ["@hirz/contracts"],
  images: { unoptimized: true },
};
export default config;
