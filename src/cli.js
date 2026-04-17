import { createHash } from "node:crypto";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  realpathSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const EXIT_OK = 0;
const EXIT_ERROR = 1;
const EXIT_PROFILE_NOT_FOUND = 2;
const EXIT_AUTH_UNAVAILABLE = 3;
const AUTH_FILE_MODE = 0o600;
const DEFAULT_SWITCH_HOME = getDefaultSwitchHome();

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
      "",
      "Environment:",
      `  CODEX_HOME         Override Codex home (default: ${paths.codexHome})`,
      `  CODEX_SWITCH_HOME  Override snapshot storage (default: ${paths.switchHome})`,
      "",
    ].join("\n"),
  );
}

function resolveHome(env) {
  return env.HOME || homedir();
}

export function getDefaultSwitchHome(moduleUrl = import.meta.url) {
  const filePath = fileURLToPath(moduleUrl);
  const modulePath = existsSync(filePath) ? realpathSync(filePath) : filePath;
  const projectRoot = path.dirname(path.dirname(modulePath));
  return path.join(projectRoot, ".codex-profiles");
}

function getPaths(env) {
  const home = resolveHome(env);
  const codexHome = env.CODEX_HOME || path.join(home, ".codex");
  const switchHome = env.CODEX_SWITCH_HOME || DEFAULT_SWITCH_HOME;
  return {
    home,
    codexHome,
    switchHome,
    authPath: path.join(codexHome, "auth.json"),
    profilesDir: path.join(switchHome, "profiles"),
    backupsDir: path.join(switchHome, "backups"),
    statePath: path.join(switchHome, "state.json"),
  };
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
  writeFileSync(path.join(profileDir, "auth.json"), normalizeJsonText(authText), "utf8");
  writeFileSync(path.join(profileDir, "meta.json"), encodeJson(meta), "utf8");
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

function expectProfileName(name) {
  if (!name) {
    throw new Error("Profile name is required.");
  }
  if (!isValidProfileName(name)) {
    throw new Error("Profile name may only contain letters, numbers, dot, underscore, and dash.");
  }
  return name;
}

function ensureDir(dirPath) {
  mkdirSync(dirPath, { recursive: true });
}

function isValidProfileName(name) {
  return /^[A-Za-z0-9._-]+$/.test(name);
}

function readAuthText(paths) {
  if (!existsSync(paths.authPath)) {
    throw authUnavailable(`Current auth file is unavailable at ${paths.authPath}`);
  }
  return readFileSync(paths.authPath, "utf8");
}

function parseCurrentAuth(authText, authPath) {
  let auth;
  try {
    auth = JSON.parse(authText);
  } catch {
    throw authUnavailable(`Current auth file is invalid JSON at ${authPath}`);
  }

  validateChatgptAuth(auth, authPath);
  return auth;
}

function validateChatgptAuth(auth, authPath) {
  if (auth?.auth_mode !== "chatgpt") {
    throw authUnavailable(`Current auth file is not ChatGPT auth at ${authPath}`);
  }
  if (!auth?.tokens || typeof auth.tokens !== "object") {
    throw authUnavailable(`Current auth file is missing tokens at ${authPath}`);
  }
}

function authUnavailable(message) {
  const error = new Error(message);
  error.code = "AUTH_UNAVAILABLE";
  return error;
}

function profileNotFound(name) {
  const error = new Error(`Profile not found: ${name}`);
  error.code = "PROFILE_NOT_FOUND";
  return error;
}

function loadProfiles(paths) {
  if (!existsSync(paths.profilesDir)) {
    return [];
  }

  return readdirSync(paths.profilesDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort((a, b) => a.localeCompare(b))
    .map((name) => loadProfile(paths, name, { allowInvalid: true }))
    .filter(Boolean);
}

function loadProfile(paths, name, options = {}) {
  const profileDir = path.join(paths.profilesDir, name);
  const authPath = path.join(profileDir, "auth.json");
  const metaPath = path.join(profileDir, "meta.json");

  if (!existsSync(profileDir) || !existsSync(authPath) || !existsSync(metaPath)) {
    if (options.allowInvalid) {
      return null;
    }
    throw profileNotFound(name);
  }

  try {
    const authText = readFileSync(authPath, "utf8");
    const meta = JSON.parse(readFileSync(metaPath, "utf8"));
    return { name, authText, meta };
  } catch {
    if (options.allowInvalid) {
      return {
        name,
        authText: "",
        meta: { name, invalid: true, authHash: null, email: null, planType: null, workspaceId: null },
      };
    }
    throw new Error(`Profile is invalid: ${name}`);
  }
}

function tryReadCurrent(paths) {
  try {
    const authText = readAuthText(paths);
    return { auth: parseCurrentAuth(authText, paths.authPath), authText };
  } catch {
    return null;
  }
}

function readState(paths) {
  if (!existsSync(paths.statePath)) {
    return {};
  }

  try {
    return JSON.parse(readFileSync(paths.statePath, "utf8"));
  } catch {
    return {};
  }
}

function writeState(paths, patch) {
  ensureDir(paths.switchHome);
  const nextState = {
    ...readState(paths),
    ...patch,
    updatedAt: new Date().toISOString(),
  };
  atomicWriteFile(paths.statePath, encodeJson(nextState));
}

function buildDeleteStatePatch(paths, profile, name) {
  const state = readState(paths);
  const patch = {};

  if (state.lastAddedName === name) {
    patch.lastAddedName = undefined;
  }
  if (state.lastUsedName === name) {
    patch.lastUsedName = undefined;
  }
  if (state.lastUsedAuthHash === profile.meta.authHash) {
    patch.lastUsedAuthHash = undefined;
  }

  return patch;
}

function encodeJson(value) {
  return `${JSON.stringify(value, null, 2)}\n`;
}

function normalizeJsonText(text) {
  return `${JSON.stringify(JSON.parse(text), null, 2)}\n`;
}

function atomicWriteFile(filePath, content, mode = null) {
  const dirPath = path.dirname(filePath);
  ensureDir(dirPath);
  const tmpPath = path.join(dirPath, `.tmp-${path.basename(filePath)}-${process.pid}-${Date.now()}`);
  writeFileSync(tmpPath, content, "utf8");
  if (mode !== null) {
    chmodSync(tmpPath, mode);
  }
  renameSync(tmpPath, filePath);
  if (mode !== null) {
    chmodSync(filePath, mode);
  }
}

function decodeJwtPart(token, partIndex) {
  if (typeof token !== "string") {
    return null;
  }

  const parts = token.split(".");
  if (parts.length < 2 || !parts[partIndex]) {
    return null;
  }

  const base64 = parts[partIndex].replace(/-/g, "+").replace(/_/g, "/");
  const padded = base64.padEnd(Math.ceil(base64.length / 4) * 4, "=");

  try {
    return JSON.parse(Buffer.from(padded, "base64").toString("utf8"));
  } catch {
    return null;
  }
}

function firstDefined(...values) {
  for (const value of values) {
    if (value !== undefined && value !== null && value !== "") {
      return value;
    }
  }
  return null;
}

function extractMetadata(auth, name = null) {
  const idPayload = decodeJwtPart(auth?.tokens?.id_token, 1) || {};
  const accessPayload = decodeJwtPart(auth?.tokens?.access_token, 1) || {};
  const idAuth = idPayload["https://api.openai.com/auth"] || {};
  const accessAuth = accessPayload["https://api.openai.com/auth"] || {};
  const profilePayload = accessPayload["https://api.openai.com/profile"] || {};
  const organizations = Array.isArray(idAuth.organizations) ? idAuth.organizations : [];
  const defaultOrg = organizations.find((item) => item?.is_default) || organizations[0] || null;

  return {
    schemaVersion: 1,
    name,
    createdAt: new Date().toISOString(),
    authMode: auth?.auth_mode ?? null,
    accountId: firstDefined(auth?.tokens?.account_id, idAuth.chatgpt_account_id, accessAuth.chatgpt_account_id),
    email: firstDefined(idPayload.email, profilePayload.email),
    planType: firstDefined(idAuth.chatgpt_plan_type, accessAuth.chatgpt_plan_type),
    workspaceId: firstDefined(accessAuth.workspace_id, idAuth.workspace_id, defaultOrg?.id),
    authHash: hashAuth(auth),
  };
}

function hashAuth(auth) {
  return createHash("sha256").update(JSON.stringify(auth)).digest("hex");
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
