import { afterEach, beforeEach, expect, test } from "bun:test"
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { definitions } from "../src/config-text.js"
import plugin from "../src/index.js"

type Ref = { providerID: string; id: string }
type Reply = Record<string, unknown> | "esc"

const BUILT_IN = [
  { providerID: "openai", id: "gpt-sol", name: "Sol" },
  { providerID: "openai", id: "gpt-luna", name: "Luna" },
]
const CONFIG = JSON.stringify({ provider: { acme: { models: { slow: { name: "Slow" } } } } })

let folder: string
let path: string
beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), "opencode-plug-"))
  path = join(folder, "opencode.json")
  await writeFile(path, CONFIG)
})
afterEach(() => rm(folder, { recursive: true }))

async function start(replies: Reply[], options: { model?: Ref; frozen?: boolean } = {}) {
  const commands = new Map<string, any>()
  const store = new Map<string, any>()
  const forms: any[] = []
  let hook: any
  const session = { model: options.model as Ref | undefined }
  const frozen = options.frozen ? definitions(CONFIG) : undefined
  const listed = async () => [
    ...BUILT_IN,
    ...(frozen ?? definitions(await readFile(path, "utf8"))).map((item) => ({ providerID: item.providerID, id: item.alias, name: item.name })),
  ]
  await plugin.setup({
    options: { configDir: folder, noticeMs: 0, reloadMs: options.frozen ? 5 : 500, pollMs: 1 },
    model: { list: async () => ({ data: (await listed()).map((model) => ({ ...model, enabled: true })) }) },
    provider: { list: async () => ({ data: [{ id: "acme", name: "Acme" }, { id: "openai", name: "OpenAI" }] }) },
    storage: {
      get: async (key: string) => store.get(key),
      set: async (key: string, value: unknown) => void store.set(key, value),
      remove: async (key: string) => void store.delete(key),
    },
    command: { transform: async (run: any) => run({ add: (item: any) => commands.set(item.name, item) }) },
    session: {
      get: async () => ({ model: session.model }),
      switchModel: async ({ model }: { model: Ref }) => void (session.model = model),
      hook: async (_: string, callback: any) => void (hook = callback),
      form: {
        create: async (form: any) => {
          const notice = form.fields[0].key === "ok"
          const reply = notice ? undefined : replies.shift()
          if (!notice && reply === undefined) throw new Error(`Unexpected form: ${form.title}`)
          const pickOption = (value: unknown) =>
            form.fields[0].key === "pick" ? form.fields[0].options.find((item: any) => item.label === value).value : value
          const state =
            notice ? { status: "pending" }
            : reply === "esc" ? { status: "cancelled" }
            : { status: "answered", answer: Object.fromEntries(Object.entries(reply!).map(([key, value]) => [key, pickOption(value)])) }
          forms.push({ ...form, state })
          return { id: String(forms.length - 1) }
        },
        get: async ({ formID }: any) => forms[Number(formID)],
        cancel: async ({ formID }: any) => void (forms[Number(formID)].state = { status: "cancelled" }),
      },
    },
  } as any)
  return {
    session,
    forms,
    run: (name: string, text = "") => commands.get(name).execute({ sessionID: "ses_1", prompt: { text } }),
    prompt: async (clientModel?: Ref) => {
      if (clientModel) session.model = clientModel
      await hook({ sessionID: "ses_1" })
      return session.model
    },
    commands: [...commands.keys()],
  }
}

const sol = { providerID: "openai", id: "gpt-sol" }
const luna = { providerID: "openai", id: "gpt-luna" }
const slow = { providerID: "acme", id: "slow" }

test("the four commands are registered", async () => {
  expect((await start([])).commands).toEqual(["model", "model-add", "model-edit", "model-delete"])
})

test("/model lists every model, marks the current one and switches", async () => {
  const app = await start([{ pick: "openai/gpt-luna" }], { model: sol })
  await app.run("model")
  const [field] = app.forms[0].fields
  expect(field.options.map((item: any) => item.label)).toEqual(["acme/slow", "openai/gpt-luna", "openai/gpt-sol"])
  expect(field.options[Number(field.default)]).toMatchObject({ label: "openai/gpt-sol", description: "Sol (current)" })
  expect(app.session.model).toEqual(luna)
  expect(app.forms[1].title).toBe("Now using openai/gpt-luna")
})

test("/model with an exact ID or one match skips the list", async () => {
  const app = await start([])
  await app.run("model", "openai/gpt-luna")
  expect(app.session.model).toEqual(luna)
  await app.run("model", "SOL")
  expect(app.session.model).toEqual(sol)
})

test("/model with no match fails and Esc changes nothing", async () => {
  const app = await start(["esc"], { model: sol })
  await expect(app.run("model", "zzz")).rejects.toThrow('No model matches "zzz"')
  await app.run("model")
  expect(app.session.model).toEqual(sol)
})

test("a switch survives the client sending its old model", async () => {
  const app = await start([], { model: sol })
  await app.run("model", "luna")
  expect(await app.prompt(sol)).toEqual(luna)
  expect(await app.prompt(sol)).toEqual(luna)
  await app.run("model", "slow")
  expect(await app.prompt(sol)).toEqual(slow)
})

test("a switch before the first prompt learns the client's model", async () => {
  const app = await start([])
  await app.run("model", "luna")
  expect(await app.prompt(sol)).toEqual(luna)
  expect(await app.prompt(slow)).toEqual(slow)
})

test("a model picked in OpenCode's own picker wins", async () => {
  const app = await start([], { model: sol })
  await app.run("model", "luna")
  expect(await app.prompt(slow)).toEqual(slow)
  expect(await app.prompt(sol)).toEqual(sol)
})

test("a switch to a model that is gone is forgotten", async () => {
  const app = await start([], { model: sol })
  await app.run("model", "slow")
  await writeFile(path, "{}")
  expect(await app.prompt(sol)).toEqual(sol)
})

test("/model-add saves, then offers to use the model", async () => {
  const app = await start([{ provider: "acme", modelID: "very-long", alias: "fast", name: "" }, { use: true }], { model: sol })
  await app.run("model-add")
  expect(definitions(await readFile(path, "utf8")).at(-1)).toMatchObject({ section: "provider", alias: "fast", modelID: "very-long", name: "fast" })
  expect(app.session.model).toEqual({ providerID: "acme", id: "fast" })
})

test("/model-add refuses a taken name and Esc saves nothing", async () => {
  const app = await start([{ provider: "acme", modelID: "slow" }, "esc"])
  await expect(app.run("model-add")).rejects.toThrow("acme/slow already exists")
  await app.run("model-add")
  expect(await readFile(path, "utf8")).toBe(CONFIG)
})

test("/model-edit renames and moves the running session along", async () => {
  const app = await start([{ pick: "acme/slow" }, { modelID: "slow", alias: "quick", name: "Quick" }], { model: slow })
  await app.run("model-edit")
  expect(app.session.model).toEqual({ providerID: "acme", id: "quick" })
  expect(await app.prompt(slow)).toEqual({ providerID: "acme", id: "quick" })
})

test("/model-delete needs a yes", async () => {
  const app = await start([{ pick: "acme/slow" }, { sure: false }, { pick: "acme/slow" }, { sure: true }])
  await app.run("model-delete")
  expect(await readFile(path, "utf8")).toBe(CONFIG)
  await app.run("model-delete")
  expect(definitions(await readFile(path, "utf8"))).toEqual([])
  await expect(app.run("model-edit")).rejects.toThrow("no models of its own")
})

test("a slow reload is reported instead of hidden", async () => {
  const app = await start([{ provider: "acme", modelID: "new" }], { frozen: true })
  await app.run("model-add")
  expect(app.forms.at(-1).title).toBe("Saved acme/new")
  expect(app.forms.at(-1).fields[0].description).toContain("service restart")
})
