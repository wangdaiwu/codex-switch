import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const DEFAULT_SWITCH_HOME = getDefaultSwitchHome();

export function getDefaultSwitchHome(moduleUrl = import.meta.url) {
  const filePath = fileURLToPath(moduleUrl);
  const modulePath = existsSync(filePath) ? realpathSync(filePath) : filePath;
  const projectRoot = path.dirname(path.dirname(modulePath));
  return path.join(projectRoot, ".codex-profiles");
}

export function getPaths(env) {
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

export function expectProfileName(name) {
  if (!name) {
    throw new Error("Profile name is required.");
  }
  if (!isValidProfileName(name)) {
    throw new Error("Profile name may only contain letters, numbers, dot, underscore, and dash.");
  }
  return name;
}

export function ensureDir(dirPath) {
  mkdirSync(dirPath, { recursive: true });
}

export function loadProfiles(paths) {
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

export function loadProfile(paths, name, options = {}) {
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

export function readState(paths) {
  if (!existsSync(paths.statePath)) {
    return {};
  }

  try {
    return JSON.parse(readFileSync(paths.statePath, "utf8"));
  } catch {
    return {};
  }
}

export function writeState(paths, patch) {
  ensureDir(paths.switchHome);
  const nextState = {
    ...readState(paths),
    ...patch,
    updatedAt: new Date().toISOString(),
  };
  atomicWriteFile(paths.statePath, encodeJson(nextState));
}

export function buildDeleteStatePatch(paths, profile, name) {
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

export function encodeJson(value) {
  return `${JSON.stringify(value, null, 2)}\n`;
}

export function normalizeJsonText(text) {
  return `${JSON.stringify(JSON.parse(text), null, 2)}\n`;
}

export function atomicWriteFile(filePath, content, mode = null) {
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

function resolveHome(env) {
  return env.HOME || homedir();
}

function isValidProfileName(name) {
  return /^[A-Za-z0-9._-]+$/.test(name);
}

function profileNotFound(name) {
  const error = new Error(`Profile not found: ${name}`);
  error.code = "PROFILE_NOT_FOUND";
  return error;
}
