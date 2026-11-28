import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { spawn } from "node:child_process"
import { fileURLToPath } from "node:url"

import { describe, expect, test } from "vitest"
import { version as viteVersion } from "vite"

const here = path.dirname(fileURLToPath(import.meta.url))
const packageDir = path.resolve(here, "../..")
const binFile = path.resolve(packageDir, "bin/minista.js")
const [viteMajor, viteMinor] = viteVersion.split(".").map(Number)

/** @param {string[]} args @param {string} [cwd] */
function runCli(args, cwd = packageDir) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [binFile, ...args], {
      cwd,
      env: { ...process.env, NO_COLOR: "1" },
      stdio: ["ignore", "pipe", "pipe"],
    })
    let stdout = ""
    let stderr = ""
    child.stdout.on("data", (chunk) => (stdout += chunk))
    child.stderr.on("data", (chunk) => (stderr += chunk))
    child.on("error", reject)
    child.on("close", (code) => resolve({ code, stdout, stderr }))
  })
}

describe("CLI diagnostic process contract", () => {
  test.skipIf(viteMajor === 8 && viteMinor < 4)("keeps the failing Vite plugin name in module and build diagnostics", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "minista-plugin-error-"))
    try {
      fs.mkdirSync(path.join(root, "src/pages"), { recursive: true })
      fs.writeFileSync(path.join(root, "src/pages/index.jsx"), "export default () => null")
      fs.writeFileSync(path.join(root, "vite.config.mjs"), `
        export default { server: { ws: false }, plugins: [{
          name: "fixture-plugin",
          transform(_code, id) {
            if (id.endsWith("/src/pages/index.jsx")) throw new Error("fixture transform failed")
          },
          configResolved(config) {
            if (config.command === "build") throw new Error("fixture build failed")
            if (config.mode === "failed-start") throw new Error("fixture dev startup failed")
          },
        }] }
      `)

      const check = await runCli(["check"], root)
      const dev = await runCli(["dev", "--mode", "failed-start"], root)
      const build = await runCli(["build", "--logLevel", "silent"], root)
      expect(check.code).toBe(1)
      expect(dev.code).toBe(1)
      expect(build.code).toBe(1)
      expect(check.stderr).toContain("[MINISTA_PAGE_MODULE_FAILED]")
      expect(check.stderr).toContain("[plugin fixture-plugin] fixture transform failed")
      expect(dev.stderr).toContain("[MINISTA_VITE_DEV_SERVER_FAILED]")
      expect(dev.stderr).toContain("[plugin fixture-plugin] fixture dev startup failed")
      expect(build.stderr).toContain("[MINISTA_VITE_BUILD_FAILED]")
      expect(build.stderr).toContain("[plugin fixture-plugin] fixture build failed")
      const snapshot = JSON.parse(fs.readFileSync(path.join(root, ".minista/diagnostics.json"), "utf8"))
      expect(snapshot.diagnostics).toEqual(expect.arrayContaining([expect.objectContaining({
        code: "MINISTA_VITE_BUILD_FAILED",
        message: expect.stringContaining("[plugin fixture-plugin] fixture build failed"),
      })]))
    } finally {
      fs.rmSync(root, { recursive: true, force: true })
    }
  })

  test("reports config conflicts and exits before running Vite", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "minista-conflict-"))
    try {
      fs.writeFileSync(path.join(root, "vite.config.js"), "")
      fs.writeFileSync(path.join(root, "minista.config.js"), "")

      const result = await runCli(["--version"], root)

      expect(result).toEqual({
        code: 1,
        stdout: "",
        stderr:
          "[MINISTA_CLI_CONFIG_CONFLICT] " +
          "Error: Multiple config files were found.\n\n" +
          "  vite.config.js\n" +
          "  minista.config.js\n\n" +
          "Please remove one of them. `vite.config.js` is recommended.\n",
      })
    } finally {
      fs.rmSync(root, { recursive: true, force: true })
    }
  })

  test("rejects --oneBuild and keeps the current CLI path unchanged", async () => {
    const removed = await runCli(["--version", "--oneBuild"])
    const current = await runCli(["--version"])

    expect(removed).toMatchObject({ code: 1 })
    expect(removed.stderr).toContain(
      "[MINISTA_CLI_OPTION_REMOVED]",
    )
    expect(current).toMatchObject({ code: 0 })
    expect(current.stderr).not.toContain(
      "MINISTA_CLI_OPTION_REMOVED",
    )
  })
})
