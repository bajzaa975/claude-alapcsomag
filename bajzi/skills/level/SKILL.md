---
name: level
description: Owner-only saver level command, handled by a hook: /bajzi:level [0-3|L0-L3|claude|quality|light|glm|tight] [session|repo|global] | check | unset [scope]; check reports enforcement and session work; no argument = status.
argument-hint: "[<0-3|claude|quality|light|glm|tight> [session|repo|global]] | check | unset [session|repo|global]"
disable-model-invocation: true
---

Fallback only: the bajzi level hook did not handle this command. Do NOT change the level yourself.

For `check`, tell the owner to enable the bajzi hooks and type `/bajzi:level check` again. Do not estimate counts or give a verdict yourself.

Otherwise tell the owner in one line: type `! worker --level <n>` (this session) or `! worker --level <n> --global` (machine default); a repo default (`/bajzi:level <n> repo`) needs the bajzi hooks enabled.
