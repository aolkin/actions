// Runs twice: to get the job's credentials, and again when the job ends, to take them back.
import { randomUUID } from "node:crypto";
import { appendFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const { env } = process;
const [owner, repository] = env.GITHUB_REPOSITORY.split("/");

/** The runner needs these three characters percent-encoded. */
const command = (name, text) => console.log(`::${name}::${text.replace(/[%\r\n]/g, encodeURIComponent)}`);

/** Hides a value in the job's log: whole, and line by line, which is how the runner matches. */
function mask(value) {
  for (const text of new Set([value, ...value.split(/\r?\n/)])) if (text.trim()) command("add-mask", text);
}

async function request(who, url, options) {
  const response = await fetch(url, { redirect: "error", signal: AbortSignal.timeout(30_000), ...options });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(`${who}: ${response.status} ${body.error ?? ""}`);
  return body;
}

function callIssuer(path, body, headers) {
  return request("secret-broker", issuer() + path, { method: "POST", headers, body: JSON.stringify(body) });
}

function issuer() {
  const url = new URL(env.INPUT_URL || `https://secret-broker-issuer.${owner}-auth.workers.dev`);
  // Loopback is for the tests.
  if (url.protocol !== "https:" && url.hostname !== "127.0.0.1") throw new Error("url must use https");
  return url.origin;
}

async function start() {
  const audience = issuer();
  if (!env.ACTIONS_ID_TOKEN_REQUEST_URL) throw new Error("the job needs `permissions: id-token: write`");
  const url = new URL(env.ACTIONS_ID_TOKEN_REQUEST_URL);
  url.searchParams.set("audience", audience);
  const { value: jwt } = await request("GitHub's OIDC token", url, {
    headers: { authorization: `Bearer ${env.ACTIONS_ID_TOKEN_REQUEST_TOKEN}` },
  });
  mask(jwt);

  const issued = await callIssuer("/exchange", { policy: env.INPUT_POLICY || repository }, { authorization: `Bearer ${jwt}` });
  for (const value of [...Object.values(issued.env), ...Object.values(issued.secrets), ...issued.revocable]) mask(value);

  const file = join(env.RUNNER_TEMP, `secret-broker-${randomUUID()}.json`);
  // First, so that what was issued is taken back even if something below fails.
  appendFileSync(env.GITHUB_STATE, `issued=${JSON.stringify({ file, revocable: issued.revocable })}\n`);
  // An issuer that refuses placeholders itself doesn't list any.
  const { placeholders = [] } = issued;
  if (placeholders.length > 0) {
    const message = `not filled in yet in Bitwarden: ${placeholders.join(", ")}`;
    if (env.INPUT_ALLOW_PLACEHOLDERS !== "true") throw new Error(message);
    command("warning", message);
  }
  for (const [name, value] of Object.entries(issued.env)) {
    // A value may have several lines, so it ends at a marker that nobody could have put in it.
    const marker = randomUUID();
    appendFileSync(env.GITHUB_ENV, [`${name}<<${marker}`, value, marker, ""].join("\n"));
  }
  if (Object.keys(issued.secrets).length > 0) {
    writeFileSync(file, JSON.stringify(issued.secrets), { mode: 0o600, flag: "wx" });
    appendFileSync(env.GITHUB_OUTPUT, `secrets-file=${file}\n`);
  }
  console.log(`secret-broker: issued ${Object.keys({ ...issued.env, ...issued.secrets }).join(", ")}`);
}

/** Never fails the job: a token that can't be revoked expires by itself. */
async function finish() {
  if (!env.STATE_issued) return;
  const { file, revocable } = JSON.parse(env.STATE_issued);
  rmSync(file, { force: true });
  for (const token of revocable) {
    try {
      const { revoked } = await callIssuer("/revoke", { token });
      console.log(`secret-broker: ${revoked ? "revoked a token" : "a token was already gone"}`);
    } catch (error) {
      command("warning", `couldn't revoke a token, which will expire by itself: ${error.message}`);
    }
  }
}

if (env.STATE_started) {
  await finish();
} else {
  // Before anything can fail, because the second run happens even then.
  appendFileSync(env.GITHUB_STATE, "started=true\n");
  await start().catch((error) => {
    command("error", error.message);
    process.exitCode = 1;
  });
}
