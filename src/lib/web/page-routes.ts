/**
 * The page, bundled once when the web server starts and served from memory.
 *
 * `Bun.serve`'s own HTML imports cannot run the React Compiler, which
 * `Bun.build` can.
 */

import { join } from "node:path";
import tailwind from "bun-plugin-tailwind";

/** Routes for the page's assets, and the page itself at every path nothing else claims. */
export async function buildPageRoutes(htmlFile: string): Promise<Record<string, Response>> {
  const { outputs } = await Bun.build({
    entrypoints: [htmlFile],
    plugins: [tailwind],
    reactCompiler: true,
    minify: true,
    splitting: true,
    publicPath: "/",
    define: { "process.env.NODE_ENV": '"production"' },
  });

  const routes: Record<string, Response> = {};
  for (const output of outputs) {
    const isPage = output.path.endsWith(".html");
    routes[isPage ? "/*" : join("/", output.path)] = new Response(await output.arrayBuffer(), {
      headers: {
        "Content-Type": output.type,
        // An asset's name carries its content hash; the page names the current assets.
        "Cache-Control": isPage ? "no-cache" : "public, max-age=31536000, immutable",
      },
    });
  }
  return routes;
}
