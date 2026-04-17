import { chmodSync, copyFileSync, existsSync, rmSync } from "node:fs";
import path from "node:path";

import { extractMetadata, hashAuth, parseCurrentAuth, readAuthText, tryReadCurrent } from "./auth.js";
import { ensureBashInit, getShellSuggestions, parseCompletionIndex, renderBashCompletionScript } from "./shell.js";
import {
  atomicWriteFile,
  buildDeleteStatePatch,
  encodeJson,
  ensureDir,
  expectProfileName,
  getDefaultSwitchHome,
  getPaths,
  loadProfile,
  loadProfiles,
  normalizeJsonText,
  writeState,
} from "./storage.js";

const EXIT_OK = 0;
const EXIT_ERROR = 1;
const EXIT_PROFILE_NOT_FOUND = 2;
const EXIT_AUTH_UNAVAILABLE = 3;
const AUTH_FILE_MODE = 0o600;

export { getDefaultSwitchHome };

export async function runCli(args, env = process.env, stdout = process.stdout, stderr = process.stderr) {
  try {
    const [command, ...rest] = args;
    const paths = getPaths(env);

    switch (command) {
      case undefined:
      case "-h":
      case "--help":
      case "help":
        writeUsage(stdout, paths);
        return command ? EXIT_OK : EXIT_ERROR;
      case "add":
        return handleAdd(rest, paths, stdout);
      case "list":
        return handleList(paths, stdout);
      case "delete":
        return handleDelete(rest, paths, stdout);
      case "use":
        return handleUse(rest, paths, stdout);
      case "current":
        return handleCurrent(paths, stdout);
      case "completion":
        return handleCompletion(rest, stdout);
      case "init":
        return handleInit(rest, paths, stdout);
      case "__complete":
        return handleShellCompletion(rest, paths, env, stdout);
      default:
        stderr.write(`Unknown command: ${command}\n\n`);
        writeUsage(stderr, paths);
        return EXIT_ERROR;
    }
  } catch (error) {
    const code = normalizeExitCode(error);
    stderr.write(`${error.message}\n`);
    return code;
  }
}

function normalizeExitCode(error) {
  if (error?.code === "PROFILE_NOT_FOUND") {
    return EXIT_PROFILE_NOT_FOUND;
  }
  if (error?.code === "AUTH_UNAVAILABLE") {
    return EXIT_AUTH_UNAVAILABLE;
  }
  return EXIT_ERROR;
}

function writeUsage(stream, paths) {
  stream.write(
    [
      "Usage: codex-switch <command> [args]",
      "",
      "Commands:",
      "  add <name>     Save the current Codex auth.json as a named profile",
      "  list           List saved profiles and show which one matches the current auth",
      "  delete <name>  Remove the named profile from local snapshot storage",
      "  use <name>     Backup current auth.json and switch to the named profile",
      "  current        Show a summary of the current auth.json",
      "  completion bash  Print the Bash completion script",
      "  init bash      Add Bash completion setup to ~/.bashrc",
      "",
      "Environment:",
      `  CODEX_HOME         Override Codex home (default: ${paths.codexHome})`,
      `  CODEX_SWITCH_HOME  Override snapshot storage (default: ${paths.switchHome})`,
      "",
    ].join("\n"),
  );
}

function handleAdd(args, paths, stdout) {
  const name = expectProfileName(args[0]);
  ensureDir(paths.profilesDir);
  ensureDir(paths.backupsDir);
  ensureDir(paths.codexHome);

  const profileDir = path.join(paths.profilesDir, name);
  if (existsSync(profileDir)) {
    throw new Error(`Profile already exists: ${name}`);
  }

  const authText = readAuthText(paths);
  const auth = parseCurrentAuth(authText, paths.authPath);
  const meta = extractMetadata(auth, name);

  ensureDir(profileDir);
  atomicWriteFile(path.join(profileDir, "auth.json"), normalizeJsonText(authText));
  atomicWriteFile(path.join(profileDir, "meta.json"), encodeJson(meta));
  writeState(paths, { lastAddedName: name, lastAddedAt: new Date().toISOString() });

  stdout.write(
    [
      `Saved profile '${name}'.`,
      `  accountId: ${formatNullable(meta.accountId)}`,
      `  email: ${formatNullable(meta.email)}`,
      `  planType: ${formatNullable(meta.planType)}`,
      `  workspaceId: ${formatNullable(meta.workspaceId)}`,
      "",
    ].join("\n"),
  );

  return EXIT_OK;
}

function handleList(paths, stdout) {
  const profiles = loadProfiles(paths);
  if (profiles.length === 0) {
    stdout.write("No saved profiles.\n");
    return EXIT_OK;
  }

  const current = tryReadCurrent(paths);
  const currentHash = current ? hashAuth(current.auth) : null;
  const lines = profiles.map((profile) => {
    const marker = profile.meta.authHash === currentHash ? "*" : " ";
    const flags = [];
    if (profile.meta.invalid) {
      flags.push("invalid");
    }
    if (profile.meta.authHash === currentHash) {
      flags.push("current");
    }
    const suffix = flags.length > 0 ? ` [${flags.join(", ")}]` : "";
    return `${marker} ${profile.name}  plan=${formatNullable(profile.meta.planType)}  account=${formatAccountId(profile.meta.accountId)}  email=${formatNullable(profile.meta.email)}  workspace=${formatWorkspaceId(profile.meta.workspaceId)}${suffix}`;
  });

  stdout.write(`${lines.join("\n")}\n`);
  return EXIT_OK;
}

function handleDelete(args, paths, stdout) {
  const name = expectProfileName(args[0]);
  const profile = loadProfile(paths, name);
  const profileDir = path.join(paths.profilesDir, name);
  const current = tryReadCurrent(paths);
  const currentHash = current ? hashAuth(current.auth) : null;
  const wasCurrent = profile.meta.authHash != null && profile.meta.authHash === currentHash;

  rmSync(profileDir, { recursive: true, force: true });
  writeState(paths, buildDeleteStatePatch(paths, profile, name));

  stdout.write(
    [
      `Deleted profile '${name}'.`,
      `  planType: ${formatNullable(profile.meta.planType)}`,
      `  email: ${formatNullable(profile.meta.email)}`,
      `  matchedCurrent: ${wasCurrent ? "yes" : "no"}`,
      "",
    ].join("\n"),
  );

  return EXIT_OK;
}

function handleUse(args, paths, stdout) {
  const name = expectProfileName(args[0]);
  const profile = loadProfile(paths, name);

  ensureDir(paths.codexHome);
  ensureDir(paths.backupsDir);

  let backupPath = null;
  if (existsSync(paths.authPath)) {
    const timestamp = new Date().toISOString().replace(/[:]/g, "-");
    backupPath = path.join(paths.backupsDir, `${timestamp}.auth.json`);
    copyFileSync(paths.authPath, backupPath);
    chmodSync(backupPath, AUTH_FILE_MODE);
  }

  atomicWriteFile(paths.authPath, profile.authText, AUTH_FILE_MODE);
  writeState(paths, {
    lastUsedName: name,
    lastSwitchedAt: new Date().toISOString(),
    lastUsedAuthHash: profile.meta.authHash,
  });

  stdout.write(
    [
      `Switched to profile '${name}'.`,
      `  backup: ${backupPath ?? "-"}`,
      `  planType: ${formatNullable(profile.meta.planType)}`,
      `  email: ${formatNullable(profile.meta.email)}`,
      "Open a new Codex session to pick up the new auth state.",
      "",
    ].join("\n"),
  );

  return EXIT_OK;
}

function handleCurrent(paths, stdout) {
  const authText = readAuthText(paths);
  const auth = parseCurrentAuth(authText, paths.authPath);
  const meta = extractMetadata(auth, null);
  const profiles = loadProfiles(paths);
  const matching = profiles.find((profile) => profile.meta.authHash === meta.authHash) || null;

  stdout.write(
    [
      "Current Codex auth:",
      `  accountId: ${formatNullable(meta.accountId)}`,
      `  email: ${formatNullable(meta.email)}`,
      `  planType: ${formatNullable(meta.planType)}`,
      `  workspaceId: ${formatNullable(meta.workspaceId)}`,
      `  matchedProfile: ${matching ? matching.name : "-"}`,
      "",
    ].join("\n"),
  );

  return EXIT_OK;
}

function handleCompletion(args, stdout) {
  if (args[0] !== "bash" || args.length !== 1) {
    throw new Error("Usage: codex-switch completion bash");
  }

  stdout.write(renderBashCompletionScript());
  return EXIT_OK;
}

function handleInit(args, paths, stdout) {
  if (args[0] !== "bash" || args.length !== 1) {
    throw new Error("Usage: codex-switch init bash");
  }

  const bashrcPath = path.join(paths.home, ".bashrc");
  const result = ensureBashInit(bashrcPath);
  stdout.write(
    [
      result.changed ? "Initialized Bash integration." : "Bash integration is already configured.",
      `  bashrc: ${bashrcPath}`,
      "Open a new Bash shell or run: source ~/.bashrc",
      "",
    ].join("\n"),
  );
  return EXIT_OK;
}

function handleShellCompletion(args, paths, env, stdout) {
  const completionIndex = parseCompletionIndex(env, args.length);
  const suggestions = getShellSuggestions(args, completionIndex, paths);
  if (suggestions.length > 0) {
    stdout.write(`${suggestions.join("\n")}\n`);
  }
  return EXIT_OK;
}

function formatNullable(value) {
  return value ?? "-";
}

function formatAccountId(value) {
  if (value == null || value === "") {
    return "-";
  }

  const text = String(value);
  return text.length <= 8 ? text : text.slice(0, 8);
}

function formatWorkspaceId(value) {
  if (value == null || value === "") {
    return "-";
  }

  const text = String(value);
  return text.length <= 12 ? text : text.slice(0, 12);
}
