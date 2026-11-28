import { DevEnvironment } from "vite"

export const supportsExtendedFileServing = typeof DevEnvironment.prototype.addSafeModule === "function"
export const devFileServingModes = supportsExtendedFileServing ? ["default", "extended"] : ["default"]
