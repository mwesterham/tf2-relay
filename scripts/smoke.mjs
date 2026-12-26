// Startup smoke test: start the built service and require GET /healthz == 200.
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";

const port = process.env.SMOKE_PORT ?? "8080";
const path = process.env.SMOKE_HEALTH_PATH ?? "/healthz";
const entry = "dist/index.js";
const url = `http://127.0.0.1:${port}${path}`;

if (!existsSync(entry)) {
  console.error(`smoke: ${entry} not found; run "npm run build" first`);
  process.exit(1);
}

const child = spawn("node", [entry], {
  env: { ...process.env, SOURCE_URL: "ws://127.0.0.1:1", RELAY_PORT: port },
  stdio: ["ignore", "pipe", "pipe"],
});
let output = "";
child.stdout.on("data", (d) => (output += d));
child.stderr.on("data", (d) => (output += d));
let exited = false;
let exitCode = null;
child.on("exit", (code, sig) => {
  exited = true;
  exitCode = code ?? sig;
});

async function stop() {
  if (exited) return;
  child.kill("SIGTERM");
  const deadline = Date.now() + 3000;
  while (!exited && Date.now() < deadline) await new Promise((r) => setTimeout(r, 50));
  if (!exited) child.kill("SIGKILL");
}
for (const sig of ["SIGINT", "SIGTERM"]) {
  process.on(sig, () => stop().finally(() => process.exit(1)));
}

async function run() {
  const deadline = Date.now() + 15000;
  while (Date.now() < deadline) {
    if (exited) return `service exited early (code ${exitCode})`;
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(2000) });
      if (res.status === 200) {
        console.log(`smoke: GET ${url} -> 200 OK`);
        return null;
      }
      return `GET ${url} -> ${res.status}, expected 200`;
    } catch {
      // not listening yet
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  return `timed out after 15s waiting for ${url}`;
}

let failure;
try {
  failure = await run();
} finally {
  await stop();
}
if (failure) {
  console.error(`smoke: FAIL: ${failure}\n--- service output ---\n${output}`);
  process.exit(1);
}
process.exit(0);
