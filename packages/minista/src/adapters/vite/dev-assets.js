// @ts-check

import { normalizePath } from "vite"

/**
 * Register a generated file referenced by a dev HTML hook that runs after
 * Vite has collected the document's asset references.
 * @param {import("vite").ViteDevServer} server
 * @param {string} file Absolute path of the generated output.
 */
export function registerViteDevAsset(server, file) {
  if (server.config.server.fs.strict !== "extended") return
  server.environments.client.addSafeModule?.(normalizePath(file))
}
