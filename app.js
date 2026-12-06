import { loadConfig, SupabaseApi, TASK_SELECT } from "./api.js";

const $ = id => document.getElementById(id);
const form = $("task-form");
const titleInput = $("task-title");
const categoryInput = $("task-category");
const descriptionInput = $("task-description");
const submitButton = $("task-submit");
const cancelButton = $("cancel-edit");
const refreshButton = $("refresh-tasks");
const categoryForm = $("category-form");
const categoryNameInput = $("category-name");
const categoryList = $("category-list");
const categoryFilter = $("category-filter");
const list = $("task-list");
const template = $("task-template");
const message = $("status-message");
const statusButtons = [...document.querySelectorAll("[data-filter]")];

const state = {
  api: null,
  categories: [],
  tasks: [],               // tasks returned by the server for the current filters
  filters: { status: "all", categoryId: "" },
  editingId: null,
  busy: false,
  connected: false
};

function showMessage(text, kind = "success") { message.textContent = text; message.dataset.kind = kind; }

function updateControls() {
  const locked = state.busy || !state.connected;
  for (const control of form.elements) control.disabled = locked;
  for (const control of categoryForm.elements) control.disabled = locked;
  for (const button of statusButtons) button.disabled = locked;
  categoryFilter.disabled = locked;
  refreshButton.disabled = state.busy;
  for (const button of list.querySelectorAll("button")) button.disabled = locked;
  list.setAttribute("aria-busy", String(state.busy));
}

async function runOperation(action) {
  if (state.busy) return false;
  state.busy = true;
  updateControls();
  try { await action(); return true; }
  catch (error) { showMessage(error.message || "Something went wrong. Please try again.", "error"); return false; }
  finally { state.busy = false; updateControls(); }
}

// Filters -> REST query parameters (the same request the API layer sends).
function currentFilters() {
  const completed = state.filters.status === "all" ? null : state.filters.status === "completed";
  return { categoryId: state.filters.categoryId || null, completed };
}

function requestPreview() {
  const params = [`select=${TASK_SELECT}`];
  for (const [key, value] of Object.entries(SupabaseApi.taskFilters(currentFilters()))) params.push(`${key}=${value}`);
  return `GET /tasks?${params.join("&")}`;
}

function categoryName(id) { return state.categories.find(category => category.id === id)?.name ?? null; }

function fillCategorySelect(select, firstLabel) {
  const previous = select.value;
  const first = document.createElement("option"); first.value = ""; first.textContent = firstLabel;
  const options = state.categories.map(category => {
    const option = document.createElement("option");
    option.value = category.id; option.textContent = category.name;
    return option;
  });
  select.replaceChildren(first, ...options);
  select.value = state.categories.some(category => category.id === previous) ? previous : "";
}

function renderCategories() {
  fillCategorySelect(categoryInput, state.categories.length ? "Choose a category…" : "Create a category first");
  fillCategorySelect(categoryFilter, "All categories");
  if (state.filters.categoryId && !categoryName(state.filters.categoryId)) state.filters.categoryId = "";
  categoryFilter.value = state.filters.categoryId;
  categoryList.replaceChildren();
  if (!state.categories.length) {
    const empty = document.createElement("li"); empty.className = "category-empty"; empty.textContent = "No categories yet. Add the first one below.";
    categoryList.append(empty);
    return;
  }
  for (const category of state.categories) {
    const item = document.createElement("li");
    item.className = "category-chip";
    item.dataset.id = category.id;
    const name = document.createElement("span"); name.textContent = category.name;
    const id = document.createElement("small"); id.textContent = `id ${category.id}`;
    item.append(name, id);
    categoryList.append(item);
  }
}

function renderEmpty(heading, detail) {
  const item = document.createElement("li"); item.className = "empty-state";
  const icon = document.createElement("span"); icon.className = "empty-icon"; icon.setAttribute("aria-hidden", "true"); icon.textContent = "✓";
  const title = document.createElement("h3"); title.textContent = heading;
  const description = document.createElement("p"); description.textContent = detail;
  item.append(icon, title, description); list.replaceChildren(item);
}

function render() {
  const completed = state.tasks.filter(task => task.completed).length;
  $("total-count").textContent = String(state.tasks.length);
  $("active-count").textContent = String(state.tasks.length - completed);
  $("completed-count").textContent = String(completed);
  for (const button of statusButtons) button.setAttribute("aria-pressed", String(button.dataset.filter === state.filters.status));
  $("request-preview").textContent = requestPreview();

  list.replaceChildren();
  for (const task of state.tasks) {
    const item = template.content.firstElementChild.cloneNode(true);
    item.dataset.id = task.id;
    item.classList.toggle("is-completed", task.completed);
    item.classList.toggle("is-editing", task.id === state.editingId);
    item.querySelector(".task-title").textContent = task.title;
    const description = item.querySelector(".task-description");
    description.textContent = task.description || "No description added.";
    description.classList.toggle("is-empty", !task.description);
    item.querySelector(".task-status").textContent = task.completed ? "Completed" : "Incomplete";
    const category = item.querySelector(".task-category");
    category.textContent = task.category_name ?? categoryName(task.category_id) ?? "No category";
    category.title = task.category_id ? `category_id = ${task.category_id}` : "No category";
    item.querySelector(".task-reference").textContent = `#${task.id}`;
    item.querySelector(".toggle-task").textContent = task.completed ? "↶ Mark incomplete" : "✓ Mark complete";
    for (const [selector, label] of [[".edit-task", "Edit"], [".delete-task", "Delete"]]) item.querySelector(selector).setAttribute("aria-label", `${label} task: ${task.title}`);
    list.append(item);
  }
  const filtered = state.filters.status !== "all" || state.filters.categoryId;
  if (!state.tasks.length) renderEmpty(filtered ? "No tasks match these filters" : "A fresh start", filtered ? "Choose other filters or add a task." : "Add your first task using the form.");
  const scope = [
    state.filters.status === "all" ? null : state.filters.status,
    state.filters.categoryId ? `in ${categoryName(state.filters.categoryId)}` : null
  ].filter(Boolean).join(" ");
  $("list-summary").textContent = `${state.tasks.length} ${state.tasks.length === 1 ? "task" : "tasks"} shown${scope ? ` (${scope})` : ""} · Saved in Supabase`;
  updateControls();
}

function resetForm() {
  state.editingId = null; form.reset(); titleInput.setCustomValidity(""); categoryInput.setCustomValidity("");
  $("form-heading").textContent = "Add a task";
  submitButton.innerHTML = 'Add task <span aria-hidden="true">+</span>';
  cancelButton.hidden = true;
  if (state.filters.categoryId) categoryInput.value = state.filters.categoryId;
}

async function loadTasks() { state.tasks = await state.api.listTasks(currentFilters()); }
async function loadCategories() { state.categories = await state.api.listCategories(); }

async function connect() {
  await runOperation(async () => {
    showMessage("Loading categories and tasks from Supabase…", "info");
    try {
      const api = state.api ?? new SupabaseApi(await loadConfig());
      state.api = api;
      await loadCategories();
      renderCategories();
      await loadTasks();
      state.connected = true;
      if (state.editingId && !state.tasks.some(task => task.id === state.editingId)) resetForm();
      render();
      showMessage("You’re connected. Changes are saved to Supabase.");
    } catch (error) {
      state.api = null;
      if (!state.connected) renderEmpty("Your tasks will appear here", "Connect your database, then click Refresh to try again.");
      throw error;
    }
  });
}

// ---- Events ---------------------------------------------------------------
for (const input of [titleInput, categoryInput]) input.addEventListener("input", () => input.setCustomValidity(""));

form.addEventListener("submit", event => {
  event.preventDefault();
  const title = titleInput.value.trim();
  if (!title) { titleInput.setCustomValidity("Enter a task title containing more than spaces."); titleInput.reportValidity(); return; }
  if (!categoryInput.value) { categoryInput.setCustomValidity("Choose a category for this task."); categoryInput.reportValidity(); return; }
  if (!state.connected) return;
  const values = { title, description: descriptionInput.value.trim(), category_id: categoryInput.value };
  const editingId = state.editingId;
  runOperation(async () => {
    showMessage(editingId ? "Saving changes…" : "Adding your task…", "info");
    const saved = editingId ? await state.api.updateTask(editingId, values) : await state.api.createTask(values);
    resetForm();
    await loadTasks();
    render();
    const hidden = !state.tasks.some(task => task.id === saved.id);
    showMessage(`${editingId ? "Task updated" : "Task added"} in ${saved.category_name ?? "its category"}.${hidden ? " It is hidden by the current filters." : ""}`);
  }).then(ok => { if (ok && !state.editingId) titleInput.focus(); });
});

cancelButton.addEventListener("click", () => { resetForm(); render(); showMessage("Editing cancelled. Your saved task is unchanged.", "info"); titleInput.focus(); });
refreshButton.addEventListener("click", connect);

categoryForm.addEventListener("submit", event => {
  event.preventDefault();
  const name = categoryNameInput.value.trim();
  if (!name) { categoryNameInput.setCustomValidity("Enter a category name."); categoryNameInput.reportValidity(); return; }
  if (state.categories.some(category => category.name.toLowerCase() === name.toLowerCase())) {
    categoryNameInput.setCustomValidity("This category already exists."); categoryNameInput.reportValidity(); return;
  }
  runOperation(async () => {
    showMessage("Creating the category…", "info");
    const created = await state.api.createCategory(name);
    categoryForm.reset();
    await loadCategories();
    renderCategories();
    if (!state.editingId) categoryInput.value = created.id;
    render();
    showMessage(`Category “${created.name}” created (id ${created.id}).`);
  });
});
categoryNameInput.addEventListener("input", () => categoryNameInput.setCustomValidity(""));

function applyFilters() {
  runOperation(async () => { await loadTasks(); render(); });
}
for (const button of statusButtons) button.addEventListener("click", () => { state.filters.status = button.dataset.filter; applyFilters(); });
categoryFilter.addEventListener("change", () => {
  state.filters.categoryId = categoryFilter.value;
  if (!state.editingId && categoryFilter.value) categoryInput.value = categoryFilter.value;
  applyFilters();
});

list.addEventListener("click", event => {
  const button = event.target.closest("button"); const item = button?.closest(".task-item");
  if (!item || state.busy || !state.connected) return;
  const task = state.tasks.find(existing => existing.id === item.dataset.id);
  if (!task) return;
  runOperation(async () => {
    if (button.classList.contains("edit-task")) {
      const fresh = await state.api.getTask(task.id);
      state.editingId = task.id;
      titleInput.value = fresh.title; descriptionInput.value = fresh.description; categoryInput.value = fresh.category_id ?? "";
      titleInput.setCustomValidity("");
      $("form-heading").textContent = "Edit task"; submitButton.textContent = "Save changes"; cancelButton.hidden = false;
      render(); showMessage(`Editing “${fresh.title}”. You can also change its category.`, "info");
    } else if (button.classList.contains("toggle-task")) {
      const updated = await state.api.updateTask(task.id, { completed: !task.completed });
      await loadTasks(); render();
      showMessage(updated.completed ? "Task marked as completed and saved." : "Task marked as incomplete and saved.");
    } else if (button.classList.contains("delete-task")) {
      if (!window.confirm(`Delete “${task.title}”?`)) return;
      await state.api.deleteTask(task.id);
      if (state.editingId === task.id) resetForm();
      await loadTasks(); render();
      showMessage("Task deleted from the database.");
    }
  }).then(ok => { if (ok && button.classList.contains("edit-task") && state.editingId === task.id) { titleInput.focus(); titleInput.scrollIntoView({ block: "nearest" }); } });
});

connect();
