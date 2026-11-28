// @ts-check

/**
 * Some Vite hooks attach the plugin name to the error without formatting it.
 * @param {unknown} error
 * @param {string} message
 * @returns {string}
 */
export function formatViteErrorMessage(error, message) {
  const plugin = error && typeof error === "object"
    ? Reflect.get(error, "plugin")
    : undefined
  if (typeof plugin !== "string" || !plugin) return message

  const prefix = `[plugin ${plugin}]`
  return message.startsWith(prefix) ? message : `${prefix} ${message}`
}
