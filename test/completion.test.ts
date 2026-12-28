import { expect, test } from "bun:test"
import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"

const completion = resolve(import.meta.dir, "../completions/_opencode")

async function inZsh(models: string, script: string) {
  const folder = await mkdtemp(join(tmpdir(), "opencode-plug-"))
  const real = Bun.which("opencode")
  await writeFile(
    join(folder, "opencode"),
    `#!/bin/sh\nif [ "$1" = models ]; then ${models}; else exec "${real}" "$@"; fi\n`,
  )
  await chmod(join(folder, "opencode"), 0o755)
  const setup = `path=(${folder} $path); compdef() { : }; compadd() { print -l -- \${(P)@[-1]} }; source ${completion}`
  const output = await Bun.$`zsh -fc ${`${setup}\n${script}`}`.text()
  await rm(folder, { recursive: true })
  return output
}

for (const command of ["mini", "run"])
  test.concurrent(`${command}: -m and --model both ask for models`, async () => {
    const body = await inZsh("exit 1", `print -r -- $functions[_opencode_${command}]`)
    expect(body).toMatch(/\)-m\[[^\n]*:model:_opencode_plug_models/)
    expect(body).toMatch(/\)--model\[[^\n]*:model:_opencode_plug_models/)
  })

test.concurrent("every model is offered", async () => {
  expect(await inZsh("printf 'acme/fast\\nopenai/gpt-sol\\n'", "_opencode_plug_models")).toBe("acme/fast\nopenai/gpt-sol\n")
})

test.concurrent("no models means no offers", async () => {
  expect((await inZsh("exit 1", "_opencode_plug_models")).trim()).toBe("")
})
