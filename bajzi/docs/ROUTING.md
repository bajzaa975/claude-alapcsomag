# Who works on each task?

Plugin version: 2.0.3

A level chooses who does the work. The task decides how much effort to use. Read each row from left to right. When all attempts fail, park the task (set it aside for later).

**Mechanical work** means a small, well-defined change: editing docs or tests, renaming something, changing a setting, fixing a known spot in one file or connecting existing parts. New behaviour, logic across files and harder fixes count as **real programming**. When unsure, choose programming.

These two choices apply to ordinary work (Tier 2 or 3). Tier 1 covers sensitive changes such as payments, permissions and data loss. Risk rules come first. The same choices apply to fixes, but fixes after review stay with the writer's model family unless a provider override applies.

## Level 0 — Claude only

| Task | First try | After a failure |
| --- | --- | --- |
| Search, read or run tests | Haiku low | Sonnet for search |
| Mechanical work | Sonnet low | Fresh Sonnet medium, then main session |
| Programming or documents over 100 lines | Sonnet medium | Fresh Sonnet, then main session |
| Tier 1 or risky work | Sonnet high | Fresh Sonnet, then main session |
| Full build | Sonnet low, high for critical builds | Fresh Sonnet, then main session |
| Debug a reproducible failure | Sonnet high | Fresh Sonnet, then Opus, then main session |
| Debug without an example | Opus high | Main session |

Opus reviews Sonnet's work at medium effort for Tier 2 or 3, high for Tier 1 or unknown risk. Sonnet high reviews Opus's work.

## Level 1 — Quality

Fable coordinates. For non-mechanical review fixes, keep the writer’s GPT model and effort (Tier 1: Astra high). Opus reviews both rounds at medium effort for Tier 2 or 3 and high for Tier 1 or unknown risk.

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

Opus coordinates. At Levels 2 and 3, Tier 1 and risky fixes use the original GPT model or GLM-5.4 at high effort, according to who wrote the code. A different family reviews the work: GLM-5.4 xhigh checks GPT, Sol medium checks Flash, and Astra high checks GLM-5.4 or Tier 1 work written by GLM.

| Task | First try | After a failure |
| --- | --- | --- |
| Search, read or run tests | GLM Flash high | Haiku low, then Sol low |
| Mechanical work | GLM Flash high | After 2 failed test rounds: GPT Sol high, then programming |
| Real programming | GPT Astra low | Astra medium, then GLM-5.4 high |
| Tier 1 or critical build | Astra high | GLM-5.4 high |
| Other risky work or full build | Astra low | GLM-5.4 high |
| Document over 100 lines | Sol medium | GLM-5.4 high |
| Debug with an example | Astra low | Astra medium, GLM-5.4 high, Astra high |
| Debug without an example | Astra high | GLM-5.4 high, then Opus high for diagnosis |

## Level 3 — Tight

GPT coordinates by default. You can also start with Claude. Both use the Level 2 review pairings, without a Claude reviewer.

| Task | First try | After a failure |
| --- | --- | --- |
| Search, read or run tests | GPT low | Flash high |
| Mechanical work | GLM Flash high | After 2 failed test rounds: GPT Sol high, then programming |
| Real programming | GPT Astra low | Retry on GPT, then Flash high unless coming from Sol high |
| Tier 1, risky work or critical build | Astra high | GLM-5.4 high |
| Full build | Astra low | Retry on GPT, then GLM |
| Document over 100 lines | Sol medium | GLM-5.4 high |
| Debug with an example | GLM-5.4 high | Astra high |
| Debug without an example | Astra high | GLM-5.4 high |

After Sol high, try programming on Astra, but never return to Flash. With Claude coordinating, use Level 2's programming, build, risk and debugging rows, but without Opus diagnosis. Reading starts on Flash high, then Sol low. A GLM-led session uses Flash low for ordinary implementation and Flash high for fixes. Its GPT fallback starts on Sol low for mechanical work, Astra low for programming and Astra high for risky work.

## When a provider is off or busy

GLM peak is Monday to Friday, 06:00–10:00 UTC. When Flash is off, at its limit or in peak hours, mechanical work that can use GPT starts on **Sol low**, then Sol high, then real programming on Astra low.

During a GLM peak or limit, Level 2 reads with Haiku low and Level 3 with Claude reads with Sol low. Both replace other GLM-5.4 writing steps with Astra low, high for Tier 1. At Level 3 with GPT, queue other unavailable GLM steps until service returns or park the task.

If GPT is off, Level 1 uses GLM-5.4 high for code, builds and debugging and Flash high for long documents. Level 2 uses Flash for ordinary changes and GLM-5.4 for risk; programming and debugging with an example move from Flash to GLM-5.4 after one failure. A Claude reviewer takes over at Level 2 if either provider is off. At Level 3, work that needs an unavailable reviewer may have to wait. If neither provider can write, Levels 1–3 wait rather than switching to a Claude writer.

New work can recheck quota at reset or 30 minutes after the limit was seen, whichever comes first. GLM still waits out peak hours.

## Names and effort

Haiku, Sonnet, Opus and Fable are Claude models. Sol and Astra are GPT models. Flash is the fast GLM model; GLM-5.4 handles heavier work. Low, medium, high and xhigh describe increasing reasoning effort, not different models. A full build checks the whole project, rather than just running a test command.

Rules fingerprint: 8fbeba2f02f9c4bce890dc6c2e4cfbcb7a425b775738ca7d6f2a1fefa0fc15e4
