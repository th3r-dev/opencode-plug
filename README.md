![opencode-plug: pick, add and edit models without leaving the terminal](assets/banner.png)

# opencode-plug

A plugin for [OpenCode](https://opencode.ai) that lists, switches, adds, edits and deletes models from the terminal. It
works in `opencode mini` and in the full-screen app, and it adds Tab completion for `-m` in zsh.

Tested with OpenCode v2.6.7 on macOS.

## Install

```sh
opencode plugin add github:th3r-dev/opencode-plug
```

If `/model` doesn't show up, run `opencode service restart`.

For Tab completion in zsh:

```sh
mkdir -p ~/.zsh/completions
curl -fsSL https://raw.githubusercontent.com/th3r-dev/opencode-plug/main/completions/_opencode -o ~/.zsh/completions/_opencode
```

This replaces any `_opencode` file already there. Make sure `~/.zshrc` has these lines, then open a new terminal:

```sh
fpath=(~/.zsh/completions $fpath)
autoload -Uz compinit && compinit
```

## Use

In your shell, `opencode mini -m <Tab>` lists every model. Part of a name is enough, so `opencode mini -m sol<Tab>` finds
`openai/gpt-6.2-sol`. `--model` and `opencode run` work the same way.

Inside OpenCode:

| Command | What it does |
|---|---|
| `/model` | List every model and switch |
| `/model sol` | Show only matches. If there's one, switch to it |
| `/model-add` | Add a model to a provider you already have |
| `/model-edit` | Change a model's ID, short name or display name |
| `/model-delete` | Delete a model from your config |

`/model-add` also makes short names. Give it the provider's long model ID and a short name like `flash`, and you can use
`provider/flash` everywhere.

## Good to know

- After `/model`, mini's status line keeps showing the old name. Your messages do go to the new model.
- Once you've used `/model` in a mini session, go back to the first model with `/model` too. Mini's own picker (`ctrl+p`)
  won't stick for that one model.
- Edit and delete cover models in your global config. Built-in models and a project's own `opencode.json` are left alone.
- Before each save, the config is copied to `opencode.json.opencode-plug.bak` beside it. If your config holds API keys, so
  does the copy.
- The completion file loads OpenCode's own completion when a shell first uses it, so you don't need to refresh it after an
  upgrade. Running `opencode --completions zsh` into the same file would overwrite it.

## Options

To change a default, use the object form in `opencode.json`:

```json
{
  "plugins": [
    { "package": "github:th3r-dev/opencode-plug", "options": { "noticeMs": 2000 } }
  ]
}
```

| Option | Default | Meaning |
|---|---|---|
| `noticeMs` | 4000 | How long a confirmation stays on screen |
| `reloadMs` | 8000 | How long to wait for OpenCode to reload its models after a save |
| `pollMs` | 100 | How often to check for your answer or a reload |
| `configDir` | OpenCode's config folder | Where `opencode.json` lives |

## Develop

```sh
bun install
bun test
bun run typecheck
```

The tests need `zsh` and `opencode` on your `PATH`. [flow.md](flow.md) describes what each command does, step by step.

## License

[MIT](LICENSE). This is a community plugin and isn't affiliated with the OpenCode team.
