import fs from "node:fs/promises"
import path from "node:path"
import { expect, test, vi } from "vitest"
import { ViteDevServerAdapter } from "../../src/adapters/vite/dev-server.js"
import { pluginSsg } from "../../src/plugins/ssg/index.js"
import { devFileServingModes } from "../helpers/vite-dev-fs.js"

test.each(devFileServingModes)("serves and refreshes render-imported CSS under a base (fs.strict: %s)", async (strict) => {
  const temp = path.resolve("packages/minista/test/.tmp")
  await fs.mkdir(temp, { recursive: true })
  const root = await fs.mkdtemp(path.join(temp, "dev-styles-"))
  let running
  /** @type {import("vitest").MockInstance | undefined} */
  let hotSend
  try {
    await fs.mkdir(path.join(root, "src/pages"), { recursive: true })
    await fs.mkdir(path.join(root, "node_modules/fixture-theme"), { recursive: true })
    await fs.writeFile(path.join(root, "node_modules/fixture-theme/package.json"),
      '{"name":"fixture-theme","exports":{"./theme.css":"./theme.css"}}')
    await fs.writeFile(path.join(root, "node_modules/fixture-theme/theme.css"),
      ':root { --fixture-theme: blue; }')
    await fs.writeFile(path.join(root, "src/pages/index.jsx"),
      'import { createElement } from "react"; import styles from "./style.module.css"; export default () => createElement("p", { className: styles.label }, "Styled")')
    await fs.writeFile(path.join(root, "src/pages/style.module.css"),
      '@import "fixture-theme/theme.css"; .label { color: rgb(1, 2, 3); }')
    running = await new ViteDevServerAdapter().start({
      root, configFile: false, base: "/preview/", logLevel: "silent",
      plugins: [pluginSsg()],
      server: {
        host: "127.0.0.1", port: 0,
        fs: strict === "extended" ? { strict, allow: [] } : undefined,
      },
    }, { printUrls: false, bindShortcuts: false })
    const address = running.server.httpServer?.address()
    if (!address || typeof address === "string") throw new Error("Missing port")
    const origin = `http://127.0.0.1:${address.port}`
    const response = await fetch(`${origin}/preview/`)
    const html = await response.text()
    expect(response.status, html).toBe(200)
    const href = html.match(/href="([^"]+\?direct)"/)?.[1]
    expect(href).toBe("/preview/src/pages/style.module.css?direct")
    const css = await fetch(`${origin}${href}`)
    expect(css.status).toBe(200)
    expect(css.headers.get("content-type")).toContain("text/css")
    const className = html.match(/class="([^"]+)"/)?.[1]
    expect(className).toBeTruthy()
    const stylesheet = await css.text()
    expect(stylesheet).toContain(`.${className}`)
    expect(stylesheet).toContain("--fixture-theme: blue")

    hotSend = vi.spyOn(running.server.environments.client.hot, "send")
    await fs.writeFile(path.join(root, "src/pages/style.module.css"),
      '.label { color: rgb(7, 8, 9); }')
    await vi.waitFor(() => {
      expect(hotSend).toHaveBeenCalledWith("minista:full-reload", { paths: ["/"] })
    }, { timeout: 10_000 })
    const updated = await fetch(`${origin}/preview/`).then((response) => response.text())
    const updatedClassName = updated.match(/class="([^"]+)"/)?.[1]
    expect(updatedClassName).toBeTruthy()
    expect(updatedClassName).not.toBe(className)
    const updatedCss = await fetch(`${origin}${href}`).then((response) => response.text())
    expect(updatedCss).toContain(`.${updatedClassName}`)
    expect(updatedCss).toContain("rgb(7, 8, 9)")
    expect(updated).toContain(`href="${href}"`)
  } finally {
    hotSend?.mockRestore()
    await running?.close()
    await fs.rm(root, { recursive: true, force: true })
  }
}, 20_000)
