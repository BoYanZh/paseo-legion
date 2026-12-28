// Run from the plugin directory. Explicit host IDs only. Verify before switching and roll back a failed launch.
const { DaemonClient } = require("@getpaseo/client/internal/daemon-client"),
  { createHostChannelTransport } = require("@getpaseo/client/internal/hosts");
const { buildSync } = require("esbuild"),
  fs = require("node:fs"),
  crypto = require("node:crypto");
const origin = new DaemonClient({
  clientId: crypto.randomUUID(),
  clientType: "cli",
  url: process.env.LEGION_DAEMON || "ws://127.0.0.1:6767/ws",
});
const files = [
  "package.json",
  "paseo-plugin.json",
  "OVERVIEW.md",
  "LICENSE",
  "THIRD_PARTY_NOTICES.md",
  "index.client.tsx",
  "index.server.ts",
];
const read = (f) =>
  f.startsWith("index.")
    ? Buffer.from(
        buildSync({
          entryPoints: [f],
          bundle: true,
          write: false,
          format: "esm",
          platform: f.includes("server") ? "node" : "browser",
          external: ["react", "react-native", "@getpaseo/plugin", "zod"],
          jsx: "automatic",
          charset: "utf8",
        }).outputFiles[0].contents,
      )
    : fs.readFileSync(f);
const data = files.map(read),
  hash = crypto.createHash("sha256");
files.forEach((f, i) => hash.update(f).update(data[i]));
const dir = "legion-" + hash.digest("hex").slice(0, 12);
async function deploy(id) {
  const scope = crypto.randomUUID(),
    route = await origin.openHostRoute(id, scope);
  const client = new DaemonClient({
    url: "ws://routed-host/ws",
    clientId: scope,
    transportFactory: createHostChannelTransport(origin, id, scope, route),
    reconnect: { enabled: false },
  });
  try {
    await client.connect();
    const get = async () => (await client.listPlugins()).find((x) => x.id === "legion");
    const prev = await get();
    if (!prev || !prev.path.match(/\/\.paseo\/legion-[a-f0-9]{12}$/))
      throw Error("Unexpected existing installation");
    const root = prev.path.slice(0, prev.path.lastIndexOf("/")),
      cwd = root + "/" + dir;
    async function ensure(parentPath, name, kind) {
      const result = await client.createFileEntry({ cwd: root, parentPath, name, kind });
      if (result.error && !/exist/i.test(result.error)) throw Error(result.error);
    }
    await ensure(".", dir, "directory");
    await Promise.all(
      files.map(async (f, i) => {
        await ensure(dir, f, "file");
        let r = await client.readFile(cwd, f);
        if (!r.bytes.length) {
          await client.writeFile({
            cwd,
            path: f,
            content: data[i].toString(),
            expectedModifiedAt: r.modifiedAt,
          });
          r = await client.readFile(cwd, f);
        }
        if (!data[i].equals(Buffer.from(r.bytes))) throw Error("mismatch " + f);
      }),
    );
    console.log(id, "verified", dir, "previous", prev.path);
    if (prev.path !== cwd) {
      if ((await get())?.path !== prev.path) throw Error("concurrent update");
      await client.removePlugin("legion");
    }
    try {
      if (prev.path !== cwd) await client.installDirectoryPlugin(cwd, "legion");
      const p = await get();
      if (p?.status !== "running" || p.path !== cwd) throw Error("not running");
      await client.invokePluginRpc("legion", "legion.list", { workspace: "deploy-check" });
      console.log(id, "running RPC OK");
    } catch (err) {
      if (prev.path !== cwd) {
        if ((await get())?.path === cwd) await client.removePlugin("legion");
        if (!(await get())) await client.installDirectoryPlugin(prev.path, "legion");
      }
      throw err;
    }
  } finally {
    await client.close();
  }
}
(async () => {
  await origin.connect();
  const results = await Promise.allSettled(process.argv.slice(2).map(deploy));
  for (const r of results)
    if (r.status === "rejected") {
      console.error(String(r.reason));
      process.exitCode = 1;
    }
})().finally(() => origin.close());
