import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";

export function readAuthText(paths) {
  if (!existsSync(paths.authPath)) {
    throw authUnavailable(`Current auth file is unavailable at ${paths.authPath}`);
  }
  return readFileSync(paths.authPath, "utf8");
}

export function parseCurrentAuth(authText, authPath) {
  let auth;
  try {
    auth = JSON.parse(authText);
  } catch {
    throw authUnavailable(`Current auth file is invalid JSON at ${authPath}`);
  }

  validateChatgptAuth(auth, authPath);
  return auth;
}

export function tryReadCurrent(paths) {
  try {
    const authText = readAuthText(paths);
    return { auth: parseCurrentAuth(authText, paths.authPath), authText };
  } catch {
    return null;
  }
}

export function extractMetadata(auth, name = null) {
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

export function hashAuth(auth) {
  return createHash("sha256").update(JSON.stringify(auth)).digest("hex");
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
