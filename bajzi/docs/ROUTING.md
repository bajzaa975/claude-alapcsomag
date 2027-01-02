# Who works on each task?

Plugin version: 2.0.3

A level chooses who does the work. The task decides how much effort to use. Read each row from left to right, moving on when an attempt fails.

**Mechanical work** means a small, well-defined change: editing docs or tests, renaming something, changing a setting, fixing a known spot in one file or connecting existing parts. New behaviour, logic across files and harder fixes count as **real programming**. When unsure, choose programming.

These two choices apply to ordinary work (Tier 2 or 3). Tier 1 covers sensitive changes such as payments, permissions and data loss. Risk rules come first. The same choices apply to fixes, but fixes after review stay with the writer's model family unless a provider override applies.

## Level 0 — Claude only

| Task | First try | After a failure |
| --- | --- | --- |
| Search, read or run tests | Haiku low | Sonnet for search |
| Mechanical work | Sonnet low | Fresh Sonnet medium, then main session |
| Programming or long documents | Sonnet medium | Fresh Sonnet, then main session |
| Tier 1 or risky work | Sonnet high | Fresh Sonnet, then main session |
| Full build | Sonnet low | High for critical builds |
| Debug a reproducible failure | Sonnet high | Fresh Sonnet, then Opus |
| Debug without an example | Opus high | Main session |

Opus reviews Sonnet's work at medium effort for Tier 2 or 3, high for Tier 1 or unknown risk. Sonnet high reviews Opus's work.

## Level 1 — Quality

Fable coordinates. Opus reviews both rounds at medium effort for Tier 2 or 3 and high for Tier 1 or unknown risk.

| Task | First try | After a failure |
| --- | --- | --- |
| Search, read or run tests | Haiku low | Report the result |
| Mechanical work | GPT Sol low | Sol high, then programming |
| Real programming | GPT Astra low | Astra medium |
| Tier 1, risky work or critical build | Astra high | Stay on Astra high |
| Full build | Astra low | Stay on Astra low |
| Document over 100 lines | Sol medium | Stay on Sol medium |
| Debug with an example | Astra medium | Astra high |
| Debug without an example | Astra high | Stay on Astra high |

## Level 2 — Optimized

Opus coordinates. A different family reviews the work: GLM-5.4 xhigh checks GPT, Sol medium checks Flash, and Astra high checks GLM-5.4 or Tier 1 work written by GLM.

| Task | First try | After a failure |
| --- | --- | --- |
| Search, read or run tests | GLM Flash high | Haiku low, then Sol low |
| Mechanical work | GLM Flash high | After 2 failed test rounds: GPT Sol high, then programming |
| Real programming | GPT Astra low | Astra medium, then GLM-5.4 high |
| Tier 1 or critical build | Astra high | GLM-5.4 high |
| Other risky work or full build | Astra low | GLM-5.4 high |
| Document over 100 lines | Sol medium | GLM-5.4 high |
| Debug with an example | Astra low | Astra medium, GLM-5.4 high, Astra high |
| Debug without an example | Astra high | GLM-5.4 high, then Opus for diagnosis |

## Level 3 — Tight

GPT coordinates by default. You can also start with Claude. Both use the Level 2 review pairings, without a Claude reviewer.

| Task | First try | After a failure |
| --- | --- | --- |
| Search, read or run tests | GPT low | Flash high |
| Mechanical work | GLM Flash high | After 2 failed test rounds: GPT Sol high, then programming |
| Real programming | GPT Astra low | Retry on GPT, then GLM |
| Tier 1, risky work or critical build | Astra high | GLM-5.4 high |
| Full build | Astra low | Retry on GPT, then GLM |
| Document over 100 lines | Sol medium | GLM-5.4 high |
| Debug with an example | GLM-5.4 high | Astra high |
| Debug without an example | Astra high | GLM-5.4 high |

With Claude coordinating, use Level 2's programming, build, risk and debugging rows, but without Opus diagnosis. Reading starts on Flash high, then Sol low. A GLM-led session uses its own GLM workers and the GPT fallback below.

## When a provider is off or busy

GLM peak is Monday to Friday, 06:00–10:00 UTC. When Flash is off, at its limit or in peak hours, mechanical work that can use GPT starts on **Sol low**, then Sol high, then real programming on Astra low. Level 2 reads with Haiku. Level 3 with Claude reads with Sol. Other GLM-5.4 writing falls back to Astra low, high for Tier 1.

If GPT is off, Level 1 uses GLM-5.4 high for code and Flash high for long documents. Level 2 uses Flash for ordinary changes and GLM-5.4 for risk; programming moves from Flash to GLM-5.4 after one failure. A Claude reviewer takes over at Level 2 if either provider is off. At Level 3, work that needs an unavailable reviewer may have to wait. If neither provider can write, Levels 1–3 wait rather than switching to a Claude writer.

New work can recheck quota at reset or 30 minutes after the limit was seen, whichever comes first. GLM still waits out peak hours.

## Names and effort

Haiku, Sonnet, Opus and Fable are Claude models. Sol and Astra are GPT models. Flash is the fast GLM model; GLM-5.4 handles heavier work. Low, medium, high and xhigh describe increasing reasoning effort, not different models. A full build checks the whole project, rather than just running a test command.

Rules fingerprint: dcf55317ba327bedd88d7249c38bbdbb351e4297d6386e3dc32645f750e5b582
