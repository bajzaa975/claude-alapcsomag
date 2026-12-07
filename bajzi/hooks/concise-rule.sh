#!/usr/bin/env bash
# SessionStart hook — the concise-talk rule, sent as context on EVERY source (startup, clear,
# compact, resume), so it survives /clear and compaction.
#
# Reads no stdin and no file; always exit 0. The text is pinned by concise-rule.test.js; change
# both together.
printf '%s\n' '{"hookSpecificOutput":{"hookEventName":"SessionStart","additionalContext":"TALK CONCISELY - MANDATORY. Answer in as few words as the content needs: no recaps of what you did, no restating the question, no option tours, no closing summaries, no filler. Code, commands and requested reports stay complete. If something is unclear the owner will ask back."}}'
