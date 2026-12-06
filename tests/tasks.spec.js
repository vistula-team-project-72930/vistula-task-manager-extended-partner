import { test, expect } from "@playwright/test";

const config = { supabaseUrl: "https://test-project.supabase.co", supabasePublishableKey: "sb_publishable_test" };
const BASE = "/vistula-task-manager-extended/";

// In-memory imitation of the Supabase REST API for the categories and tasks tables.
async function mockDatabase(page, initial = {}) {
  let categories = structuredClone(initial.categories ?? [{ id: 1, name: "University" }, { id: 2, name: "Work" }, { id: 3, name: "Personal" }]);
  let tasks = structuredClone(initial.tasks ?? []);
  let nextCategoryId = Math.max(0, ...categories.map(c => c.id)) + 1;
  let nextTaskId = Math.max(0, ...tasks.map(t => t.id)) + 1;
  const calls = [];
  let failNextWrite = false;

  // Serve the app from a GitHub Pages style subdirectory to catch absolute-path bugs.
  await page.route(`http://127.0.0.1:4173${BASE}**`, async route => {
    const url = new URL(route.request().url());
    const path = url.pathname.replace(BASE, "/");
    if (path === "/config.json") return route.fulfill({ json: config });
    const original = await route.fetch({ url: `${url.origin}${path || "/"}` });
    await route.fulfill({ response: original });
  });

  const withCategory = task => ({ ...task, categories: { name: categories.find(c => c.id === task.category_id)?.name ?? null } });

  await page.route("https://test-project.supabase.co/rest/v1/**", async route => {
    const request = route.request();
    const method = request.method();
    const url = new URL(request.url());
    const table = url.pathname.split("/").pop();
    calls.push({ method, table, url: request.url(), params: Object.fromEntries(url.searchParams) });
    const headers = { "access-control-allow-origin": "*", "access-control-expose-headers": "content-range" };
    if (method !== "GET" && failNextWrite) { failNextWrite = false; return route.fulfill({ status: 403, headers, json: { message: "RLS policy rejected this change" } }); }
    let rows;
    if (table === "categories") {
      if (method === "GET") rows = [...categories].sort((a, b) => a.name.localeCompare(b.name));
      else if (method === "POST") {
        const body = request.postDataJSON();
        if (categories.some(c => c.name === body.name)) return route.fulfill({ status: 409, headers, json: { code: "23505", message: "duplicate key value violates unique constraint" } });
        const category = { id: nextCategoryId++, name: body.name }; categories.push(category); rows = [category];
      }
    } else if (table === "tasks") {
      const eq = key => url.searchParams.get(key)?.replace("eq.", "");
      const id = Number(eq("id"));
      if (method === "GET") {
        rows = [...tasks].sort((a, b) => b.id - a.id)
          .filter(t => !id || t.id === id)
          .filter(t => !eq("category_id") || t.category_id === Number(eq("category_id")))
          .filter(t => !eq("completed") || String(t.completed) === eq("completed"));
      } else if (method === "POST") {
        const task = { id: nextTaskId++, ...request.postDataJSON() }; tasks.push(task); rows = [task];
      } else if (method === "PATCH") {
        tasks = tasks.map(t => t.id === id ? { ...t, ...request.postDataJSON() } : t);
        rows = tasks.filter(t => t.id === id);
      } else if (method === "DELETE") { rows = tasks.filter(t => t.id === id); tasks = tasks.filter(t => t.id !== id); }
      rows = rows?.map(withCategory);
    }
    if (!rows) return route.fulfill({ status: 405, headers, json: { message: "Unexpected request" } });
    if (method === "GET") headers["content-range"] = rows.length ? `0-${rows.length - 1}/${rows.length}` : "*/0";
    await route.fulfill({ status: method === "POST" ? 201 : 200, headers, json: rows });
  });

  return { calls, failNextWrite: () => { failNextWrite = true; }, tasks: () => structuredClone(tasks), categories: () => structuredClone(categories) };
}

async function openApp(page) {
  await page.goto("./");
  await expect(page.locator("#status-message")).toContainText("You’re connected");
  await expect(page.locator("#task-submit")).toBeEnabled();
}

test("create, reload, edit (incl. category), complete, reopen, and delete a task", async ({ page }) => {
  const database = await mockDatabase(page);
  const errors = []; page.on("pageerror", error => errors.push(error.message));
  await openApp(page);
  await expect(page.locator("#category-list .category-chip")).toHaveCount(3);
  await page.locator("#task-title").fill("Learn Git");
  await page.locator("#task-category").selectOption({ label: "University" });
  await page.locator("#task-description").fill("Practice pull requests");
  await page.locator("#task-submit").click();
  const task = page.locator('.task-item[data-id="1"]');
  await expect(task.locator(".task-title")).toHaveText("Learn Git");
  await expect(task.locator(".task-category")).toHaveText("University");
  await expect(task.locator(".task-status")).toHaveText("Incomplete");
  await page.reload();
  await expect(task.locator(".task-category")).toHaveText("University");

  await task.locator(".edit-task").click();
  await expect(page.locator("#task-title")).toHaveValue("Learn Git");
  await expect(page.locator("#task-category")).toHaveValue("1");
  await page.locator("#task-title").fill("Learn GitHub");
  await page.locator("#task-category").selectOption({ label: "Work" });
  await page.locator("#task-submit").click();
  await expect(task.locator(".task-title")).toHaveText("Learn GitHub");
  await expect(task.locator(".task-category")).toHaveText("Work");
  const patch = database.calls.find(call => call.method === "PATCH");
  expect(patch.params.id).toBe("eq.1");
  expect(database.tasks()[0].category_id).toBe(2);

  await task.locator(".toggle-task").click();
  await expect(task.locator(".task-status")).toHaveText("Completed");
  await page.reload();
  await expect(task.locator(".task-status")).toHaveText("Completed");
  await task.locator(".toggle-task").click();
  await expect(task.locator(".task-status")).toHaveText("Incomplete");
  page.once("dialog", dialog => dialog.accept());
  await task.locator(".delete-task").click();
  await expect(page.locator(".task-item")).toHaveCount(0);
  expect(database.tasks()).toEqual([]);
  expect(errors).toEqual([]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBeTruthy();
});

test("categories can be created and are offered for tasks and filters", async ({ page }) => {
  const database = await mockDatabase(page);
  await openApp(page);
  await page.locator("#category-name").fill("Sport");
  await page.locator("#category-submit").click();
  await expect(page.locator("#status-message")).toContainText("Category “Sport” created (id 4)");
  await expect(page.locator("#category-list .category-chip")).toHaveCount(4);
  await expect(page.locator("#task-category")).toHaveValue("4");
  await expect(page.locator("#category-filter option")).toHaveCount(5);
  expect(database.categories().map(c => c.name)).toContain("Sport");
  await page.locator("#category-name").fill("sport");
  await page.locator("#category-submit").click();
  expect(await page.locator("#category-name").evaluate(input => input.validity.valid)).toBeFalsy();
  expect(database.calls.filter(call => call.table === "categories" && call.method === "POST")).toHaveLength(1);
});

test("filters by category and completion status use REST query parameters", async ({ page }) => {
  const database = await mockDatabase(page, {
    tasks: [
      { id: 1, title: "Uni open", description: null, completed: false, category_id: 1 },
      { id: 2, title: "Uni done", description: null, completed: true, category_id: 1 },
      { id: 3, title: "Work open", description: null, completed: false, category_id: 2 }
    ]
  });
  await openApp(page);
  await expect(page.locator(".task-item")).toHaveCount(3);
  const firstGet = database.calls.find(call => call.table === "tasks" && call.method === "GET");
  expect(firstGet.params.select).toBe("*,categories(name)");

  await page.locator("#category-filter").selectOption({ label: "University" });
  await expect(page.locator(".task-item")).toHaveCount(2);
  await page.locator('[data-filter="incomplete"]').click();
  await expect(page.locator(".task-title")).toHaveText(["Uni open"]);
  await expect(page.locator("#request-preview")).toHaveText("GET /tasks?select=*,categories(name)&category_id=eq.1&completed=eq.false");
  const lastGet = database.calls.filter(call => call.table === "tasks" && call.method === "GET").at(-1);
  expect(lastGet.params.category_id).toBe("eq.1");
  expect(lastGet.params.completed).toBe("eq.false");
  await expect(page.locator("#total-count")).toHaveText("1");

  await page.locator(".task-item .toggle-task").click();
  await expect(page.locator(".task-item")).toHaveCount(0);
  await expect(page.locator(".empty-state h3")).toHaveText("No tasks match these filters");
  await page.locator('[data-filter="completed"]').click();
  await expect(page.locator(".task-item")).toHaveCount(2);
  await page.locator("#category-filter").selectOption("");
  await page.locator('[data-filter="all"]').click();
  await expect(page.locator(".task-item")).toHaveCount(3);
});

test("failed save keeps form input, reports the error, and permits retry", async ({ page }) => {
  const database = await mockDatabase(page);
  await openApp(page);
  await page.locator("#task-title").fill("Keep this title");
  await page.locator("#task-category").selectOption({ label: "Personal" });
  database.failNextWrite();
  await page.locator("#task-submit").click();
  await expect(page.locator("#status-message")).toContainText("HTTP 403");
  await expect(page.locator("#task-title")).toHaveValue("Keep this title");
  await expect(page.locator(".task-item")).toHaveCount(0);
  await page.locator("#task-submit").click();
  await expect(page.locator(".task-title")).toHaveText("Keep this title");
});

test("task text is not interpreted as HTML and edit cancellation works", async ({ page }) => {
  await mockDatabase(page, { tasks: [{ id: 1, title: '<img src=x onerror="window.injected=true">', description: "<script>bad()</script>", completed: false, category_id: 3 }] });
  await openApp(page);
  await expect(page.locator(".task-title")).toContainText("<img");
  expect(await page.evaluate(() => window.injected)).toBeUndefined();
  await page.locator(".edit-task").click();
  await expect(page.locator("#cancel-edit")).toBeVisible();
  await page.locator("#task-title").fill("Unsaved title");
  await page.locator("#cancel-edit").click();
  await expect(page.locator(".task-title")).toContainText("<img");
  await expect(page.locator("#task-title")).toHaveValue("");
});

test("missing category or title is rejected without sending a write", async ({ page }) => {
  const database = await mockDatabase(page);
  await openApp(page);
  await page.locator("#task-title").fill("No category");
  await page.locator("#task-submit").click();
  expect(await page.locator("#task-category").evaluate(input => input.validity.valid)).toBeFalsy();
  await page.locator("#task-category").selectOption({ label: "Work" });
  await page.locator("#task-title").fill("   ");
  await page.locator("#task-submit").click();
  expect(await page.locator("#task-title").evaluate(input => input.validity.valid)).toBeFalsy();
  expect(database.calls.filter(call => call.method === "POST")).toHaveLength(0);
});

test("missing configuration shows a useful message and enables Refresh", async ({ page }) => {
  await mockDatabase(page);
  await page.route("**/config.json", route => route.fulfill({ json: { ...config, supabaseUrl: "" } }));
  await page.goto("./");
  await expect(page.locator("#status-message")).toContainText("config.json");
  await expect(page.locator("#task-submit")).toBeDisabled();
  await expect(page.locator("#refresh-tasks")).toBeEnabled();
});

test("info.json is valid and contains the required fields", async ({ page }) => {
  await mockDatabase(page);
  const response = await page.goto("info.json");
  expect(response.ok()).toBeTruthy();
  const info = JSON.parse(await response.text());
  expect(Object.keys(info).sort()).toEqual(["applicationName", "studentId", "version"]);
  expect(info.studentId).toMatch(/^\d+$/);
});
