/** Standalone Node server: the API plus the built web app (web/dist) on one port. */
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { serve } from "@hono/node-server";
import { serveStatic } from "@hono/node-server/serve-static";
import { Hono } from "hono";
import { app as api } from "./app.js";
import { getEvents } from "./indexer.js";
import { runKeeper } from "./keeper.js";

const root = new Hono();
root.route("/", api);

const dist = join(dirname(fileURLToPath(import.meta.url)), "../../web/dist");
if (existsSync(dist)) {
  root.use("/*", serveStatic({ root: relative(process.cwd(), dist) }));
  root.get("*", (c) => c.html(readFileSync(join(dist, "index.html"), "utf8"))); // SPA fallback
}

const port = Number(process.env.PORT ?? 8787);
serve({ fetch: root.fetch, port }, () => console.log(`Ampere running at http://localhost:${port}`));

// Keep the event index warm while the process lives.
setInterval(() => void getEvents(), 6000).unref();

// Claim quiet channels and settle due forwards without anyone pressing a button.
setInterval(() => {
  runKeeper()
    .then((actions) => {
      for (const a of actions.filter((x) => x.kind !== "forget")) console.log(`keeper: ${a.kind} #${a.id} ${a.detail}${a.tx ? ` (${a.tx.slice(0, 10)}…)` : ""}`);
    })
    .catch((e) => console.warn("keeper:", e instanceof Error ? e.message : e));
}, 60_000).unref();
