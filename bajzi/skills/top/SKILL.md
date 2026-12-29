---
name: top
description: Owner-only command. Set this repo as a top project for L2 Opus review; no argument lists this machine’s top projects.
argument-hint: "[on|off]"
disable-model-invocation: true
---

If the hook did not handle this, do not change state. Tell the owner to run `worker --top [on|off]` in a separate terminal in the project. The `!` form inside Claude cannot change this setting.
