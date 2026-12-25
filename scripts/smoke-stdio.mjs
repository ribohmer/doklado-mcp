#!/usr/bin/env node
// Real stdio smoke test: spawns the built server, performs the MCP handshake and lists tools.
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import path from "node:path";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const env = { ...process.env };
delete env.DOKLADO_API_KEY;
delete env.DOKLADO_ALLOW_WRITE;
delete env.DOKLADO_ALLOW_DESTRUCTIVE;

const child = spawn(process.execPath, [path.join(root, "dist", "index.js")], {
  cwd: root,
  env,
  stdio: ["pipe", "pipe", "pipe"],
});

let stderr = "";
child.stderr.on("data", (d) => (stderr += d.toString()));

const pending = new Map();
let buffer = "";
child.stdout.on("data", (chunk) => {
  buffer += chunk.toString();
  let idx;
  while ((idx = buffer.indexOf("\n")) !== -1) {
    const line = buffer.slice(0, idx).trim();
    buffer = buffer.slice(idx + 1);
    if (!line) continue;
    const msg = JSON.parse(line);
    if (msg.id !== undefined && pending.has(msg.id)) {
      pending.get(msg.id)(msg);
      pending.delete(msg.id);
    }
  }
});

let nextId = 1;
function request(method, params = {}) {
  const id = nextId++;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`Timeout waiting for ${method}`)), 10000);
    pending.set(id, (msg) => {
      clearTimeout(timer);
      resolve(msg);
    });
    child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
  });
}
function notify(method, params = {}) {
  child.stdin.write(JSON.stringify({ jsonrpc: "2.0", method, params }) + "\n");
}

try {
  const init = await request("initialize", {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "smoke-test", version: "0.0.0" },
  });
  if (init.error) throw new Error("initialize failed: " + JSON.stringify(init.error));
  notify("notifications/initialized");

  const list = await request("tools/list");
  if (list.error) throw new Error("tools/list failed: " + JSON.stringify(list.error));
  const tools = list.result.tools;

  const notReadOnly = tools.filter((t) => t.annotations?.readOnlyHint !== true).map((t) => t.name);
  const badSchema = tools.filter((t) => t.inputSchema?.type !== "object").map((t) => t.name);

  const call = await request("tools/call", {
    name: "doklado_organizations_list",
    arguments: {},
  });
  const callText = call.result?.content?.[0]?.text ?? "";

  console.log("initialize:", JSON.stringify(init.result.serverInfo), "protocol", init.result.protocolVersion);
  console.log("tools/list count:", tools.length);
  for (const t of tools) console.log(" -", t.name, "|", t.annotations?.readOnlyHint === true ? "readOnly" : "NOT readOnly");
  console.log("tools without readOnlyHint:", notReadOnly.length ? notReadOnly.join(", ") : "none");
  console.log("tools with invalid input schema:", badSchema.length ? badSchema.join(", ") : "none");
  console.log("tools/call without credentials -> isError:", call.result?.isError, "|", callText);
  console.log("server stderr:", stderr.trim());

  const ok =
    tools.length === 12 &&
    notReadOnly.length === 0 &&
    badSchema.length === 0 &&
    call.result?.isError === true &&
    /Missing Doklado credentials/.test(callText);
  console.log(ok ? "SMOKE TEST PASSED" : "SMOKE TEST FAILED");
  child.kill();
  process.exit(ok ? 0 : 1);
} catch (err) {
  console.error("SMOKE TEST FAILED:", err);
  console.error("stderr:", stderr);
  child.kill();
  process.exit(1);
}
