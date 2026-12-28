import { copyFile, readFile, realpath, rename, stat, writeFile } from "node:fs/promises"
import { homedir } from "node:os"
import { join } from "node:path"
import { parseConfig } from "./config-text.js"

const NAMES = ["opencode.json", "opencode.jsonc"]
const EMPTY = "{}\n"
const PRIVATE_MODE = 0o600

export type ConfigFile = { path: string; source: string; exists: boolean }

export function configDirectory(option: unknown, env: NodeJS.ProcessEnv = process.env) {
  if (typeof option === "string") return option
  return env.OPENCODE_CONFIG_DIR ?? join(env.XDG_CONFIG_HOME ?? join(homedir(), ".config"), "opencode")
}

async function readIfPresent(path: string) {
  try {
    return await readFile(path, "utf8")
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined
    throw error
  }
}

export async function readConfigs(directory: string): Promise<ConfigFile[]> {
  const found: ConfigFile[] = []
  for (const name of NAMES) {
    const path = join(directory, name)
    const source = await readIfPresent(path)
    if (source !== undefined) found.push({ path, source, exists: true })
  }
  return found.length > 0 ? found : [{ path: join(directory, "opencode.jsonc"), source: EMPTY, exists: false }]
}

export async function saveConfig(file: ConfigFile, updated: string) {
  parseConfig(updated)
  if ((await readIfPresent(file.path)) !== (file.exists ? file.source : undefined))
    throw new Error("The config file changed in the meantime, so nothing was saved. Run the command again")
  const path = file.exists ? await realpath(file.path) : file.path
  const mode = file.exists ? (await stat(path)).mode : PRIVATE_MODE
  if (file.exists) await copyFile(path, `${path}.opencode-plug.bak`)
  const temporary = `${path}.${process.pid}.tmp`
  await writeFile(temporary, updated, { mode })
  await rename(temporary, path)
}
