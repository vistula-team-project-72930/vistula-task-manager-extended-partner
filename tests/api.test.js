import assert from "node:assert/strict";
import test from "node:test";
import { loadConfig, SupabaseApi, validateConfig } from "../api.js";

const config = { supabaseUrl: "https://example.supabase.co", supabasePublishableKey: "sb_publishable_test" };
const task = { id: 1, title: "Learn Git", description: null, completed: false, category_id: 2, categories: { name: "University" } };
const response = (body, status = 200, headers = {}) => new Response(JSON.stringify(body), { status, headers });

function recordingApi(body = [task]) {
  const calls = [];
  const api = new SupabaseApi(config, async (url, options) => { calls.push({ url, ...options }); return response(typeof body === "function" ? body(url) : body, 200, { "content-range": "0-0/1" }); });
  return { api, calls };
}

test("configuration rejects secret keys and unsafe URLs", () => {
  assert.deepEqual(validateConfig({ ...config, supabaseUrl: `${config.supabaseUrl}/` }), config);
  for (const key of ["sb_secret_example", "eyJ_service_role_example", ""]) assert.throws(() => validateConfig({ ...config, supabasePublishableKey: key }), /publishable/);
  for (const url of ["http://example.supabase.co", "https://user:password@example.supabase.co", "https://example.supabase.co/rest/v1", "https://example.supabase.co/?key=secret"]) assert.throws(() => validateConfig({ ...config, supabaseUrl: url }), /HTTPS/);
  assert.throws(() => validateConfig({}), /project URL/);
});

test("configuration is fetched without caching and invalid JSON is explained", async () => {
  const loaded = await loadConfig("config.json", async (url, options) => { assert.equal(url, "config.json"); assert.equal(options.cache, "no-store"); return response(config); });
  assert.deepEqual(loaded, config);
  await assert.rejects(loadConfig("config.json", async () => new Response("not json")), /valid JSON/);
  await assert.rejects(loadConfig("config.json", async () => response({}, 404)), /HTTP 404/);
});

test("GET /categories?select=* and POST /categories", async () => {
  const { api, calls } = recordingApi([{ id: 2, name: "University" }]);
  assert.deepEqual(await api.listCategories(), [{ id: "2", name: "University" }]);
  assert.deepEqual(await api.createCategory("  University "), { id: "2", name: "University" });
  assert.equal(calls[0].method, "GET");
  assert.equal(calls[0].url.pathname, "/rest/v1/categories");
  assert.equal(calls[0].url.searchParams.get("select"), "*");
  assert.equal(calls[1].method, "POST");
  assert.equal(calls[1].url.pathname, "/rest/v1/categories");
  assert.deepEqual(JSON.parse(calls[1].body), { name: "University" });
  await assert.rejects(api.createCategory("   "), /category name/);
});

test("tasks are requested together with the category name", async () => {
  const { api, calls } = recordingApi();
  assert.deepEqual(await api.listTasks(), [{ id: "1", title: "Learn Git", description: "", completed: false, category_id: "2", category_name: "University" }]);
  assert.equal(calls[0].url.pathname, "/rest/v1/tasks");
  assert.equal(calls[0].url.searchParams.get("select"), "*,categories(name)");
  assert.equal(calls[0].url.searchParams.get("category_id"), null);
  assert.equal(calls[0].url.searchParams.get("completed"), null);
});

test("category and completion filters become REST query parameters", async () => {
  const { api, calls } = recordingApi();
  await api.listTasks({ categoryId: "1" });
  await api.listTasks({ completed: false });
  await api.listTasks({ categoryId: 1, completed: false });
  await api.listTasks({ completed: true });
  assert.equal(calls[0].url.searchParams.get("category_id"), "eq.1");
  assert.equal(calls[1].url.searchParams.get("completed"), "eq.false");
  assert.equal(calls[2].url.searchParams.get("category_id"), "eq.1");
  assert.equal(calls[2].url.searchParams.get("completed"), "eq.false");
  assert.equal(calls[3].url.searchParams.get("completed"), "eq.true");
  assert.throws(() => SupabaseApi.taskFilters({ categoryId: "1&id=eq.2" }), /Invalid category ID/);
});

test("task CRUD uses the apikey header, id=eq filters, and PATCH for category changes", async () => {
  const { api, calls } = recordingApi();
  await api.getTask("1");
  await api.createTask({ title: "Learn Git", category_id: "2" });
  await api.updateTask("1", { category_id: "3" });
  await api.updateTask("1", { completed: true });
  await api.deleteTask("1");
  assert.deepEqual(calls.map(call => call.method), ["GET", "POST", "PATCH", "PATCH", "DELETE"]);
  for (const call of calls) {
    assert.equal(call.url.pathname, "/rest/v1/tasks");
    assert.equal(call.headers.apikey, config.supabasePublishableKey);
    assert.equal(call.headers.Authorization, undefined);
  }
  assert.equal(calls[0].url.searchParams.get("id"), "eq.1");
  assert.deepEqual(JSON.parse(calls[1].body), { title: "Learn Git", description: "", completed: false, category_id: 2 });
  assert.equal(calls[2].url.searchParams.get("id"), "eq.1");
  assert.deepEqual(JSON.parse(calls[2].body), { category_id: 3 });
  assert.deepEqual(JSON.parse(calls[3].body), { completed: true });
  assert.equal(calls[4].headers.Prefer, "return=representation");
  await assert.rejects(api.createTask({ title: "No category" }), /Invalid category ID/);
  await assert.rejects(api.getTask("1&other=eq.2"), /Invalid task ID/);
});

test("all rows are fetched even when the server applies a smaller page limit", async () => {
  const offsets = [];
  const api = new SupabaseApi(config, async url => {
    const offset = Number(url.searchParams.get("offset")); offsets.push(offset);
    return response([{ ...task, id: offset + 1 }], 206, { "content-range": `${offset}-${offset}/3` });
  });
  assert.equal((await api.listTasks()).length, 3);
  assert.deepEqual(offsets, [0, 1, 2]);
});

test("failed operations are reported and never treated as saved", async () => {
  const denied = new SupabaseApi(config, async () => response({ message: "new row violates row-level security policy" }, 403));
  await assert.rejects(denied.createTask({ ...task, category_id: 1 }), /HTTP 403.*row-level security.*RLS/);
  const duplicate = new SupabaseApi(config, async () => response({ code: "23505", message: "duplicate key value" }, 409));
  await assert.rejects(duplicate.createCategory("Work"), /already exists/);
  const badForeignKey = new SupabaseApi(config, async () => response({ code: "23503", message: "violates foreign key constraint" }, 409));
  await assert.rejects(badForeignKey.updateTask("1", { category_id: 99 }), /category does not exist/);
  const missing = new SupabaseApi(config, async () => response([]));
  await assert.rejects(missing.updateTask("1", { title: "Edited" }), /no longer exists/);
  await assert.rejects(missing.deleteTask("1"), /no longer exists/);
  await assert.rejects(missing.createTask({ ...task, category_id: 1 }), /did not confirm/);
});

test("network, timeout, malformed data, and HTML error responses are explained", async () => {
  await assert.rejects(new SupabaseApi(config, async () => { throw new TypeError("fetch failed"); }).listTasks(), /Cannot reach/);
  await assert.rejects(new SupabaseApi(config, async () => { throw new DOMException("timed out", "TimeoutError"); }).listTasks(), /timed out/);
  await assert.rejects(new SupabaseApi(config, async () => new Response("<html>Server error</html>", { status: 502 })).listTasks(), /unreadable.*502/);
  await assert.rejects(new SupabaseApi(config, async () => response([{ ...task, completed: "false" }])).listTasks(), /unexpected record/);
  await assert.rejects(new SupabaseApi(config, async () => response([{ id: 1 }])).listCategories(), /unexpected record/);
  await assert.rejects(new SupabaseApi(config, async () => response({})).listTasks(), /should be a list/);
});
