import fs from "node:fs/promises"
import path from "node:path"
import { afterEach, expect, test } from "vitest"
import { pluginSsg } from "../../src/node.js"
import { ViteAppBuilderAdapter } from "../../src/adapters/vite/app-builder.js"
import { attachViteBuildSession, createViteBuildSession } from "../../src/adapters/vite/build-session.js"
import { ViteDevServerAdapter } from "../../src/adapters/vite/dev-server.js"
import { runMinista } from "../../src/cli/utils/command.js"
import { devFileServingModes } from "../helpers/vite-dev-fs.js"

/** @type {string[]} */
const roots = []
const page = `export default function Page() { return <html><head>
  <link rel="stylesheet" href="/css/reset.css" />
  <script src="/js/legacy.js" />
  <link rel="stylesheet" href="/src/style.css" />
  <script type="module" src="/src/client.js?v=1#start" />
</head><body><h1>SSG entries</h1></body></html> }`

/** @param {boolean} [legacy] */
async function fixture(legacy = false) {
  const parent = path.resolve(import.meta.dirname, "../.tmp")
  await fs.mkdir(parent, { recursive: true })
  const root = await fs.mkdtemp(path.join(parent, "ssg-entry-"))
  roots.push(root)
  for (const dir of ["src/pages", "public/css", "public/js"]) {
    await fs.mkdir(path.join(root, dir), { recursive: true })
  }
  const config = `{ plugins: [pluginSsg()], build: {
    rolldownOptions: { output: { entryFileNames: 'assets/[name].js', assetFileNames: 'assets/[name][extname]' } }
  } }`
  await Promise.all(Object.entries({
    "package.json": '{"type":"module"}',
    "vite.config.js": `import {pluginSsg} from 'minista'; export default ${legacy ? `({isSsrBuild}) => (${config})` : config}`,
    "src/pages/index.jsx": page,
    "src/style.css": ".entry-style { color: blue }",
    "src/imported.css": ".entry-import { color: green }",
    "src/client.js": 'import "./imported.css"; console.log("entry-client")',
    "public/css/reset.css": "body { margin: 0 }",
    "public/js/legacy.js": 'console.log("public-legacy")',
  }).map(([file, content]) => fs.writeFile(path.join(root, file), content)))
  return root
}
/** @param {string} root @param {string} file */
function read(root, file) { return fs.readFile(path.join(root, file), "utf8") }

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => fs.rm(root, { recursive: true, force: true })))
})

test.each(["app", "legacy", "external"])("SSG alone bundles entries alongside public CSS/JS (%s)", async (mode) => {
  const root = await fixture(mode === "legacy")
  await runMinista(["build", root, "--base", "/test/", "--logLevel", "silent", ...(mode === "external" ? ["--minify", "false"] : [])])
  const html = await read(root, "dist/index.html")
  expect(html.match(/href="\/test\/css\/reset.css"/g)).toHaveLength(1)
  expect(html).toContain('src="/test/js/legacy.js"')
  expect(html).toContain('href="/test/assets/style.css"')
  expect(html).toContain('href="/test/assets/client.css"')
  expect(html).toContain('src="/test/assets/client.js?v=1#start"')
  expect(await read(root, "dist/css/reset.css")).toBe(await read(root, "public/css/reset.css"))
  expect(await read(root, "dist/js/legacy.js")).toBe(await read(root, "public/js/legacy.js"))
  expect(await read(root, "dist/assets/client.js")).toContain("entry-client")
  const manifest = JSON.parse(await read(root, "node_modules/.minista/manifest.json"))
  const outputs = manifest.artifacts.filter((/** @type {{owner: string}} */ a) => a.owner === "feature:entry")
  expect(outputs.map((/** @type {{output?: {fileName: string}}} */ a) => a.output?.fileName)).toEqual(expect.arrayContaining(["assets/client.js", "assets/style.css", "assets/client.css"]))
  expect(outputs.some((/** @type {{source: string}} */ a) => /reset|legacy/.test(a.source))).toBe(false)
}, 60_000)

test("SSG preserves shared CSS and links only emitted stylesheets", async () => {
  const root = await fixture()
  const theme = path.join(root, "node_modules/fixture-theme")
  await fs.mkdir(theme, { recursive: true })
  await Promise.all(Object.entries({
    "node_modules/fixture-theme/package.json": '{"name":"fixture-theme","exports":{"./theme.css":"./theme.css"}}',
    "node_modules/fixture-theme/theme.css": ".fixture-theme { color: purple }",
    "src/pages/index.jsx": `import "../render.css";\n${page.replace("</head>", `  <script type="module" src="/src/second.js" />
  <script type="module" src="/src/empty.js" />
  <link rel="stylesheet" href="/src/empty-entry.css" />
</head>`)}`,
    "src/render.css": '@import "fixture-theme/theme.css";',
    "src/shared.css": ".shared-style { color: red }",
    "src/shared.js": 'import "./shared.css"; export const label = "shared"',
    "src/client.js": 'import { label } from "./shared.js"; import "./imported.css"; console.log(label, "first")',
    "src/second.js": 'import { label } from "./shared.js"; console.log(label, "second")',
    "src/empty.js": 'import "./empty.css"; console.log("empty-style-entry")',
    "src/empty.css": "/* no styles */",
    "src/empty-entry.css": "/* no styles */",
  }).map(([file, content]) => fs.writeFile(path.join(root, file), content)))

  await runMinista(["build", root, "--base", "/test/", "--logLevel", "silent"])
  const html = await read(root, "dist/index.html")
  const styles = [...html.matchAll(/<link\b[^>]*\bhref="\/test\/([^"?#]+\.css)"/g)].map((match) => match[1])
  expect(styles).toContain("assets/empty-entry.css")
  expect(html).toContain('src="/test/assets/empty.js"')
  const css = (await Promise.all(styles.map((file) => read(root, `dist/${file}`)))).join("\n")
  expect(css).toContain(".fixture-theme")
  expect(css.match(/\.shared-style/g)).toHaveLength(1)
  expect(css).toContain(".entry-import")
  expect(css.indexOf(".shared-style")).toBeLessThan(css.indexOf(".entry-import"))
})

test("SSG resolves a custom public directory relative to each output page", async () => {
  const root = await fixture()
  await fs.rename(path.join(root, "public"), path.join(root, "static-files"))
  await fs.writeFile(path.join(root, "static-files/logo.svg"), '<svg xmlns="http://www.w3.org/2000/svg"/>')
  await fs.writeFile(path.join(root, "static-files/app.js"), 'console.log("public-app")')
  await fs.writeFile(path.join(root, "app.js"), 'console.log("source-app")')
  const source = page.replace("<h1>SSG entries</h1>", `<h1>SSG entries</h1>
    <img src="/logo.svg?v=1#mark" /><a href="/logo.svg">Download</a>
    <script type="module" src="/app.js" />
    <div style={{backgroundImage:'url(/logo.svg)'}} />`)
  await fs.writeFile(path.join(root, "src/pages/index.jsx"), source)
  await fs.mkdir(path.join(root, "src/pages/demos"))
  await fs.writeFile(path.join(root, "src/pages/demos/index.jsx"), source)
  await new ViteAppBuilderAdapter().build({
    root, configFile: false, plugins: [pluginSsg()], logLevel: "silent", base: "", publicDir: "static-files",
  })
  for (const [file, prefix] of [["index.html", ""], ["demos/index.html", "../"]]) {
    const html = await read(root, `dist/${file}`)
    expect(html).toContain(`src="${prefix}logo.svg?v=1#mark"`)
    expect(html).toContain(`href="${prefix}logo.svg"`)
    expect(html).toContain(`href="${prefix}css/reset.css"`)
    expect(html).toContain(`src="${prefix}js/legacy.js"`)
    expect(html).toContain(`background-image:url(${prefix}logo.svg)`)
    expect(html).toMatch(new RegExp(`src="${prefix.replaceAll(".", "\\.")}assets/app-[^\"]+\\.js"`))
  }
  expect(await read(root, "dist/app.js")).toContain("public-app")
}, 60_000)

test("SSG analyzes entries once and isolates reused plugins between builds and roots", async () => {
  const root = await fixture()
  const other = await fixture()
  await fs.writeFile(path.join(other, "src/pages/index.jsx"), 'export default function Page() { return <h1>No entry</h1> }')
  const plugins = [pluginSsg()]
  /** @param {string} target */
  async function build(target) {
    const session = createViteBuildSession()
    await new ViteAppBuilderAdapter().build(attachViteBuildSession({
      root: target, configFile: false, plugins, logLevel: "silent",
    }, session))
    const events = session.state.compatibilityTraces ?? []
    expect(events.filter((event) => event.feature === "feature:entry" && event.phase === "analyze" && event.type === "feature:start")).toHaveLength(1)
    expect(events.some((event) => event.scope === "entry:bundle" && event.phase === "analyze")).toBe(false)
  }
  await build(root)
  expect(await read(root, "dist/index.html")).not.toContain("/src/client.js")
  await build(other)
  expect(await read(other, "dist/index.html")).not.toContain("assets/")
  await fs.writeFile(path.join(root, "src/pages/index.jsx"), 'export default function Page() { return <h1>Removed entry</h1> }')
  await build(root)
  const manifest = JSON.parse(await read(root, "node_modules/.minista/manifest.json"))
  expect(manifest.artifacts.some((/** @type {{owner: string}} */ a) => a.owner === "feature:entry")).toBe(false)
}, 60_000)

test.each(devFileServingModes)("SSG serves source entries and public CSS/JS in dev (fs.strict: %s)", async (strict) => {
  const root = await fixture()
  const running = await new ViteDevServerAdapter().start({
    root, configFile: path.join(root, "vite.config.js"), logLevel: "silent", base: "/test/",
    server: {
      host: "127.0.0.1", port: 0, strictPort: true,
      fs: strict === "extended" ? { strict, allow: [] } : undefined,
    },
  }, { printUrls: false, bindShortcuts: false })
  try {
    const address = running.server.httpServer?.address()
    if (!address || typeof address === "string") throw new Error("No dev server address")
    const origin = `http://127.0.0.1:${address.port}/test`
    const response = await fetch(origin + "/", { signal: AbortSignal.timeout(10_000) })
    const html = await response.text()
    expect(response.status, html).toBe(200)
    expect(html).toContain('src="/test/src/client.js?v=1#start"')
    expect(html).toContain('href="/test/src/style.css"')
    expect(html).toContain('href="/test/css/reset.css"')
    expect(html).toContain('src="/test/js/legacy.js"')
    expect(html).not.toContain("/test/test/")
    for (const [url, content] of [["/css/reset.css", "margin: 0"], ["/js/legacy.js", "public-legacy"], ["/src/style.css", "entry-style"], ["/src/client.js?v=1", "entry-client"]]) {
      const asset = await fetch(origin + url, { signal: AbortSignal.timeout(10_000) })
      expect(asset.status).toBe(200)
      expect(await asset.text()).toContain(content)
    }
  } finally {
    await running.close()
  }
}, 60_000)
