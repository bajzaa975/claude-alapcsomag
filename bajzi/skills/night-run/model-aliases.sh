# Sourced by the night runner and ticks. Keep config ids in step with reviewer-models.js.
claude_family(){
  [[ $1 =~ ^claude-([0-9]+-)*(opus|sonnet|haiku|fable)-[A-Za-z0-9._-]+(\[1m\])?$ ]] || return 1
  printf '%s' "${BASH_REMATCH[2]}"
}

# Only standalone numeric versions in saved prose, never paths or longer tokens.
# Repeat because two adjacent ids can share the same punctuation or space.
brief_aliases(){
  local left="(^|[[:space:]\`\"'([<{=:,;])" right="(\\.?([][:space:]\`\"')>},;:!?]|$))"
  sed -E -e ':again' \
    -e "s@${left}claude-([0-9]+-)*(opus|sonnet|haiku|fable)-[0-9]+([.-][0-9]+)*(\\[1m\\])?${right}@\\1\\3\\6@g" \
    -e 't again' "$1"
}
