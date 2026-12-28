import { afterEach, beforeEach, expect, test } from "bun:test"
import { mkdtemp, readFile, readdir, rm, stat, symlink, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { configDirectory, readConfigs, saveConfig } from "../src/config-file.js"
import { addModel, definitions, deleteModel, editModel, parseConfig } from "../src/config-text.js"

const OLD = `{
  "model": "acme/long-name",
  // keep me
  "small_model": "acme/other",
  "agents": { "plan": { "model": "acme/long-name#high" }, "ask": { "model": { "providerID": "acme", "model": "long-name" } } },
  "provider": {
    "acme": {
      "options": { "apiKey": "secret" },
      "models": {
        "long-name": { "name": "long-name", "limit": { "context": 9, "output": 3 } }, // and me
        "other": { "id": "other-real", "name": "Other" },
      }
    }
  }
}
`

const find = (source: string, alias: string) => definitions(source).find((item) => item.alias === alias)!

let folder: string
beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), "opencode-plug-"))
})
afterEach(() => rm(folder, { recursive: true }))

test("add to a provider in the old section uses id and keeps the rest", () => {
  const result = addModel(OLD, "acme", { alias: "flash", modelID: "long-name", name: "Flash" })
  expect((parseConfig(result) as any).provider.acme.models.flash).toEqual({ id: "long-name", name: "Flash" })
  expect((parseConfig(result) as any).providers).toBeUndefined()
  expect(result).toContain("// keep me")
  expect(result).toContain("// and me")
})

test("add to a provider missing from the config uses providers and modelID", () => {
  const result = addModel(OLD, "openai", { alias: "sol", modelID: "gpt-sol", name: "sol" })
  expect((parseConfig(result) as any).providers).toEqual({ openai: { models: { sol: { modelID: "gpt-sol", name: "sol" } } } })
  expect((parseConfig(addModel("{}\n", "openai", { alias: "sol", modelID: "sol", name: "sol" })) as any).providers.openai.models.sol).toEqual({ name: "sol" })
})

test("taken and invalid names are refused", () => {
  expect(() => addModel(OLD, "acme", { alias: "other", modelID: "x", name: "x" })).toThrow("already exists")
  expect(() => addModel(OLD, "acme", { alias: "a b", modelID: "x", name: "x" })).toThrow("no spaces")
  expect(() => editModel(OLD, find(OLD, "other"), { alias: "long-name", modelID: "x", name: "x" })).toThrow("already exists")
})

test("rename keeps other settings and moves every reference", () => {
  const result = parseConfig(editModel(OLD, find(OLD, "long-name"), { alias: "flash", modelID: "long-name", name: "Flash" })) as any
  expect(result.provider.acme.models["long-name"]).toBeUndefined()
  expect(result.provider.acme.models.flash).toEqual({ id: "long-name", name: "Flash", limit: { context: 9, output: 3 } })
  expect(result.model).toBe("acme/flash")
  expect(result.agents.plan.model).toBe("acme/flash#high")
  expect(result.agents.ask.model).toEqual({ providerID: "acme", model: "flash" })
  expect(result.small_model).toBe("acme/other")
})

test("edit in place changes only the fields and drops an id that equals the name", () => {
  const result = editModel(OLD, find(OLD, "other"), { alias: "other", modelID: "other", name: "New" })
  expect((parseConfig(result) as any).provider.acme.models.other).toEqual({ name: "New" })
  expect(result).toContain("// and me")
})

test("delete removes the model and its references only", () => {
  const source = deleteModel(OLD, find(OLD, "long-name"))
  const result = parseConfig(source) as any
  expect(Object.keys(result.provider.acme.models)).toEqual(["other"])
  expect(result.model).toBeUndefined()
  expect(result.agents.plan.model).toBeUndefined()
  expect(result.agents.ask.model).toBeUndefined()
  expect(result.small_model).toBe("acme/other")
  expect(result.provider.acme.options.apiKey).toBe("secret")
  expect(source).toContain("// keep me")
})

test("delete keeps every comment and leaves strict JSON, wherever the model sits", () => {
  const models = ["a", "b", "c"]
  const lines = models.map((alias, index) => `        // about ${alias}\n        "${alias}": { "name": "${alias}" }${index < 2 ? "," : ""} // end ${alias}`)
  const source = `{\n  "provider": {\n    "acme": {\n      "models": {\n${lines.join("\n")}\n      }\n    }\n  }\n}\n`
  for (const alias of models) {
    const result = deleteModel(source, find(source, alias))
    expect(definitions(result).map((item) => item.alias)).toEqual(models.filter((item) => item !== alias))
    for (const item of models) expect(result).toContain(`// about ${item}`)
    expect(() => JSON.parse(result.replace(/\/\/.*$/gm, ""))).not.toThrow()
  }
  const only = '{"provider":{"acme":{"models":{"a":{"name":"a"}}}}}'
  expect(JSON.parse(deleteModel(only, find(only, "a")))).toEqual({ provider: { acme: { models: {} } } })
})

test("broken config is refused", () => {
  expect(() => addModel('{ "a": ', "acme", { alias: "x", modelID: "x", name: "x" })).toThrow("not valid JSON")
})

test("save backs up, keeps the file mode and follows a symlink", async () => {
  const real = join(folder, "real.json")
  await writeFile(real, OLD, { mode: 0o600 })
  await symlink(real, join(folder, "opencode.json"))
  const [file] = await readConfigs(folder)
  await saveConfig(file!, "{}\n")
  expect(await readFile(real, "utf8")).toBe("{}\n")
  expect(await readFile(`${real}.opencode-plug.bak`, "utf8")).toBe(OLD)
  expect((await stat(real)).mode & 0o777).toBe(0o600)
  expect((await readdir(folder)).some((name) => name.endsWith(".tmp"))).toBe(false)
})

test("save refuses a file that changed since it was read", async () => {
  const path = join(folder, "opencode.json")
  await writeFile(path, OLD)
  const [file] = await readConfigs(folder)
  await writeFile(path, "{ }")
  await expect(saveConfig(file!, "{}")).rejects.toThrow("changed in the meantime")
  expect(await readFile(path, "utf8")).toBe("{ }")
})

test("a missing config is created as opencode.jsonc, and both names are read in order", async () => {
  const [file] = await readConfigs(folder)
  await saveConfig(file!, "{}\n")
  expect(await readdir(folder)).toEqual(["opencode.jsonc"])
  await writeFile(join(folder, "opencode.json"), "{}")
  expect((await readConfigs(folder)).map((item) => item.path)).toEqual([join(folder, "opencode.json"), join(folder, "opencode.jsonc")])
})

test("config folder comes from the option, then the environment", () => {
  expect(configDirectory("/a", { OPENCODE_CONFIG_DIR: "/b" })).toBe("/a")
  expect(configDirectory(undefined, { OPENCODE_CONFIG_DIR: "/b", XDG_CONFIG_HOME: "/c" })).toBe("/b")
  expect(configDirectory(undefined, { XDG_CONFIG_HOME: "/c" })).toBe("/c/opencode")
})
