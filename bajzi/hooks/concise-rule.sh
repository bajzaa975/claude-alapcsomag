#!/usr/bin/env bash
# SessionStart hook — the concise-talk rule, sent as context on EVERY source (startup, clear,
# compact, resume), so it survives /clear and compaction.
#
# Reads no stdin and no file; always exit 0. concise-rule.test.js checks only the opening words
# and one phrase of the text, not every word; keep the spec (§5.3) in step when it changes.
printf '%s\n' '{"hookSpecificOutput":{"hookEventName":"SessionStart","additionalContext":"TALK CONCISELY - MANDATORY. Answer in as few words as the content needs: no recaps of what you did, no restating the question, no option tours, no closing summaries, no filler. Code, commands and requested reports stay complete. Owner question cards (ask_owner) are exempt: explain every option in plain words, with what it does and its consequence, so the owner can decide from the card alone. If something is unclear the owner will ask back."}}'
