import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
// @ts-expect-error fengari ships no types
import fengari from "fengari";
import { LocalMeter, PaymentRequired, RedisMeter, Superseded, redisEnv, type Charge, type MeterStore } from "./meter.js";

const state = (spent: bigint) => ({ spent: spent.toString(), nonce: "1", epochMs: "1", sig: "ab" });
const charge = (m: MeterStore, id: string, signed: bigint, expected: bigint | null, newOwed: bigint, paid = 0n) =>
  m.charge({ channelId: id, paidOnChain: paid, signed, expected, newOwed, state: state(signed) } satisfies Charge);

/** The same behaviour is required of both stores. */
function suite(name: string, make: (scope: string) => MeterStore) {
  describe(name, () => {
    test("a fresh channel owes what it has already paid on-chain", async () => {
      const m = make("A");
      assert.equal(await m.owed("1", 0n), 0n);
      assert.equal(await m.owed("1", 500n), 500n);
    });

    test("a signature that paid for one run cannot pay for a second", async () => {
      const m = make("B");
      await charge(m, "1", 0n, null, 216n); // run 1 starts
      await charge(m, "1", 216n, 216n, 3564n); // and is signed for
      await charge(m, "1", 3564n, null, 3780n); // run 2 starts with the same total
      // replaying run 1's last signature for run 2's next chunk is refused
      await assert.rejects(charge(m, "1", 3564n, 3780n, 3996n), PaymentRequired);
    });

    test("a new run is refused until served tokens are signed for", async () => {
      const m = make("C");
      await charge(m, "1", 0n, null, 216n);
      await assert.rejects(charge(m, "1", 0n, null, 432n), (e: unknown) => e instanceof PaymentRequired && e.owed === 216n);
      await charge(m, "1", 216n, null, 432n);
    });

    test("an older run cannot continue after a newer one has started", async () => {
      const m = make("D");
      await charge(m, "1", 0n, null, 216n);
      await charge(m, "1", 216n, null, 432n); // a newer run
      await assert.rejects(charge(m, "1", 432n, 216n, 648n), Superseded);
      await charge(m, "1", 432n, 432n, 648n);
    });

    test("channels are metered independently", async () => {
      const m = make("E");
      await charge(m, "1", 0n, null, 999n);
      await charge(m, "2", 0n, null, 216n);
      assert.equal(await m.owed("2", 0n), 216n);
    });

    test("the record never goes down", async () => {
      const m = make("F");
      await charge(m, "1", 0n, null, 500n);
      await charge(m, "1", 500n, null, 100n);
      assert.equal(await m.owed("1", 0n), 500n);
    });

    test("the latest signed state is kept for the keeper until it is forgotten", async () => {
      const m = make("G");
      await charge(m, "3", 0n, null, 216n);
      await charge(m, "3", 216n, 216n, 432n);
      await charge(m, "4", 0n, null, 216n);
      assert.deepEqual((await m.pending()).sort(), ["3", "4"]);
      assert.equal((await m.state("3"))?.spent, "216");
      await m.forget("3", "216");
      assert.deepEqual(await m.pending(), ["4"]);
    });

    test("a keeper never forgets a state newer than the one it checked", async () => {
      const m = make("J");
      await charge(m, "5", 0n, null, 216n);
      await charge(m, "5", 216n, 216n, 432n); // the keeper reads this state (216)...
      await charge(m, "5", 432n, 432n, 648n); // ...the stream signs a newer one meanwhile...
      await m.forget("5", "216"); // ...so its forget is ignored
      assert.deepEqual(await m.pending(), ["5"]);
      assert.equal((await m.state("5"))?.spent, "432");
    });

    test("of many chunks racing on one total, exactly one is served", async () => {
      const m = make("H");
      await charge(m, "1", 0n, null, 216n);
      const results = await Promise.allSettled(Array.from({ length: 12 }, (_, i) => charge(m, "1", 216n, 216n, 432n + BigInt(i))));
      assert.equal(results.filter((r) => r.status === "fulfilled").length, 1);
    });

    test("the amounts stay exact beyond 32 bits", async () => {
      const m = make("I");
      await charge(m, "1", 0n, null, 9_000_000_000_000n);
      await assert.rejects(charge(m, "1", 8_999_999_999_999n, null, 9_000_000_000_001n), (e: unknown) => e instanceof PaymentRequired && e.owed === 9_000_000_000_000n);
    });
  });
}

suite("local meter", (scope) => new LocalMeter(scope));

test("the local record survives a restart, but not a redeployment", async () => {
  const dir = mkdtempSync(join(tmpdir(), "ampere-meter-"));
  try {
    const file = join(dir, "owed.json");
    await charge(new LocalMeter("C1", file), "7", 0n, null, 1234n);
    assert.equal(await new LocalMeter("C1", file).owed("7", 0n), 1234n);
    assert.equal(await new LocalMeter("C1", file).state("7").then((s) => s?.spent), "0");
    assert.equal(await new LocalMeter("C2", file).owed("7", 0n), 0n);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// ---- a stand-in for Upstash's REST API that runs the real Lua script ----

const { lua, lauxlib, lualib, to_luastring: ls } = fengari;
type Reply = string | number | null | Reply[];

function fakeUpstash(token: string) {
  const kv = new Map<string, string>();
  const sets = new Map<string, Set<string>>();
  const exec = (args: string[]): Reply => {
    const [cmd, ...a] = args;
    switch (cmd.toUpperCase()) {
      case "GET": return kv.get(a[0]) ?? null;
      case "SET": kv.set(a[0], a[1]); return "OK";
      case "SADD": { const s = sets.get(a[0]) ?? new Set(); sets.set(a[0], s); const had = s.has(a[1]); s.add(a[1]); return had ? 0 : 1; }
      case "SREM": return sets.get(a[0])?.delete(a[1]) ? 1 : 0;
      case "SMEMBERS": return [...(sets.get(a[0]) ?? [])];
      case "EVAL": return evalLua(a[0], a.slice(2, 2 + Number(a[1])), a.slice(2 + Number(a[1])));
      default: throw new Error(`unsupported ${cmd}`);
    }
  };
  // Like Redis: a nil reply is false in Lua, and a Lua table comes back as an array.
  function push(L: unknown, v: Reply) {
    if (v === null) lua.lua_pushboolean(L, false);
    else if (typeof v === "number") lua.lua_pushinteger(L, v);
    else if (typeof v === "string") lua.lua_pushstring(L, ls(v));
    else {
      lua.lua_createtable(L, v.length, 0);
      v.forEach((x, i) => { push(L, x); lua.lua_rawseti(L, -2, i + 1); });
    }
  }
  function evalLua(script: string, keys: string[], argv: string[]): Reply {
    const L = lauxlib.luaL_newstate();
    lualib.luaL_openlibs(L);
    lua.lua_createtable(L, 0, 1);
    lua.lua_pushjsfunction(L, (L: unknown) => {
      const n = lua.lua_gettop(L);
      const args = Array.from({ length: n }, (_, i) => lua.lua_tojsstring(L, i + 1));
      push(L, exec(args));
      return 1;
    });
    lua.lua_setfield(L, -2, ls("call"));
    lua.lua_setglobal(L, ls("redis"));
    lua.lua_createtable(L, 0, 1);
    lua.lua_pushjsfunction(L, (L: unknown) => {
      const obj = JSON.parse(lua.lua_tojsstring(L, 1)) as Record<string, string | number>;
      lua.lua_createtable(L, 0, 0);
      for (const [k, v] of Object.entries(obj)) {
        if (typeof v === "number") lua.lua_pushnumber(L, v); else lua.lua_pushstring(L, ls(String(v)));
        lua.lua_setfield(L, -2, ls(k));
      }
      return 1;
    });
    lua.lua_setfield(L, -2, ls("decode"));
    lua.lua_setglobal(L, ls("cjson"));
    for (const [name, list] of [["KEYS", keys], ["ARGV", argv]] as const) {
      push(L, list);
      lua.lua_setglobal(L, ls(name));
    }
    if (lauxlib.luaL_loadstring(L, ls(script)) !== lua.LUA_OK || lua.lua_pcall(L, 0, 1, 0) !== lua.LUA_OK) {
      throw new Error(`lua: ${lua.lua_tojsstring(L, -1)}`);
    }
    // Like Redis: a Lua number becomes an integer reply, a string a bulk string, a table an array.
    if (lua.lua_type(L, -1) === lua.LUA_TNUMBER) return Number(lua.lua_tointeger(L, -1));
    if (lua.lua_type(L, -1) === lua.LUA_TSTRING) return lua.lua_tojsstring(L, -1);
    if (lua.lua_type(L, -1) !== lua.LUA_TTABLE) return null;
    const out: string[] = [];
    for (let i = 1; lua.lua_rawgeti(L, -1, i) !== lua.LUA_TNIL; i++) { out.push(lua.lua_tojsstring(L, -1)); lua.lua_pop(L, 1); }
    return out;
  }
  return createServer((req, res) => {
    let body = "";
    req.on("data", (d) => (body += d));
    req.on("end", () => {
      res.setHeader("content-type", "application/json");
      if (req.headers.authorization !== `Bearer ${token}`) { res.statusCode = 401; res.end(JSON.stringify({ error: "Unauthorized" })); return; }
      try { res.end(JSON.stringify({ result: exec(JSON.parse(body) as string[]) })); }
      catch (e) { res.statusCode = 400; res.end(JSON.stringify({ error: String(e) })); }
    });
  });
}

let server: Server;
let url = "";
before(async () => {
  server = fakeUpstash("t0ken");
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const addr = server.address();
  url = `http://127.0.0.1:${typeof addr === "object" && addr ? addr.port : 0}`;
});
after(() => server.close());

suite("redis meter (Upstash REST, real Lua script)", (scope) => new RedisMeter(scope, url, "t0ken"));

test("the redis meter fails loudly with a wrong token", async () => {
  await assert.rejects(new RedisMeter("Z", url, "nope").owed("1", 0n), /meter store: Unauthorized/);
});

test("redis settings are found with or without a Vercel prefix", () => {
  assert.equal(redisEnv({}), null);
  assert.equal(redisEnv({ KV_REST_API_URL: "https://a" }), null);
  assert.deepEqual(redisEnv({ KV_REST_API_URL: "https://a/", KV_REST_API_TOKEN: "t" }), { url: "https://a", token: "t" });
  assert.deepEqual(redisEnv({ STORAGE_KV_REST_API_URL: "https://p", STORAGE_KV_REST_API_TOKEN: "pt", STORAGE_KV_REST_API_READ_ONLY_TOKEN: "ro" }), {
    url: "https://p",
    token: "pt",
  });
  assert.deepEqual(
    redisEnv({ UPSTASH_REDIS_REST_URL: "https://u", UPSTASH_REDIS_REST_TOKEN: "ut", X_KV_REST_API_URL: "https://x", X_KV_REST_API_TOKEN: "xt" }),
    { url: "https://u", token: "ut" },
  );
});
