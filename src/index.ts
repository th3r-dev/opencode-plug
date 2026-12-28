import type { Plugin } from "@opencode/plugin"
import { configDirectory, readConfigs, saveConfig, type ConfigFile } from "./config-file.js"
import { addModel, definitions, deleteModel, editModel, type Definition } from "./config-text.js"
import { beforePrompt, refOf, remember, type ModelRef, type Override } from "./override.js"

type Context = Plugin.Context
type FormInput = Parameters<Context["session"]["form"]["create"]>[0]
type Fields = FormInput["fields"]
type Answer = Record<string, unknown>
type Flow = (words: string) => Promise<void>

const DEFAULTS = { noticeMs: 4000, reloadMs: 8000, pollMs: 100 }

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

const written = (answer: Answer, key: string) => String(answer[key] ?? "").trim()

const plugin: Plugin.Plugin = {
  id: "opencode-plug",
  async setup(ctx) {
    const timing = Object.fromEntries(
      Object.entries(DEFAULTS).map(([key, value]) => [key, Number(ctx.options[key] ?? value)]),
    ) as typeof DEFAULTS
    const directory = configDirectory(ctx.options.configDir)

    const models = async () =>
      (await ctx.model.list()).data
        .filter((model) => model.enabled)
        .sort((a, b) => refOf(a).localeCompare(refOf(b)))

    const isListed = async (ref: string) => (await models()).some((model) => refOf(model) === ref)

    const readOverride = async (sessionID: string) =>
      (await ctx.storage.get(`override/${sessionID}`)) as Override | undefined

    const writeOverride = (sessionID: string, override: Override | undefined) =>
      override
        ? ctx.storage.set(`override/${sessionID}`, override)
        : ctx.storage.remove(`override/${sessionID}`)

    async function ask(sessionID: FormInput["sessionID"], title: string, fields: Fields, closeAfter = Infinity) {
      const form = await ctx.session.form.create({ sessionID, title, fields })
      const deadline = Date.now() + closeAfter
      while (true) {
        const { state } = await ctx.session.form.get({ sessionID, formID: form.id })
        if (state.status === "answered") return state.answer as Answer
        if (state.status === "cancelled") return undefined
        if (Date.now() >= deadline) {
          await ctx.session.form.cancel({ sessionID, formID: form.id }).catch(() => undefined)
          return undefined
        }
        await sleep(timing.pollMs)
      }
    }

    function flows(sessionID: FormInput["sessionID"]): Record<string, Flow> {
      const notice = (title: string, description: string) =>
        ask(
          sessionID,
          title,
          [{ key: "ok", type: "string", description, options: [{ value: "ok", label: "OK" }], custom: false }],
          timing.noticeMs,
        )

      const currentModel = async () => (await ctx.session.get({ sessionID })).model as ModelRef | undefined

      async function pick<Item>(title: string, items: Item[], label: (item: Item) => string, note: (item: Item) => string, current?: string) {
        const answer = await ask(sessionID, title, [
          {
            key: "pick",
            type: "string",
            title: "Model",
            required: true,
            custom: false,
            options: items.map((item, index) => ({ value: String(index), label: label(item), description: note(item) })),
            ...(current && items.some((item) => label(item) === current)
              ? { default: String(items.findIndex((item) => label(item) === current)) }
              : {}),
          },
        ])
        return answer && items[Number(answer.pick)]
      }

      async function switchTo(to: ModelRef) {
        const current = await currentModel()
        await writeOverride(sessionID, remember(await readOverride(sessionID), current, to))
        await ctx.session.switchModel({ sessionID, model: { providerID: to.providerID, id: to.id } as never })
      }

      async function switchAndTell(to: ModelRef) {
        await switchTo(to)
        await notice(`Now using ${refOf(to)}`, "From your next message. Mini's status line may still show the old name.")
      }

      async function listed(ref: string, expected: boolean) {
        const deadline = Date.now() + timing.reloadMs
        while ((await isListed(ref)) !== expected) {
          if (Date.now() >= deadline) return false
          await sleep(timing.pollMs)
        }
        return true
      }

      const notReloaded = (ref: string) =>
        notice(`Saved ${ref}`, "OpenCode hasn't reloaded its models yet. If it doesn't, run: opencode service restart")

      async function pickDefinition(title: string) {
        const found = (await readConfigs(directory)).flatMap((file) =>
          definitions(file.source).map((definition) => ({ file, definition })),
        )
        if (found.length === 0) throw new Error("Your config has no models of its own. Add one with /model-add")
        return pick<{ file: ConfigFile; definition: Definition }>(
          title,
          found,
          ({ definition }) => `${definition.providerID}/${definition.alias}`,
          ({ definition }) => `${definition.name} (${definition.modelID})`,
        )
      }

      return {
        async model(words) {
          const all = await models()
          const wanted = words.toLowerCase().split(/\s+/).filter(Boolean)
          const exact = all.find((model) => refOf(model) === words.trim())
          const matches = exact
            ? [exact]
            : all.filter((model) => wanted.every((word) => `${refOf(model)} ${model.name}`.toLowerCase().includes(word)))
          if (matches.length === 0) throw new Error(`No model matches "${words.trim()}"`)
          const current = await currentModel()
          const currentRef = current && refOf(current)
          const chosen =
            wanted.length > 0 && matches.length === 1
              ? matches[0]
              : await pick(
                  "Switch model",
                  matches,
                  refOf,
                  (model) => (refOf(model) === currentRef ? `${model.name} (current)` : model.name),
                  currentRef,
                )
          if (chosen) await switchAndTell({ providerID: chosen.providerID, id: chosen.id })
        },

        async "model-add"() {
          const providers = (await ctx.provider.list()).data
          const currentProvider = (await currentModel())?.providerID
          const answer = await ask(sessionID, "Add a model", [
            {
              key: "provider",
              type: "string",
              title: "Provider",
              required: true,
              custom: false,
              options: providers.map((provider) => ({ value: provider.id, label: provider.id, description: provider.name })),
              ...(providers.some((provider) => provider.id === currentProvider) ? { default: currentProvider } : {}),
            },
            { key: "modelID", type: "string", title: "Model ID", description: "The name the provider knows", required: true },
            { key: "alias", type: "string", title: "Short name", description: "What you type. Leave empty to use the model ID" },
            { key: "name", type: "string", title: "Display name", description: "Leave empty to use the short name" },
          ])
          if (!answer) return
          const providerID = written(answer, "provider")
          const modelID = written(answer, "modelID")
          const alias = written(answer, "alias") || modelID
          const files = await readConfigs(directory)
          for (const file of files)
            if (definitions(file.source).some((item) => item.providerID === providerID && item.alias === alias))
              throw new Error(`${providerID}/${alias} already exists`)
          const file = files.at(-1)!
          await saveConfig(file, addModel(file.source, providerID, { alias, modelID, name: written(answer, "name") || alias }))
          const ref = `${providerID}/${alias}`
          if (!(await listed(ref, true))) return void (await notReloaded(ref))
          const use = await ask(sessionID, `Added ${ref}`, [
            { key: "use", type: "boolean", title: "Use it in this session now?", required: true },
          ])
          if (use?.use === true) await switchAndTell({ providerID, id: alias })
        },

        async "model-edit"() {
          const target = await pickDefinition("Edit which model?")
          if (!target) return
          const { file, definition } = target
          const before = `${definition.providerID}/${definition.alias}`
          const answer = await ask(sessionID, `Edit ${before}`, [
            { key: "modelID", type: "string", title: "Model ID", description: "The name the provider knows", required: true, default: definition.modelID },
            { key: "alias", type: "string", title: "Short name", description: "What you type", required: true, default: definition.alias },
            { key: "name", type: "string", title: "Display name", required: true, default: definition.name },
          ])
          if (!answer) return
          const input = { modelID: written(answer, "modelID"), alias: written(answer, "alias"), name: written(answer, "name") }
          await saveConfig(file, editModel(file.source, definition, input))
          const after = `${definition.providerID}/${input.alias}`
          const current = await currentModel()
          if (!(await listed(after, true))) return void (await notReloaded(after))
          if (after !== before && current && refOf(current) === before)
            await switchTo({ providerID: definition.providerID, id: input.alias })
          await notice(`Saved ${after}`, after === before ? "Model updated" : `Renamed from ${before}`)
        },

        async "model-delete"() {
          const target = await pickDefinition("Delete which model?")
          if (!target) return
          const { file, definition } = target
          const ref = `${definition.providerID}/${definition.alias}`
          const answer = await ask(sessionID, `Delete ${ref}?`, [
            {
              key: "sure",
              type: "boolean",
              title: "Delete it from your config?",
              description: "Settings that point to it, such as your default model, are cleared too",
              required: true,
              default: false,
            },
          ])
          if (answer?.sure !== true) return
          await saveConfig(file, deleteModel(file.source, definition))
          if (!(await listed(ref, false))) return void (await notReloaded(ref))
          const current = await currentModel()
          await notice(
            `Deleted ${ref}`,
            current && refOf(current) === ref ? "This session was using it. Pick another with /model" : "Model removed",
          )
        },
      }
    }

    const descriptions = {
      model: "List models and switch. Add words to filter, like /model sol",
      "model-add": "Add a model to your config",
      "model-edit": "Rename or change a model in your config",
      "model-delete": "Delete a model from your config",
    }

    await ctx.command.transform((editor) => {
      for (const [name, description] of Object.entries(descriptions))
        editor.add({ name, description, execute: ({ sessionID, prompt }) => flows(sessionID)[name]!(prompt.text) })
    })

    await ctx.session.hook("prompt", async ({ sessionID }) => {
      const override = await readOverride(sessionID)
      if (!override) return
      const refs = new Set((await models()).map(refOf))
      const current = (await ctx.session.get({ sessionID })).model as ModelRef | undefined
      const next = beforePrompt(override, current, (model) => refs.has(refOf(model)))
      await writeOverride(sessionID, next)
      if (next)
        await ctx.session.switchModel({ sessionID, model: { providerID: next.to.providerID, id: next.to.id } as never })
    })
  },
}

export default plugin
