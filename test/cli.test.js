import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { getDefaultSwitchHome, runCli } from "../src/cli.js";

function createHarness() {
  const root = mkdtempSync(path.join(tmpdir(), "codex-switch-"));
  const home = path.join(root, "home");
  const codexHome = path.join(home, ".codex");
  const switchHome = path.join(home, ".codex-profiles");
  mkdirSync(codexHome, { recursive: true });

  const env = {
    HOME: home,
    CODEX_HOME: codexHome,
    CODEX_SWITCH_HOME: switchHome,
  };

  const stdout = createCapture();
  const stderr = createCapture();

  return {
    root,
    env,
    stdout,
    stderr,
    authPath: path.join(codexHome, "auth.json"),
    switchHome,
    cleanup() {
      rmSync(root, { recursive: true, force: true });
    },
  };
}

function createCapture() {
  let chunks = "";
  return {
    write(value) {
      chunks += String(value);
    },
    read() {
      return chunks;
    },
    reset() {
      chunks = "";
    },
  };
}

function base64UrlJson(value) {
  return Buffer.from(JSON.stringify(value)).toString("base64url");
}

function createJwt(payload) {
  return `header.${base64UrlJson(payload)}.sig`;
}

function createAuth({ accountId, email, planType, workspaceId }) {
  return {
    auth_mode: "chatgpt",
    OPENAI_API_KEY: null,
    tokens: {
      id_token: createJwt({
        email,
        "https://api.openai.com/auth": {
          chatgpt_account_id: accountId,
          chatgpt_plan_type: planType,
          organizations: workspaceId
            ? [{ id: workspaceId, is_default: true, title: "Default" }]
            : [],
        },
      }),
      access_token: createJwt({
        "https://api.openai.com/auth": {
          chatgpt_account_id: accountId,
          chatgpt_plan_type: planType,
          workspace_id: workspaceId,
        },
        "https://api.openai.com/profile": {
          email,
        },
      }),
      refresh_token: `refresh-${accountId}`,
      account_id: accountId,
    },
    last_refresh: "2026-04-04T00:00:00.000Z",
  };
}

function writeAuth(authPath, auth) {
  writeFileSync(authPath, `${JSON.stringify(auth, null, 2)}\n`, "utf8");
}

test("default snapshot path follows the executable project directory", () => {
  const fakeModuleUrl = pathToFileURL("/tmp/example-project/src/cli.js").href;
  assert.equal(getDefaultSwitchHome(fakeModuleUrl), "/tmp/example-project/.codex-profiles");
});

test("add saves current auth as a profile and current resolves it", async () => {
  const h = createHarness();
  try {
    writeAuth(
      h.authPath,
      createAuth({
        accountId: "acct-team",
        email: "team@example.com",
        planType: "team",
        workspaceId: "org-team",
      }),
    );

    assert.equal(await runCli(["add", "team"], h.env, h.stdout, h.stderr), 0);
    assert.match(h.stdout.read(), /Saved profile 'team'/);

    h.stdout.reset();
    assert.equal(await runCli(["current"], h.env, h.stdout, h.stderr), 0);
    assert.match(h.stdout.read(), /matchedProfile: team/);

    const metaPath = path.join(h.switchHome, "profiles", "team", "meta.json");
    const meta = JSON.parse(readFileSync(metaPath, "utf8"));
    assert.equal(meta.planType, "team");
    assert.equal(meta.email, "team@example.com");
    assert.equal(meta.workspaceId, "org-team");
  } finally {
    h.cleanup();
  }
});

test("list marks the profile matching the current auth", async () => {
  const h = createHarness();
  try {
    writeAuth(
      h.authPath,
      createAuth({
        accountId: "acct-plus",
        email: "plus@example.com",
        planType: "plus",
        workspaceId: "org-plus",
      }),
    );

    await runCli(["add", "plus"], h.env, h.stdout, h.stderr);
    h.stdout.reset();

    writeAuth(
      h.authPath,
      createAuth({
        accountId: "acct-business",
        email: "biz@example.com",
        planType: "business",
        workspaceId: "org-biz",
      }),
    );

    await runCli(["add", "business"], h.env, h.stdout, h.stderr);
    h.stdout.reset();

    writeAuth(
      h.authPath,
      createAuth({
        accountId: "acct-plus",
        email: "plus@example.com",
        planType: "plus",
        workspaceId: "org-plus",
      }),
    );

    assert.equal(await runCli(["list"], h.env, h.stdout, h.stderr), 0);
    const output = h.stdout.read();
    assert.match(output, /\* plus .*current/);
    assert.match(output, /  business /);
  } finally {
    h.cleanup();
  }
});

test("list shows a short account id so similar profiles are distinguishable", async () => {
  const h = createHarness();
  try {
    writeAuth(
      h.authPath,
      createAuth({
        accountId: "acct-alpha-1234",
        email: "same@example.com",
        planType: "plus",
        workspaceId: "org-shared",
      }),
    );
    await runCli(["add", "wdw-plus"], h.env, h.stdout, h.stderr);
    h.stdout.reset();

    writeAuth(
      h.authPath,
      createAuth({
        accountId: "acct-beta-5678",
        email: "same@example.com",
        planType: "team",
        workspaceId: "org-shared",
      }),
    );
    await runCli(["add", "wdw-busz"], h.env, h.stdout, h.stderr);
    h.stdout.reset();

    writeAuth(
      h.authPath,
      createAuth({
        accountId: "acct-alpha-1234",
        email: "same@example.com",
        planType: "plus",
        workspaceId: "org-shared",
      }),
    );

    assert.equal(await runCli(["list"], h.env, h.stdout, h.stderr), 0);
    const output = h.stdout.read();
    assert.match(output, /wdw-plus  plan=plus  account=acct-alp  email=same@example\.com  workspace=org-shared \[current\]/);
    assert.match(output, /wdw-busz  plan=team  account=acct-bet  email=same@example\.com  workspace=org-shared/);
  } finally {
    h.cleanup();
  }
});

test("completion bash prints a registration script", async () => {
  const h = createHarness();
  try {
    assert.equal(await runCli(["completion", "bash"], h.env, h.stdout, h.stderr), 0);
    const output = h.stdout.read();
    assert.match(output, /_codex_switch_completion\(\)/);
    assert.match(output, /complete -o default -o nosort -F _codex_switch_completion codex-switch/);
    assert.match(output, /codex-switch __complete/);
  } finally {
    h.cleanup();
  }
});

test("help only documents init for user-facing Bash setup", async () => {
  const h = createHarness();
  try {
    assert.equal(await runCli(["help"], h.env, h.stdout, h.stderr), 0);
    const output = h.stdout.read();
    assert.match(output, /init bash/);
    assert.doesNotMatch(output, /completion bash/);
  } finally {
    h.cleanup();
  }
});

test("init bash appends a completion hook to .bashrc", async () => {
  const h = createHarness();
  try {
    const bashrcPath = path.join(h.env.HOME, ".bashrc");

    assert.equal(await runCli(["init", "bash"], h.env, h.stdout, h.stderr), 0);
    assert.match(h.stdout.read(), /Initialized Bash integration/);

    const bashrc = readFileSync(bashrcPath, "utf8");
    assert.match(bashrc, /# >>> codex-switch >>>/);
    assert.match(bashrc, /source <\(codex-switch completion bash\)/);
    assert.match(bashrc, /# <<< codex-switch <<</);
  } finally {
    h.cleanup();
  }
});

test("init bash is idempotent when the hook already exists", async () => {
  const h = createHarness();
  try {
    const bashrcPath = path.join(h.env.HOME, ".bashrc");

    assert.equal(await runCli(["init", "bash"], h.env, h.stdout, h.stderr), 0);
    const first = readFileSync(bashrcPath, "utf8");

    h.stdout.reset();
    assert.equal(await runCli(["init", "bash"], h.env, h.stdout, h.stderr), 0);
    assert.match(h.stdout.read(), /already configured/);

    const second = readFileSync(bashrcPath, "utf8");
    assert.equal(second, first);
  } finally {
    h.cleanup();
  }
});

test("shell completion suggests commands and saved profile names", async () => {
  const h = createHarness();
  try {
    writeAuth(
      h.authPath,
      createAuth({
        accountId: "acct-plus",
        email: "plus@example.com",
        planType: "plus",
        workspaceId: "org-plus",
      }),
    );
    await runCli(["add", "lesy-plus"], h.env, h.stdout, h.stderr);
    h.stdout.reset();

    const commandEnv = {
      ...h.env,
      CODEX_SWITCH_COMPLETE_CWORD: "0",
    };
    assert.equal(await runCli(["__complete", "cu"], commandEnv, h.stdout, h.stderr), 0);
    assert.equal(h.stdout.read(), "current\n");

    h.stdout.reset();
    const profileEnv = {
      ...h.env,
      CODEX_SWITCH_COMPLETE_CWORD: "1",
    };
    assert.equal(await runCli(["__complete", "use", "les"], profileEnv, h.stdout, h.stderr), 0);
    assert.equal(h.stdout.read(), "lesy-plus\n");
  } finally {
    h.cleanup();
  }
});

test("use backs up current auth and replaces it with the chosen profile", async () => {
  const h = createHarness();
  try {
    const plusAuth = createAuth({
      accountId: "acct-plus",
      email: "plus@example.com",
      planType: "plus",
      workspaceId: "org-plus",
    });
    const businessAuth = createAuth({
      accountId: "acct-business",
      email: "biz@example.com",
      planType: "business",
      workspaceId: "org-biz",
    });

    writeAuth(h.authPath, plusAuth);
    await runCli(["add", "plus"], h.env, h.stdout, h.stderr);

    writeAuth(h.authPath, businessAuth);
    await runCli(["add", "business"], h.env, h.stdout, h.stderr);
    h.stdout.reset();

    assert.equal(await runCli(["use", "plus"], h.env, h.stdout, h.stderr), 0);
    assert.match(h.stdout.read(), /Switched to profile 'plus'/);

    const current = JSON.parse(readFileSync(h.authPath, "utf8"));
    assert.equal(current.tokens.account_id, "acct-plus");

    const backups = readdirSync(path.join(h.switchHome, "backups"));
    assert.equal(backups.length, 1);

    const state = JSON.parse(readFileSync(path.join(h.switchHome, "state.json"), "utf8"));
    assert.equal(state.lastUsedName, "plus");
  } finally {
    h.cleanup();
  }
});

test("use restores a profile even when current auth is missing", async () => {
  const h = createHarness();
  try {
    const plusAuth = createAuth({
      accountId: "acct-plus",
      email: "plus@example.com",
      planType: "plus",
      workspaceId: "org-plus",
    });

    writeAuth(h.authPath, plusAuth);
    await runCli(["add", "plus"], h.env, h.stdout, h.stderr);
    h.stdout.reset();

    rmSync(h.authPath, { force: true });

    assert.equal(await runCli(["use", "plus"], h.env, h.stdout, h.stderr), 0);
    assert.match(h.stdout.read(), /Switched to profile 'plus'/);
    assert.match(h.stdout.read(), /backup: -/);

    const current = JSON.parse(readFileSync(h.authPath, "utf8"));
    assert.equal(current.tokens.account_id, "acct-plus");

    const backups = readdirSync(path.join(h.switchHome, "backups"));
    assert.equal(backups.length, 0);
  } finally {
    h.cleanup();
  }
});

test("delete removes a saved profile and clears related state", async () => {
  const h = createHarness();
  try {
    const plusAuth = createAuth({
      accountId: "acct-plus",
      email: "plus@example.com",
      planType: "plus",
      workspaceId: "org-plus",
    });
    const teamAuth = createAuth({
      accountId: "acct-team",
      email: "team@example.com",
      planType: "team",
      workspaceId: "org-team",
    });

    writeAuth(h.authPath, plusAuth);
    await runCli(["add", "plus"], h.env, h.stdout, h.stderr);
    h.stdout.reset();

    writeAuth(h.authPath, teamAuth);
    await runCli(["add", "team"], h.env, h.stdout, h.stderr);
    await runCli(["use", "plus"], h.env, h.stdout, h.stderr);
    h.stdout.reset();

    assert.equal(await runCli(["delete", "plus"], h.env, h.stdout, h.stderr), 0);
    assert.match(h.stdout.read(), /Deleted profile 'plus'/);
    assert.equal(readdirSync(path.join(h.switchHome, "profiles")).includes("plus"), false);

    const state = JSON.parse(readFileSync(path.join(h.switchHome, "state.json"), "utf8"));
    assert.equal("lastUsedName" in state, false);
    assert.equal("lastUsedAuthHash" in state, false);

    h.stdout.reset();
    assert.equal(await runCli(["list"], h.env, h.stdout, h.stderr), 0);
    assert.doesNotMatch(h.stdout.read(), /plus/);
    assert.match(h.stdout.read(), /team/);
  } finally {
    h.cleanup();
  }
});

test("returns exit code 3 when current auth is missing", async () => {
  const h = createHarness();
  try {
    assert.equal(await runCli(["current"], h.env, h.stdout, h.stderr), 3);
    assert.match(h.stderr.read(), /Current auth file is unavailable/);
  } finally {
    h.cleanup();
  }
});

test("returns exit code 2 when target profile does not exist", async () => {
  const h = createHarness();
  try {
    writeAuth(
      h.authPath,
      createAuth({
        accountId: "acct-plus",
        email: "plus@example.com",
        planType: "plus",
        workspaceId: "org-plus",
      }),
    );

    assert.equal(await runCli(["use", "missing"], h.env, h.stdout, h.stderr), 2);
    assert.match(h.stderr.read(), /Profile not found: missing/);

    h.stderr.reset();
    assert.equal(await runCli(["delete", "missing"], h.env, h.stdout, h.stderr), 2);
    assert.match(h.stderr.read(), /Profile not found: missing/);
  } finally {
    h.cleanup();
  }
});
