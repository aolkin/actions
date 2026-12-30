// Runs the action's start and end as the runner would, against a stub issuer.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, beforeEach, test } from "node:test";

let requests = [];
let status = 200;
let placeholders;
const server = createServer(async (request, response) => {
  let body = "";
  for await (const chunk of request) body += chunk;
  requests.push({ url: request.url, auth: request.headers.authorization, body: body && JSON.parse(body) });
  const replies = {
    "/exchange": status === 200
      ? { env: { TOKEN: "minted", CERT: "a=1\nb=2" }, secrets: { KEY: "one%\ntwo", OTHER: "plain" }, revocable: ["minted"], placeholders }
      : { error: "environment must be main" },
    "/revoke": { revoked: true },
  };
  const path = new URL(request.url, "http://x").pathname;
  response.statusCode = path === "/exchange" ? status : 200;
  response.end(JSON.stringify(path === "/oidc" ? { value: "the.jwt" } : replies[path]));
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
after(() => server.close());
const origin = `http://127.0.0.1:${server.address().port}`;

let dir;
beforeEach(() => {
  requests = [];
  status = 200;
  placeholders = [];
  dir = mkdtempSync(join(tmpdir(), "action-"));
  for (const file of ["env", "output", "state"]) writeFileSync(join(dir, file), "");
});

const run = (env = {}) =>
  new Promise((resolve) => {
    const options = {
      env: {
        PATH: process.env.PATH,
        NO_PROXY: "127.0.0.1",
        INPUT_URL: `${origin}/`,
        GITHUB_REPOSITORY: "Owner/app",
        ACTIONS_ID_TOKEN_REQUEST_URL: `${origin}/oidc?x=1`,
        ACTIONS_ID_TOKEN_REQUEST_TOKEN: "runner",
        GITHUB_ENV: join(dir, "env"),
        GITHUB_OUTPUT: join(dir, "output"),
        GITHUB_STATE: join(dir, "state"),
        RUNNER_TEMP: dir,
        ...env,
      },
    };
    execFile(process.execPath, [join(import.meta.dirname, "index.js")], options, (error, stdout) =>
      resolve({ code: error?.code ?? 0, stdout }),
    );
  });

/** Parses one of the runner's files: `name=value` lines, and values of several lines between markers. */
const read = (file) =>
  Object.fromEntries(
    [...readFileSync(join(dir, file), "utf8").matchAll(/^(\w[\w-]*)(?:=(.*)|<<(.+)\n([\s\S]*?)\n\3)$/gm)].map((m) => [
      m[1],
      m[2] ?? m[4],
    ]),
  );

/** Runs the end of the job, with the state that the start saved. */
const finish = () => run(Object.fromEntries(Object.entries(read("state")).map(([k, v]) => [`STATE_${k}`, v])));

test("exports, writes and masks the credentials, then takes them back", async () => {
  const { code, stdout } = await run();
  assert.equal(code, 0, stdout);
  assert.equal(requests[0].url, `/oidc?x=1&audience=${encodeURIComponent(origin)}`);
  assert.deepEqual(requests[1], { url: "/exchange", auth: "Bearer the.jwt", body: { policy: "app" } });

  assert.deepEqual(read("env"), { TOKEN: "minted", CERT: "a=1\nb=2" });
  const file = read("output")["secrets-file"];
  assert.deepEqual(JSON.parse(readFileSync(file, "utf8")), { KEY: "one%\ntwo", OTHER: "plain" });
  assert.equal(statSync(file).mode & 0o777, 0o600);
  for (const masked of ["the.jwt", "minted", "one%25%0Atwo", "one%25", "two", "plain"]) {
    assert.ok(stdout.split("\n").includes(`::add-mask::${masked}`), masked);
  }
  const unmasked = stdout.split("\n").filter((line) => !line.startsWith("::add-mask::")).join("\n");
  assert.doesNotMatch(unmasked, /minted|plain|the\.jwt/);

  const post = await finish();
  assert.equal(post.code, 0);
  assert.ok(!existsSync(file));
  assert.deepEqual(requests.at(-1).body, { token: "minted" });
});

test("fails with the issuer's reason, and hands nothing over", async () => {
  status = 403;
  const { code, stdout } = await run();
  assert.equal(code, 1);
  assert.match(stdout, /::error::secret-broker: 403 environment must be main/);
  assert.deepEqual(read("env"), {});

  requests = [];
  assert.equal((await finish()).code, 0);
  assert.equal(requests.length, 0);
});

test("fails on placeholders, unless they're allowed", async () => {
  placeholders = ["app-key (an ID)"];
  const refused = await run();
  assert.equal(refused.code, 1);
  assert.match(refused.stdout, /::error::not filled in yet in Bitwarden: app-key \(an ID\)/);
  assert.deepEqual(read("env"), {});
  await finish();
  assert.deepEqual(requests.at(-1).body, { token: "minted" });

  const { code, stdout } = await run({ INPUT_ALLOW_PLACEHOLDERS: "true" });
  assert.equal(code, 0);
  assert.match(stdout, /::warning::not filled in yet in Bitwarden: app-key/);
  assert.equal(read("env").TOKEN, "minted");
});

test("defaults to the owner's issuer, and takes another policy", async () => {
  // Fails at the OIDC token, so that nothing is sent to the default address.
  status = 500;
  await run({ INPUT_URL: "", ACTIONS_ID_TOKEN_REQUEST_URL: `${origin}/exchange` });
  const audience = new URL(requests[0].url, origin).searchParams.get("audience");
  assert.equal(audience, "https://secret-broker-issuer.owner-auth.workers.dev");

  status = 200;
  await run({ INPUT_POLICY: "other" });
  assert.deepEqual(requests.at(-1).body, { policy: "other" });
});

test("needs https and the id-token permission", async () => {
  assert.match((await run({ INPUT_URL: "http://issuer.test" })).stdout, /must use https/);
  assert.match((await run({ ACTIONS_ID_TOKEN_REQUEST_URL: "" })).stdout, /id-token: write/);
  assert.equal(requests.length, 0);
});
