import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"

import { parse } from "node-html-parser"
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest"

import { ViteDevServerAdapter } from "../../src/adapters/vite/dev-server.js"
import { getViteBuildSession } from "../../src/adapters/vite/build-session.js"
import { pluginSsg } from "../../src/plugins/ssg/index.js"

const here = path.dirname(fileURLToPath(import.meta.url))
const packageDir = path.resolve(here, "../..")
const sourceFixtureDir = path.resolve(here, "../fixtures/compat-basic")
let fixtureDir = ""
let origin = ""
/** @type {import("../../src/adapters/vite/dev-server.js").ViteDevServerResult | undefined} */
let running
let html = ""
let cachedHtml = ""
let reloadClient = ""
/** @type {any} */
let search

describe("programmatic custom dev server", () => {
  beforeAll(async () => {
    const testTempDir = path.resolve(packageDir, "test/.tmp")
    await fs.promises.mkdir(testTempDir, { recursive: true })
    fixtureDir = await fs.promises.mkdtemp(
      path.resolve(testTempDir, "dev-server-"),
    )
    await Promise.all([
      fs.promises.copyFile(
        path.resolve(sourceFixtureDir, "package.json"),
        path.resolve(fixtureDir, "package.json"),
      ),
      fs.promises.copyFile(
        path.resolve(sourceFixtureDir, "vite.config.js"),
        path.resolve(fixtureDir, "vite.config.js"),
      ),
      fs.promises.cp(
        path.resolve(sourceFixtureDir, "src"),
        path.resolve(fixtureDir, "src"),
        { recursive: true },
      ),
    ])
    await fs.promises.writeFile(
      path.resolve(fixtureDir, "src/pages/other.jsx"),
      `let renders = 0
let staticDataRuns = 0
export function getStaticDataRuns() {
  return staticDataRuns
}
export async function getStaticData() {
  staticDataRuns += 1
  return { props: {} }
}
export default function Other() {
  renders += 1
  return <h1>Other renders: {renders}</h1>
}
`,
      "utf8",
    )
    await fs.promises.mkdir(path.resolve(fixtureDir, "src/layouts"), { recursive: true })
    await fs.promises.writeFile(path.resolve(fixtureDir, "src/layouts/index.jsx"),
      'import "./style.css"; export default function Layout({ children }) { return <>{children}</> }')
    await fs.promises.writeFile(path.resolve(fixtureDir, "src/layouts/style.css"),
      'body { color: rgb(1, 2, 3); }')
    await fs.promises.writeFile(path.resolve(fixtureDir, "src/components/styled.jsx"),
      'import styles from "./styled.module.css"; export default function Styled() { return <p className={styles.label}>Styled</p> }')
    await fs.promises.writeFile(path.resolve(fixtureDir, "src/components/styled.module.css"),
      '.label { color: rgb(4, 5, 6); }')
    const indexFile = path.resolve(fixtureDir, "src/pages/index.jsx")
    const indexSource = (await fs.promises.readFile(indexFile, "utf8")).replace(
      '<h1>Compatibility fixture</h1>',
      '<h1>Compatibility fixture</h1><Styled /><div><Svg src="/src/vector/label.svg" /></div>',
    )
    await fs.promises.mkdir(path.resolve(fixtureDir, "src/vector"))
    await fs.promises.writeFile(path.resolve(fixtureDir, "src/vector/label.svg"),
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 20"><text x="0" y="15">devvectorword</text></svg>',
    )
    await Promise.all([
      fs.promises.writeFile(
        indexFile,
        ('import Styled from "../components/styled.jsx";\n' + indexSource).replace(
          '<Image src="/src/assets/pixel.svg" alt="Pixel" width={2} height={2} />',
          `<Image src="/src/assets/pixel.svg" alt="Pixel" width={2} height={2} />
        <Image src="/src/assets/photo.svg" alt="Photo" width={2} height={2} />`,
        ),
        "utf8",
      ),
      fs.promises.writeFile(
        path.resolve(fixtureDir, "src/assets/photo.svg"),
        `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 2 2">
  <circle cx="1" cy="1" r="1" fill="#abcdef" />
</svg>
`,
        "utf8",
      ),
    ])

    running = await new ViteDevServerAdapter().start(
      {
        root: fixtureDir,
        configFile: path.resolve(fixtureDir, "vite.config.js"),
        logLevel: "silent",
        server: { host: "127.0.0.1", port: 0, strictPort: true },
      },
      { printUrls: false, bindShortcuts: false },
    )
    const address = running.server.httpServer?.address()
    if (!address || typeof address === "string") {
      throw new Error("Vite dev server did not expose a TCP address.")
    }
    origin = `http://127.0.0.1:${address.port}`
    const response = await fetch(`${origin}/`, {
      signal: AbortSignal.timeout(10_000),
    })
    html = await response.text()
    expect(response.status).toBe(200)
    const reloadClientPath = parse(html).querySelector('script[src*="html-proxy"]')
      ?.getAttribute("src")
    if (!reloadClientPath) {
      throw new Error("The targeted reload client was not injected.")
    }
    const reloadResponse = await fetch(new URL(reloadClientPath, origin), {
      signal: AbortSignal.timeout(10_000),
    })
    reloadClient = await reloadResponse.text()
    expect(reloadResponse.status, reloadClient).toBe(200)
    const cachedResponse = await fetch(
      `${origin}/`,
      { signal: AbortSignal.timeout(10_000) },
    )
    cachedHtml = await cachedResponse.text()
    expect(cachedResponse.status).toBe(200)
    const searchResponse = await fetch(
      `${origin}/@__minista_search_json`,
      { signal: AbortSignal.timeout(10_000) },
    )
    const searchBody = await searchResponse.text()
    expect(searchResponse.status, searchBody).toBe(200)
    search = JSON.parse(searchBody)
  }, 60_000)

  afterAll(async () => {
    await running?.close()
    if (fixtureDir) {
      await fs.promises.rm(fixtureDir, { recursive: true, force: true })
    }
  })

  test("owns middleware order with appType custom", () => {
    expect(running?.server.config.appType).toBe("custom")
    expect(html).toContain("<h1>Compatibility fixture</h1>")
    expect(html).toContain("/@vite/client")
    expect(html).not.toContain("/@__minista-ssg-assets")
    expect(html).toContain('rel="stylesheet" href="/src/assets/bundle.css?direct"')
    expect(reloadClient).toContain("minista:full-reload")
    expect(cachedHtml).toContain("<h1>Compatibility fixture</h1>")
    expect(cachedHtml).toContain("/@vite/client")
    expect(search.words).toEqual(
      expect.arrayContaining(["Compatibility", "fixture", "devvectorword"]),
    )
    const session = running
      ? getViteBuildSession(running.server.config)
      : undefined
    const scopes = session?.state?.compatibilityTraces?.map(({ scope }) => scope)
    expect(scopes).toEqual(expect.arrayContaining([
      "comment:dev",
      "image:dev",
      "island:dev",
      "search:dev",
      "sprite:dev",
      "ssg:dev-render",
      "svg:dev",
    ]))
    expect(session?.state?.compatibilityDocuments?.list().length).toBeGreaterThan(
      0,
    )
  })

  test("includes component CSS in initial HTML, scoped to the page and shared layout", async () => {
    const hrefs = [...html.matchAll(/<link[^>]+href="([^"]+\?direct)"/g)]
      .map((match) => match[1])
    expect(hrefs).toContain("/src/layouts/style.css?direct")
    expect(hrefs).toContain("/src/components/styled.module.css?direct")
    expect(hrefs.indexOf("/src/layouts/style.css?direct"))
      .toBeLessThan(hrefs.indexOf("/src/components/styled.module.css?direct"))
    const className = html.match(/class="([^"]+)">Styled<\/p>/)?.[1]
    expect(className).toBeTruthy()
    const css = await fetch(`${origin}/src/components/styled.module.css?direct`)
    expect(css.headers.get("content-type")).toContain("text/css")
    expect(await css.text()).toContain(`.${className}`)
    const other = await fetch(`${origin}/other`).then((response) => response.text())
    expect(other).toContain('/src/layouts/style.css?direct')
    expect(other).not.toContain('/src/components/styled.module.css?direct')
    expect(other).not.toContain('/src/assets/bundle.css?direct')
    expect(cachedHtml).toContain('/src/components/styled.module.css?direct')
  })

  test("refreshes component CSS and its rendered class after an edit", async () => {
    if (!running) throw new Error("The dev server is not running.")
    const hotSend = vi.spyOn(running.server.environments.client.hot, "send")
    try {
      await fs.promises.writeFile(path.resolve(fixtureDir, "src/components/styled.module.css"),
        '.label { color: rgb(7, 8, 9); }')
      await vi.waitFor(() => {
        expect(hotSend).toHaveBeenCalledWith("minista:full-reload", { paths: ["/"] })
      }, { timeout: 10_000 })
      const updated = await fetch(`${origin}/`).then((response) => response.text())
      const className = updated.match(/class="([^"]+)">Styled<\/p>/)?.[1]
      const css = await fetch(`${origin}/src/components/styled.module.css?direct`)
        .then((response) => response.text())
      expect(css).toContain(`.${className}`)
      expect(css).toContain("rgb(7, 8, 9)")
      expect(updated).toContain('/src/components/styled.module.css?direct')
    } finally {
      hotSend.mockRestore()
    }
  })

  test("invalidates the cached page snapshot after a source change", async () => {
    if (!running) throw new Error("The dev server is not running.")
    const hotSend = vi.spyOn(running.server.environments.client.hot, "send")
    const otherBefore = await fetch(`${origin}/other`, {
      signal: AbortSignal.timeout(10_000),
    }).then((response) => response.text())
    expect(otherBefore).toContain("<h1>Other renders: <!-- -->1</h1>")

    const pageFile = path.resolve(fixtureDir, "src/pages/index.jsx")
    const source = await fs.promises.readFile(pageFile, "utf8")
    await fs.promises.writeFile(
      pageFile,
      source.replace(
        "<h1>Compatibility fixture</h1>",
        "<h1>Compatibility updated</h1>",
      ),
      "utf8",
    )

    const deadline = Date.now() + 10_000
    while (Date.now() < deadline) {
      const response = await fetch(`${origin}/`, {
        signal: AbortSignal.timeout(10_000),
      })
      const updatedHtml = await response.text()
      if (updatedHtml.includes("<h1>Compatibility updated</h1>")) {
        const otherAfter = await fetch(`${origin}/other`, {
          signal: AbortSignal.timeout(10_000),
        }).then((response) => response.text())
        expect(otherAfter).toContain("<h1>Other renders: <!-- -->1</h1>")
        const otherModule = await /** @type {any} */ (
          running.server.environments.ssr
        ).runner.import(path.resolve(fixtureDir, "src/pages/other.jsx"))
        expect(otherModule.getStaticDataRuns()).toBe(1)
        expect(hotSend).toHaveBeenCalledWith(
          "minista:full-reload",
          { paths: ["/"] },
        )
        hotSend.mockRestore()
        return
      }
      await new Promise((resolve) => setTimeout(resolve, 50))
    }

    hotSend.mockRestore()
    throw new Error(
      "The dev page cache was not invalidated after a source change.",
    )
  }, 15_000)

  test("reloads only pages connected to a changed sprite artifact", async () => {
    if (!running) throw new Error("The dev server is not running.")
    const hotSend = vi.spyOn(running.server.environments.client.hot, "send")
    const spriteFile = path.resolve(fixtureDir, "src/assets/pixel.svg")
    const source = await fs.promises.readFile(spriteFile, "utf8")
    await fs.promises.writeFile(
      spriteFile,
      source.replace("#123456", "#654321"),
      "utf8",
    )

    const deadline = Date.now() + 10_000
    while (Date.now() < deadline) {
      const targetedReload = hotSend.mock.calls.find(
        ([event, payload]) =>
          event === "minista:full-reload" &&
          JSON.stringify(payload) === JSON.stringify({ paths: ["/"] }),
      )
      if (targetedReload) {
        expect(targetedReload[1]).not.toMatchObject({ paths: ["/other"] })
        hotSend.mockRestore()
        return
      }
      await new Promise((resolve) => setTimeout(resolve, 50))
    }

    hotSend.mockRestore()
    throw new Error("The changed sprite artifact did not target its page.")
  }, 15_000)

  test("reloads only pages connected to a changed image artifact", async () => {
    if (!running) throw new Error("The dev server is not running.")
    const hotSend = vi.spyOn(running.server.environments.client.hot, "send")
    const imageFile = path.resolve(fixtureDir, "src/assets/photo.svg")
    const source = await fs.promises.readFile(imageFile, "utf8")
    await fs.promises.writeFile(
      imageFile,
      source.replace("#abcdef", "#fedcba"),
      "utf8",
    )

    const deadline = Date.now() + 10_000
    while (Date.now() < deadline) {
      const targetedReload = hotSend.mock.calls.find(
        ([event, payload]) =>
          event === "minista:full-reload" &&
          JSON.stringify(payload) === JSON.stringify({ paths: ["/"] }),
      )
      if (targetedReload) {
        expect(targetedReload[1]).not.toMatchObject({ paths: ["/other"] })
        hotSend.mockRestore()
        return
      }
      await new Promise((resolve) => setTimeout(resolve, 50))
    }

    hotSend.mockRestore()
    throw new Error("The changed image artifact did not target its page.")
  }, 15_000)

  test.each([
    ["added.jsx", "/added", 'export default function Page() { return <h1>Added JSX page</h1> }', "Added JSX page"],
    ["nested/added.tsx", "/nested/added", 'export default function Page() { return <h1>Added TSX page</h1> }', "Added TSX page"],
    ["added.md", "/added", "# Added Markdown page\n", "Added Markdown page"],
    ["added.mdx", "/added", "# Added MDX page\n", "Added MDX page"],
    ["dynamic/[slug].jsx", "/dynamic/added", `export function getStaticData() {
  return [{ paths: { slug: "added" }, props: { title: "Added dynamic page" } }]
}
export default function Page({ title }) { return <h1>{title}</h1> }`, "Added dynamic page"],
  ])("discovers and removes %s without restarting", async (sourceFile, url, source, title) => {
    if (!running) throw new Error("The dev server is not running.")
    const hotSend = vi.spyOn(running.server.environments.client.hot, "send")
    const pageFile = path.resolve(fixtureDir, "src/pages", sourceFile)
    try {
      const missing = await fetch(`${origin}${url}`)
      expect(missing.status).toBe(404)
      await missing.text()
      await fs.promises.mkdir(path.dirname(pageFile), { recursive: true })
      await fs.promises.writeFile(pageFile, source, "utf8")

      await vi.waitFor(async () => {
        const response = await fetch(`${origin}${url}`)
        const body = await response.text()
        expect(response.status).toBe(200)
        expect(body).toContain(`<h1>${title}</h1>`)
      }, { timeout: 10_000, interval: 100 })
      expect(hotSend).toHaveBeenCalledWith({ type: "full-reload" })

      await fs.promises.unlink(pageFile)
      await vi.waitFor(async () => {
        const response = await fetch(`${origin}${url}`)
        await response.text()
        expect(response.status).toBe(404)
      }, { timeout: 10_000, interval: 100 })
    } finally {
      hotSend.mockRestore()
      await fs.promises.rm(pageFile, { force: true })
    }
  }, 25_000)
})

test("discovers custom page and layout sources from an initially empty project", async () => {
  const temp = path.resolve(packageDir, "test/.tmp")
  await fs.promises.mkdir(temp, { recursive: true })
  const root = await fs.promises.mkdtemp(path.join(temp, "dev-discovery-"))
  let running
  try {
    await fs.promises.writeFile(path.join(root, "package.json"), '{"type":"module"}')
    running = await new ViteDevServerAdapter().start({
      root, configFile: false, base: "/preview/", logLevel: "silent",
      plugins: [pluginSsg({
        src: ["/routes/**/*.jsx"], srcBases: ["routes"], layout: "/shell/layout.jsx",
      })],
      server: { host: "127.0.0.1", port: 0 },
    }, { printUrls: false, bindShortcuts: false })
    const address = running.server.httpServer?.address()
    if (!address || typeof address === "string") throw new Error("Missing port")
    const origin = `http://127.0.0.1:${address.port}/preview`
    const missing = await fetch(`${origin}/first`)
    await missing.text()
    expect(missing.status).toBe(404)

    const pageFile = path.join(root, "routes/first.jsx")
    const renamedFile = path.join(root, "routes/second.jsx")
    const layoutFile = path.join(root, "shell/layout.jsx")
    await fs.promises.mkdir(path.dirname(pageFile), { recursive: true })
    await fs.promises.writeFile(pageFile,
      'import { createElement } from "react"; export default () => createElement("h1", null, "Custom page")')
    await vi.waitFor(async () => {
      const response = await fetch(`${origin}/first`)
      const body = await response.text()
      expect(response.status).toBe(200)
      expect(body).toContain("<h1>Custom page</h1>")
    }, { timeout: 10_000, interval: 100 })

    await fs.promises.mkdir(path.dirname(layoutFile), { recursive: true })
    await fs.promises.writeFile(layoutFile,
      'import { createElement } from "react"; export default ({ children }) => createElement("main", null, children)')
    await vi.waitFor(async () => {
      const body = await fetch(`${origin}/first`).then((response) => response.text())
      expect(body).toContain("<main><h1>Custom page</h1></main>")
    }, { timeout: 10_000, interval: 100 })

    await fs.promises.rename(pageFile, renamedFile)
    await vi.waitFor(async () => {
      const previous = await fetch(`${origin}/first`)
      await previous.text()
      expect(previous.status).toBe(404)
      const response = await fetch(`${origin}/second`)
      const body = await response.text()
      expect(response.status).toBe(200)
      expect(body).toContain("<main><h1>Custom page</h1></main>")
    }, { timeout: 10_000, interval: 100 })

    await fs.promises.unlink(layoutFile)
    await vi.waitFor(async () => {
      const response = await fetch(`${origin}/second`)
      const body = await response.text()
      expect(response.status).toBe(200)
      expect(body).toContain("<h1>Custom page</h1>")
      expect(body).not.toContain("<main>")
    }, { timeout: 10_000, interval: 100 })
  } finally {
    await running?.close()
    await fs.promises.rm(root, { recursive: true, force: true })
  }
}, 45_000)
