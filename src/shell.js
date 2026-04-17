import { existsSync, readFileSync } from "node:fs";

import { atomicWriteFile, loadProfiles } from "./storage.js";

export const COMMANDS = ["add", "list", "delete", "use", "current", "completion", "init"];

const BASH_INIT_START = "# >>> codex-switch >>>";
const BASH_INIT_END = "# <<< codex-switch <<<";

export function parseCompletionIndex(env, argCount) {
  const rawIndex = Number.parseInt(env.CODEX_SWITCH_COMPLETE_CWORD ?? "", 10);
  if (Number.isInteger(rawIndex) && rawIndex >= 0) {
    return rawIndex;
  }
  return Math.max(argCount - 1, 0);
}

export function getShellSuggestions(args, completionIndex, paths) {
  const current = args[completionIndex] ?? "";

  if (completionIndex === 0) {
    return filterByPrefix(COMMANDS, current);
  }

  const command = args[0];
  if ((command === "use" || command === "delete") && completionIndex === 1) {
    return filterByPrefix(
      loadProfiles(paths)
        .map((profile) => profile?.name)
        .filter(Boolean),
      current,
    );
  }

  if ((command === "completion" || command === "init") && completionIndex === 1) {
    return filterByPrefix(["bash"], current);
  }

  return [];
}

export function ensureBashInit(bashrcPath) {
  const existing = existsSync(bashrcPath) ? readFileSync(bashrcPath, "utf8") : "";
  if (hasBashInit(existing)) {
    return { changed: false };
  }

  const next = `${trimTrailingWhitespaceOnly(existing)}${existing === "" || existing.endsWith("\n") ? "" : "\n"}${renderBashInitBlock()}`;
  atomicWriteFile(bashrcPath, next);
  return { changed: true };
}

export function renderBashCompletionScript() {
  return `# bash completion for codex-switch
_codex_switch_completion() {
  local response
  local complete_index=$((COMP_CWORD - 1))

  COMPREPLY=()
  response="$(CODEX_SWITCH_COMPLETE_CWORD="$complete_index" codex-switch __complete "\${COMP_WORDS[@]:1}")" || return 0

  if [[ -n "$response" ]]; then
    mapfile -t COMPREPLY < <(printf '%s' "$response")
  fi
}

complete -o default -o nosort -F _codex_switch_completion codex-switch
`;
}

function filterByPrefix(values, prefix) {
  return values.filter((value) => value.startsWith(prefix));
}

function hasBashInit(content) {
  return content.includes(BASH_INIT_START) || content.includes("codex-switch completion bash");
}

function trimTrailingWhitespaceOnly(content) {
  return content.replace(/[ \t]+$/u, "");
}

function renderBashInitBlock() {
  return [
    BASH_INIT_START,
    "if command -v codex-switch >/dev/null 2>&1; then",
    "  source <(codex-switch completion bash)",
    "fi",
    BASH_INIT_END,
    "",
  ].join("\n");
}
