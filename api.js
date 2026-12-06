// Communication with the Supabase REST API (PostgREST).
// Browser code uses only the public publishable key; Row Level Security controls access.

export function validateConfig(config) {
  if (!config || typeof config.supabaseUrl !== "string" || !config.supabaseUrl.trim()) {
    throw new Error("Add your Supabase project URL and public publishable key to config.json, then click Refresh.");
  }
  let url;
  try { url = new URL(config.supabaseUrl.trim()); } catch { throw new Error("config.json contains an invalid Supabase project URL."); }
  if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash || !/^\/?$/.test(url.pathname)) {
    throw new Error("Use the HTTPS Supabase project URL in config.json, without a path, password, or query string.");
  }
  if (typeof config.supabasePublishableKey !== "string" || !/^sb_publishable_[A-Za-z0-9_-]+$/.test(config.supabasePublishableKey)) {
    throw new Error("config.json needs a public sb_publishable_ key. Never use a secret or service role key.");
  }
  return { supabaseUrl: url.origin, supabasePublishableKey: config.supabasePublishableKey };
}

export async function loadConfig(url = "config.json", fetcher = fetch) {
  const response = await fetcher(url, { cache: "no-store", signal: AbortSignal.timeout(15000) });
  if (!response.ok) throw new Error(`Cannot load config.json (HTTP ${response.status}).`);
  let config;
  try { config = await response.json(); } catch { throw new Error("config.json must contain valid JSON."); }
  return validateConfig(config);
}

const isId = value => (typeof value === "number" && Number.isSafeInteger(value) && value > 0)
  || (typeof value === "string" && /^[1-9]\d*$/.test(value));

function checkId(id, label = "task") {
  if (!isId(id)) throw new Error(`Invalid ${label} ID.`);
  return String(id);
}

function normaliseCategory(category) {
  if (!isId(category?.id) || typeof category.name !== "string") {
    throw new Error("The categories table returned an unexpected record. Check its id and name columns.");
  }
  return { id: String(category.id), name: category.name };
}

function normaliseTask(task) {
  if (!isId(task?.id) || typeof task.title !== "string" || typeof task.completed !== "boolean"
      || (task.description !== null && task.description !== undefined && typeof task.description !== "string")
      || (task.category_id !== null && task.category_id !== undefined && !isId(task.category_id))) {
    throw new Error("The tasks table returned an unexpected record. Check its id, title, description, completed, and category_id columns.");
  }
  return {
    id: String(task.id),
    title: task.title,
    description: task.description ?? "",
    completed: task.completed,
    category_id: task.category_id == null ? null : String(task.category_id),
    // Embedded resource from select=*,categories(name) - the related row via the foreign key.
    category_name: typeof task.categories?.name === "string" ? task.categories.name : null
  };
}

// Columns requested for every task: all task columns plus the related category name.
export const TASK_SELECT = "*,categories(name)";

export class SupabaseApi {
  constructor(config, fetcher = fetch) {
    this.config = validateConfig(config);
    // Native browser fetch must be called without the api instance as `this`.
    this.fetcher = (url, options) => fetcher(url, options);
  }

  // Sends one REST request: METHOD https://PROJECT.supabase.co/rest/v1/<table>?<query>
  async request(table, method, query = {}, body) {
    const url = new URL(`${this.config.supabaseUrl}/rest/v1/${table}`);
    for (const [key, value] of Object.entries(query)) url.searchParams.set(key, String(value));
    const headers = {
      apikey: this.config.supabasePublishableKey,
      Accept: "application/json",
      Prefer: method === "GET" ? "count=exact" : "return=representation"
    };
    if (body !== undefined) headers["Content-Type"] = "application/json";
    let response;
    try {
      response = await this.fetcher(url, { method, headers, cache: "no-store", signal: AbortSignal.timeout(15000), ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    } catch (error) {
      if (["TimeoutError", "AbortError"].includes(error.name)) throw new Error("The database request timed out. Check your connection and try again.");
      throw new Error("Cannot reach the database. Check your connection and Supabase project URL, then try again.");
    }
    let data;
    try { data = await response.json(); } catch { throw new Error(`The database returned an unreadable response (HTTP ${response.status}).`); }
    if (!response.ok) {
      const detail = typeof data?.message === "string" ? ` ${data.message}` : "";
      const help = data?.code === "23505" ? " This name already exists."
        : data?.code === "23503" ? " The selected category does not exist. Refresh the categories."
        : [401, 403].includes(response.status) ? " Check the public key, table grants, and RLS policies."
        : response.status === 404 ? ` Check that the ${table} table exists and the Data API is enabled.` : "";
      throw new Error(`Database operation failed (HTTP ${response.status}).${detail}${help}`);
    }
    if (!Array.isArray(data)) throw new Error(`The database response for ${table} should be a list.`);
    const totalText = response.headers.get("content-range")?.split("/")[1];
    return { rows: data, total: totalText && totalText !== "*" ? Number(totalText) : null };
  }

  // GET with pagination, so lists larger than the server's row limit are complete.
  async listAll(table, query) {
    const rows = [];
    while (true) {
      const page = await this.request(table, "GET", { ...query, limit: 1000, offset: rows.length });
      rows.push(...page.rows);
      if (page.rows.length === 0 || (page.total !== null ? rows.length >= page.total : page.rows.length < 1000)) return rows;
    }
  }

  // ---- Categories --------------------------------------------------------
  // GET /categories?select=*
  async listCategories() {
    return (await this.listAll("categories", { select: "*", order: "name.asc" })).map(normaliseCategory);
  }

  // POST /categories   body: { "name": "University" }
  async createCategory(name) {
    const clean = String(name ?? "").trim();
    if (!clean) throw new Error("Enter a category name.");
    const { rows } = await this.request("categories", "POST", {}, { name: clean });
    if (rows.length !== 1) throw new Error("The database did not confirm the new category. Refresh before trying again.");
    return normaliseCategory(rows[0]);
  }

  // ---- Tasks -------------------------------------------------------------
  // GET /tasks?select=*,categories(name)                    all tasks with category names
  // GET /tasks?select=*,categories(name)&category_id=eq.1    tasks from one category
  // GET /tasks?select=*,categories(name)&completed=eq.false  incomplete tasks
  static taskFilters({ categoryId = null, completed = null } = {}) {
    const query = {};
    if (categoryId !== null && categoryId !== undefined && categoryId !== "") query.category_id = `eq.${checkId(categoryId, "category")}`;
    if (completed === true || completed === false) query.completed = `eq.${completed}`;
    return query;
  }

  async listTasks(filters = {}) {
    const query = { select: TASK_SELECT, ...SupabaseApi.taskFilters(filters), order: "id.desc" };
    return (await this.listAll("tasks", query)).map(normaliseTask);
  }

  async getTask(id) { return this.singleTask("GET", id); }

  // POST /tasks   body: { "title": "...", "description": "...", "completed": false, "category_id": 1 }
  async createTask(task) {
    const body = { title: task.title, description: task.description || "", completed: false, category_id: Number(checkId(task.category_id, "category")) };
    const { rows } = await this.request("tasks", "POST", { select: TASK_SELECT }, body);
    if (rows.length !== 1) throw new Error("The database did not confirm the new task. Refresh the list before trying again.");
    return normaliseTask(rows[0]);
  }

  // PATCH /tasks?id=eq.1   body: any of { title, description, completed, category_id }
  async updateTask(id, changes) {
    const body = { ...changes };
    if ("category_id" in body) body.category_id = Number(checkId(body.category_id, "category"));
    return this.singleTask("PATCH", id, body);
  }

  // DELETE /tasks?id=eq.1
  async deleteTask(id) { return this.singleTask("DELETE", id); }

  async singleTask(method, id, changes) {
    const { rows } = await this.request("tasks", method, { id: `eq.${checkId(id)}`, select: TASK_SELECT }, changes);
    if (rows.length !== 1) throw new Error("This task no longer exists or access was denied. Refresh the task list.");
    return normaliseTask(rows[0]);
  }
}
