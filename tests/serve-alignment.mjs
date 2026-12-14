import { createServer } from "node:http";
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { resolve, extname, sep } from "node:path";
import { cloudFixture, cloudFixtureLog } from "./cloud-fixture.mjs";

// 测试页面使用生产前端、真实隔离数据库和模拟 IPC；不读取用户连接或凭据。
const endpoint = process.env.QDRANT_ALIGNMENT_URL;
if (!endpoint) throw new Error("Set QDRANT_ALIGNMENT_URL to the isolated test instance");
const root = resolve("dist"), port = Number(process.env.QDRANT_ALIGNMENT_PORT ?? 19120);
const profile = { id: "alignment-test", name: "Alignment QA", restUrl: endpoint, grpcUrl: "", timeoutMs: 30000, caPem: "", readOnly: false };
const profiles = [profile, { ...profile, id: "alignment-readonly", name: "Alignment Read only", readOnly: true }, ...(process.env.QDRANT_ALIGNMENT_SECOND_URL ? [{ ...profile, id: "alignment-second", name: "Alignment Second", restUrl: process.env.QDRANT_ALIGNMENT_SECOND_URL }] : [])];
const fixtureTargets = new Map(profiles.map((item) => [item.id, item.restUrl]));
const api = JSON.parse(await readFile("src/qdrant-api-1.20.2.json", "utf8"));
const log = [];
const controls = { delayMs: 0, cloudDelayMs: 0, failCloudOperations: [], failConnectionTest: false };
const bridge = `window.__TAURI_INTERNALS__ = { invoke: async (cmd,args={}) => { const response=await fetch('/ipc',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({cmd,args})}); const value=await response.json(); if(!response.ok)throw value; return value; }, transformCallback: () => 1, unregisterCallback:()=>{} }; localStorage.setItem('qdrant.connection','alignment-test');`;
const types = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".wasm": "application/wasm", ".svg": "image/svg+xml", ".ttf": "font/ttf", ".ico": "image/x-icon" };
const config = JSON.parse(await readFile("src-tauri/tauri.conf.json", "utf8"));

/** 请求限定到此测试实例，并记录原始请求便于验证页面的实际行为。 */
function readOnlyPost(path) { return /\/(?:query(?:\/batch|\/groups)?|scroll|count|facet|search(?:\/matrix\/offsets)?|recommend|discover)$/.test(path.split("?")[0]) || /\/points$/.test(path.split("?")[0]); }
async function database(method, path, body, id = profile.id) {
  const started = performance.now();
  const target = profiles.find((item) => item.id === id);
  if (!target) throw { code: "not_found", detail: "Unknown fixture profile", outcomeUnknown: false };
  if (target.readOnly && !["GET", "HEAD"].includes(method) && !(method === "POST" && readOnlyPost(path))) throw { code: "unauthorized", detail: "Read-only fixture connection", outcomeUnknown: false };
  const entry = { id, method, path, body, submittedAt: Date.now(), status: null }; log.push(entry);
  if (controls.delayMs) await new Promise((resolve) => setTimeout(resolve, controls.delayMs));
  const response = await fetch(fixtureTargets.get(target.id) + path, { method, headers: { "content-type": "application/json" }, body: ["GET", "HEAD"].includes(method) ? undefined : body ?? undefined });
  const text = await response.text();
  entry.status = response.status; entry.completedAt = Date.now();
  if (!response.ok) throw { code: "server", detail: `HTTP ${response.status}: ${text}`, outcomeUnknown: false };
  return { status: response.status, elapsedMs: performance.now() - started, body: text };
}
createServer(async (request, response) => {
  try {
    const path = new URL(request.url, "http://localhost").pathname;
    if (path === "/qa-control" && request.method === "POST") {
      const chunks = []; for await (const chunk of request) chunks.push(chunk);
      const value = JSON.parse(Buffer.concat(chunks).toString());
      for (const key of ["delayMs", "cloudDelayMs"]) if (value[key] !== undefined) { if (!Number.isInteger(value[key]) || value[key] < 0 || value[key] > 5000) throw new Error("Invalid fixture delay"); controls[key] = value[key]; }
      if (value.failCloudOperations !== undefined) controls.failCloudOperations = value.failCloudOperations;
      if (value.failConnectionTest !== undefined) controls.failConnectionTest = !!value.failConnectionTest;
      if (value.clearLog) { log.length = 0; cloudFixtureLog.length = 0; }
      response.setHeader("content-type", "application/json"); response.end(JSON.stringify(controls)); return;
    }
    if (path === "/ipc") {
      const chunks = []; for await (const chunk of request) chunks.push(chunk);
      const { cmd, args } = JSON.parse(Buffer.concat(chunks).toString());
      let result;
      if (cmd === "list_profiles") result = profiles;
      else if (cmd === "cloud_request") {
        result = cloudFixture(args.request);
        if (controls.cloudDelayMs) await new Promise((resolve) => setTimeout(resolve, controls.cloudDelayMs));
        if (controls.failCloudOperations.includes(args.request.operation)) throw { code: "unauthorized", detail: "Fixture permission denied", outcomeUnknown: false };
      }
      else if (cmd === "save_cloud_key") result = null;
      else if (cmd === "test_profile") {
        log.push({ command: cmd, profile: args.profile, hasKey: !!args.apiKey });
        if (controls.failConnectionTest) throw { code: "unauthorized", detail: "Fixture database key rejected", outcomeUnknown: false };
        result = { version: "1.20.2", grpc: true, elapsedMs: 1 };
      }
      else if (cmd === "save_profile") { const item = { ...args.profile, id: args.profile.id || crypto.randomUUID() }; profiles.push(item); fixtureTargets.set(item.id, endpoint); log.push({ command: cmd, profile: item, hasKey: !!args.apiKey }); result = item; }
      else if (cmd === "official_dataset_manifest") {
        const started = performance.now();
        const manifest = await fetch("https://snapshots.qdrant.io/manifest-v1.20.0.json");
        if (!manifest.ok) throw new Error("Manifest request failed: " + manifest.status);
        result = { status: manifest.status, body: await manifest.text(), elapsedMs: performance.now() - started };
      }
      else if (cmd === "connection_health") result = { version: "1.20.2", grpc: null, elapsedMs: 1 };
      else if (cmd === "list_collections") result = JSON.parse((await database("GET", "/collections", undefined, args.id)).body).result.collections.map((item) => item.name).sort();
      else if (cmd === "database_request") result = await database(args.request.method, args.request.path, args.request.body, args.id);
      else if (cmd === "interactive_read") result = await database("POST", `/collections/${encodeURIComponent(args.collection)}/points/${args.action}`, args.body, args.id);
      else if (cmd === "is_read_only_post") result = readOnlyPost(args.path);
      else if (cmd === "validate_api_request") {
        const operation = api.operations.find((item) => item.id === args.operation);
        if (operation?.required && !args.body) throw { code: "invalid_input", detail: "JSON body is required", outcomeUnknown: false };
        if (args.body) JSON.parse(args.body); result = null;
      } else if (cmd.startsWith("plugin:")) result = null;
      else if (cmd === "list_jobs") result = [];
      else throw { code: "local", detail: `Unimplemented test IPC: ${cmd}`, outcomeUnknown: false };
      response.setHeader("content-type", "application/json"); response.end(JSON.stringify(result ?? null)); return;
    }
    if (path === "/qa-log") { response.setHeader("content-type", "application/json"); response.end(JSON.stringify(log)); return; }
    if (path === "/qa-cloud-log") { response.setHeader("content-type", "application/json"); response.end(JSON.stringify(cloudFixtureLog)); return; }
    if (path === "/qa-ipc.js") { response.setHeader("content-type", "text/javascript"); response.end(bridge); return; }
    if (path === "/fixture.svg") { response.setHeader("content-type", "image/svg+xml"); response.end('<svg xmlns="http://www.w3.org/2000/svg" width="640" height="400"><rect width="640" height="400" fill="#142035"/><circle cx="320" cy="180" r="100" fill="#4f96df"/><text x="320" y="340" text-anchor="middle" fill="white" font-size="30">Qdrant image fixture</text></svg>'); return; }
    const file = resolve(root, "." + (path === "/" ? "/index.html" : path));
    if (!file.startsWith(root + sep)) { response.writeHead(403); response.end(); return; }
    let content = await readFile(file);
    if (extname(file) === ".html") content = Buffer.from(content.toString().replace("<head>", '<head><script src="/qa-ipc.js"></script>'));
    response.setHeader("content-type", types[extname(file)] ?? "application/octet-stream");
    response.setHeader("content-security-policy", config.app.security.csp); response.end(content);
  } catch (error) { response.writeHead(error.code === "ENOENT" ? 404 : 500, { "content-type": "application/json" }); response.end(JSON.stringify(error?.detail ? error : { code: "local", detail: String(error), outcomeUnknown: false })); }
}).listen(port, "127.0.0.1", () => console.log(`Alignment QA: http://127.0.0.1:${port} → ${endpoint}`));
process.on("SIGINT", async () => { await mkdir("tests/artifacts/alignment", { recursive: true }); await writeFile("tests/artifacts/alignment/ui-requests.json", JSON.stringify(log, null, 2)); process.exit(0); });
