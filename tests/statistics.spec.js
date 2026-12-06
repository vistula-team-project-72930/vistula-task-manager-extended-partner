import { test, expect } from "@playwright/test";

const BASE = "/vistula-task-manager-extended/";
const config = { supabaseUrl: "https://stats-project.supabase.co", supabasePublishableKey: "sb_publishable_test" };

async function mockDatabase(page, data) {
  const calls = [];
  await page.route(`http://127.0.0.1:4173${BASE}**`, async route => {
    const url = new URL(route.request().url());
    const path = url.pathname.replace(BASE, "/");
    if (path === "/config.json") return route.fulfill({ json: config });
    await route.fulfill({ response: await route.fetch({ url: `${url.origin}${path || "/"}` }) });
  });
  await page.route("https://stats-project.supabase.co/rest/v1/**", async route => {
    const url = new URL(route.request().url());
    const table = url.pathname.split("/").pop();
    calls.push({ table, select: url.searchParams.get("select") });
    const rows = table === "categories" ? data.categories
      : data.tasks.map(task => ({ ...task, categories: { name: data.categories.find(c => c.id === task.category_id)?.name } }));
    await route.fulfill({ headers: { "access-control-allow-origin": "*", "access-control-expose-headers": "content-range", "content-range": `0-${rows.length - 1}/${rows.length}` }, json: rows });
  });
  return calls;
}

test("statistics are calculated from REST data and refreshed on demand", async ({ page }) => {
  const data = {
    categories: [{ id: 1, name: "University" }, { id: 2, name: "Work" }, { id: 3, name: "Personal" }],
    tasks: [
      { id: 1, title: "A", description: null, completed: true, category_id: 1 },
      { id: 2, title: "B", description: null, completed: false, category_id: 1 },
      { id: 3, title: "C", description: null, completed: false, category_id: 2 },
      { id: 4, title: "D", description: null, completed: true, category_id: 1 }
    ]
  };
  const calls = await mockDatabase(page, data);
  await page.goto("statistics.html");
  await expect(page.locator("#total-tasks")).toHaveText("4");
  await expect(page.locator("#completed-tasks")).toHaveText("2");
  await expect(page.locator("#incomplete-tasks")).toHaveText("2");
  await expect(page.locator("#completed-percentage")).toHaveText("50%");
  await expect(page.locator('tr[data-category="University"] .category-count')).toHaveText("3");
  await expect(page.locator('tr[data-category="Work"] .category-count')).toHaveText("1");
  await expect(page.locator('tr[data-category="Personal"] .category-count')).toHaveText("0");
  await expect(page.locator("#implementer-student-id")).toHaveText(/^\d+$/);
  expect(calls.some(call => call.table === "tasks" && call.select === "*,categories(name)")).toBeTruthy();
  expect(calls.some(call => call.table === "categories" && call.select === "*")).toBeTruthy();

  // New data in the database appears only after "Refresh Statistics".
  data.tasks.push({ id: 5, title: "E", description: null, completed: true, category_id: 3 });
  await page.getByRole("button", { name: "Refresh Statistics" }).click();
  await expect(page.locator("#total-tasks")).toHaveText("5");
  await expect(page.locator("#completed-percentage")).toHaveText("60%");
  await expect(page.locator('tr[data-category="Personal"] .category-count')).toHaveText("1");
  await expect(page.locator("a[href='index.html']").first()).toBeVisible();
});

test("an empty database shows zero values instead of errors", async ({ page }) => {
  await mockDatabase(page, { categories: [], tasks: [] });
  await page.goto("statistics.html");
  await expect(page.locator("#total-tasks")).toHaveText("0");
  await expect(page.locator("#completed-percentage")).toHaveText("0%");
  await expect(page.locator("#category-stats")).toContainText("No categories yet.");
});

test("the main application links to the statistics page", async ({ page }) => {
  await mockDatabase(page, { categories: [], tasks: [] });
  await page.goto("./");
  await expect(page.locator("#statistics-link")).toHaveAttribute("href", "statistics.html");
});
