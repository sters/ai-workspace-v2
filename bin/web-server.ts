/**
 * The web UI and its HTTP API on one `Bun.serve`.
 * Usage: bun run bin/web-server.ts
 *
 * The page (`src/client/index.html`) is bundled on startup and served at every
 * path the API and `public/` do not claim.
 */

import { readdir } from "node:fs/promises";
import { resolve } from "node:path";
import { loadApiRoutes } from "../src/lib/web/api-routes";
import { buildPageRoutes } from "../src/lib/web/page-routes";
import { runWebServerStartup } from "../src/lib/web/startup";

const projectDir = resolve(import.meta.dir, "..");
const port = Number(process.env.AIW_PORT || "3741");

async function gitHash(): Promise<string> {
  try {
    const proc = Bun.spawn(["git", "rev-parse", "--short", "HEAD"], {
      cwd: projectDir,
      stdout: "pipe",
      stderr: "ignore",
    });
    return (await new Response(proc.stdout).text()).trim() || "unknown";
  } catch {
    return "unknown";
  }
}

process.env.AIW_GIT_HASH ||= await gitHash();
await runWebServerStartup();

const accessLog =
  process.env.AIW_DISABLE_ACCESS_LOG === "true" || process.env.AIW_DISABLE_ACCESS_LOG === "1"
    ? () => {}
    : (line: string) => console.log(line);

const apiRoutes = await loadApiRoutes(resolve(projectDir, "src/app/api"), accessLog);

const publicDir = resolve(projectDir, "public");
const publicRoutes = Object.fromEntries(
  (await readdir(publicDir, { recursive: true, withFileTypes: true }))
    .filter((entry) => entry.isFile())
    .map((entry) => {
      const file = resolve(entry.parentPath, entry.name);
      return [`/${file.slice(publicDir.length + 1)}`, () => new Response(Bun.file(file))];
    }),
);

const pageRoutes = await buildPageRoutes(resolve(projectDir, "src/client/index.html"));

const server = Bun.serve({
  port,
  // Streams (operation events, SSE) stay open far longer than Bun's 10s default.
  idleTimeout: 0,
  development: false,
  routes: {
    ...pageRoutes,
    ...publicRoutes,
    ...apiRoutes,
    "/api/*": () => Response.json({ error: "Not found" }, { status: 404 }),
  },
  error(error) {
    console.error(error);
    return Response.json({ error: "Internal Server Error" }, { status: 500 });
  },
});

console.log(`[web-server] listening on ${server.url}`);
