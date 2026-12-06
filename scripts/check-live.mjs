import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { SupabaseApi, validateConfig } from "../api.js";

// Checks the real Supabase database with the public configuration only.
// It creates one temporary task, exercises every REST request from the assignment, and deletes it.
// Usage: node scripts/check-live.mjs [https://USERNAME.github.io/vistula-task-manager-extended/]
const site = process.argv[2];
let config;
if (site) {
  const url = new URL(site.endsWith("/") ? site : `${site}/`);
  const response = await fetch(new URL("config.json", url), { cache: "no-store", signal: AbortSignal.timeout(15000) });
  if (!response.ok) throw new Error(`Cannot load deployed configuration: HTTP ${response.status}`);
  config = await response.json();
} else config = JSON.parse(await readFile(new URL("../config.json", import.meta.url), "utf8"));

const api = new SupabaseApi(validateConfig(config));
let id;
try {
  const categories = await api.listCategories();
  assert.ok(categories.length >= 2, "Run database.sql first: at least two categories are needed.");
  console.log(`PASS: GET /categories?select=*  (${categories.map(c => `${c.id}=${c.name}`).join(", ")})`);
  const [first, second] = categories;

  const all = await api.listTasks();
  assert.ok(all.every(task => task.category_name), "Every task should include its category name.");
  console.log(`PASS: GET /tasks?select=*,categories(name)  (${all.length} tasks)`);

  const created = await api.createTask({ title: `Verification ${crypto.randomUUID()}`, description: "Temporary automated check", category_id: first.id });
  id = created.id;
  assert.equal(created.category_name, first.name);
  console.log(`PASS: POST /tasks  (id ${id} in ${first.name})`);

  assert.ok((await api.listTasks({ categoryId: first.id })).some(task => task.id === id));
  console.log(`PASS: GET /tasks?category_id=eq.${first.id}`);
  assert.ok((await api.listTasks({ completed: false })).some(task => task.id === id));
  console.log("PASS: GET /tasks?completed=eq.false");

  const moved = await api.updateTask(id, { category_id: second.id, title: `${created.title} edited` });
  assert.equal(moved.category_name, second.name);
  assert.ok(!(await api.listTasks({ categoryId: first.id })).some(task => task.id === id));
  console.log(`PASS: PATCH /tasks?id=eq.${id}  (category changed to ${second.name})`);

  await api.updateTask(id, { completed: true });
  assert.ok(!(await api.listTasks({ completed: false })).some(task => task.id === id));
  assert.equal((await api.getTask(id)).completed, true);
  console.log("PASS: mark completed (task no longer listed as incomplete)");

  await api.deleteTask(id);
  assert.equal((await api.request("tasks", "GET", { id: `eq.${id}`, select: "*" })).rows.length, 0);
  id = undefined;
  console.log("PASS: DELETE /tasks and verify absence");
} finally {
  if (id) {
    try { await api.deleteTask(id); console.log("Temporary verification task removed."); }
    catch { console.error("Could not clean up the temporary verification task. Check the task list."); }
  }
}
