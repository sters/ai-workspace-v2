import { describe, expect, it } from "bun:test";
import path from "node:path";
import { buildPageRoutes } from "@/lib/web/page-routes";

describe("buildPageRoutes", () => {
  it("serves the page and every asset it names, with components compiled", async () => {
    const routes = await buildPageRoutes(path.resolve("src/client/index.html"));
    const html = await routes["/*"].text();
    const assets = [...html.matchAll(/(?:src|href)="([^"]+)"/g)].map((m) => m[1]);
    expect(assets.map((a) => path.extname(a)).sort()).toEqual([".css", ".js"]);
    for (const asset of assets) expect(routes[asset]).toBeDefined();

    const script = routes[assets.find((a) => a.endsWith(".js"))!];
    expect(script.headers.get("Content-Type")).toContain("javascript");
    expect(await script.text()).toContain("react.memo_cache_sentinel");
    expect(await routes[assets.find((a) => a.endsWith(".css"))!].text()).toContain(".prose");
  });
});
