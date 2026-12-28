# opencode-plug flow

Checked against OpenCode v2.6.7.

## Flowchart

```mermaid
flowchart TD
  subgraph zsh
    T["opencode mini -m &lt;Tab&gt;"] --> G["load OpenCode's own completion, point -m at the model list"]
    G --> L{"opencode models answers?"}
    L -- yes --> LM["offer every provider/model"]
    L -- no --> LN["offer nothing"]
  end

  subgraph "slash commands (mini and full screen)"
    M["/model [words]"] --> Q{"words match"}
    Q -- none --> E1["error: No model matches"]
    Q -- "exact or one" --> S
    Q -- "several, or no words" --> P["pick from list"]
    P -- Esc --> X["stop, nothing changes"]
    P -- picked --> S["switch session, remember from and to"]
    S --> N["notice, closes itself"]

    A["/model-add"] --> AF["form: provider, model ID, short name, display name"]
    AF -- Esc --> X
    AF --> AV{"name valid and free?"}
    AV -- no --> E2["error: reason, file untouched"]
    AV -- yes --> W

    D["/model-edit, /model-delete"] --> DD{"any model in the config?"}
    DD -- no --> E3["error: nothing to change"]
    DD -- yes --> DP["pick model"]
    DP -- Esc --> X
    DP --> DF["edit: form with current values / delete: confirm"]
    DF -- "Esc or No" --> X
    DF --> W["edit the text, keep comments"]
    W --> C{"file unchanged since read?"}
    C -- no --> E4["error: file changed, run again"]
    C -- yes --> B["backup, then replace the file atomically"]
    B --> R{"OpenCode reloaded the list in time?"}
    R -- no --> N2["notice: saved, restart the service"]
    R -- yes --> N3["add: offer to switch / edit, delete: notice"]
  end

  subgraph "before every prompt"
    H["prompt hook"] --> HO{"remembered switch?"}
    HO -- no --> HK["leave the model alone"]
    HO -- yes --> HC{"client put the old model back?"}
    HC -- "yes, new model exists" --> HA["switch again"]
    HC -- "another model, or new model gone" --> HD["forget the switch"]
  end
```

Mini sends its own remembered model before every prompt, so a switch made by a plugin would be undone. The
`prompt` hook runs after that and before the model call, which is why the switch is applied again there.

## Data

| Value | Source | Default |
|---|---|---|
| models offered | `opencode models`, `ctx.model.list()` | none, read every time |
| providers offered | `ctx.provider.list()` | none, read every time |
| config folder | plugin option `configDir`, `OPENCODE_CONFIG_DIR`, `XDG_CONFIG_HOME/opencode` | `~/.config/opencode` |
| config file for a new model | last existing of `opencode.json`, `opencode.jsonc` (OpenCode's own order) | `opencode.jsonc` |
| config shape | the section that already holds the provider: `providers` uses `modelID`, `provider` uses `id` | `providers` |
| notice time | plugin option `noticeMs` | 4000 |
| reload wait | plugin option `reloadMs` | 8000 |
| form poll step | plugin option `pollMs` | 100 |

## Cases

1. `/model` with no words lists every model, current one marked → picked model is used
2. `/model` with an exact ID, or words that match one model → switches without a list
3. `/model` with words that match nothing → error, no switch
4. Esc in any form → nothing changes
5. add to a provider in the old `provider` section → written there with `id`
6. add to a provider that is not in the config → written under `providers` with `modelID`
7. add with a taken or invalid short name → error, file untouched
8. edit that renames → old name gone, other settings kept, every reference to it follows
9. delete → model and references to it gone, comments and other models kept
10. edit or delete with no models in the config → error
11. file changed between read and write, or not valid JSONC → error, file untouched
12. prompt after a switch, client put the old model back → switched again
13. prompt after the user picked a third model in OpenCode's own picker → switch forgotten
14. prompt when the switched-to model no longer exists → switch forgotten
15. second `/model` in one session → still wins over the client's first model
16. `-m <Tab>` and `--model <Tab>` for `mini` and `run` → every model
