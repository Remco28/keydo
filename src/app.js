import { canNestTask, dueKeepingTime, todoistDueOf, isCurrentTaskSelection, isCurrentTaskTarget, isCompleteProjectOrderView, isTaskInProject, filterTasksByWorkspaceAndQuery, includeTaskDescendants, makeSiblingReorder, orderTaskTree, orderTasksByDayOrder, dueDateKeyForRelativeLabel, todoistDueDateKey, dueStateForDateKey, refreshTaskDueStates, projectVisibleTree, reconcileTaskSelection, removeTaskSelectionIds, retainExistingTaskIds, sameTaskSiblingGroup, selectedTaskRoots, selectionAfterRemoval, selectionIndexAfterMove, resolveStoredView, sortVisibleTasks, setTaskAncestorCompletion, setTaskSubtreeCompletion, taskDeletionClosure, taskRootsForDeletedProjects, taskRootsForDeletedSections, taskParentOverridesForDelta, taskDepth, taskOutdentDestination, taskParentIdsWithChildren, taskRangeIds, taskSubtreeIds, taskSubtreeIdsByRoot, validTaskNestTargets } from "/src/task-view.js";
import { createTaskActionGate } from "/src/task-action-gate.js";
import { OrderLockUnavailableError, withCrossTabOrderLock, withLocalOrderLock } from "/src/cross-tab-lock.js";
import { createSyncCoordinator } from "/src/sync-coordinator.js";
import { addTaskImageAttachment, applyTaskNoteDeltas, isSupportedRasterImageType, noteImageAttachmentsByItem, removeTaskImageAttachment, taskNoteDeltasNeedFullSync } from "/src/task-attachments.js";
import { escapeHtml, renderMarkdown } from "/src/markdown.js";
import { hasSyncToken, isPerformedSyncFailure, readOrderSyncToken, readSyncToken, requiresFullSyncAfterCompletionChange, requiresSyncCatchup } from "/src/sync-token.js";
import { backgroundSyncAction, createCoalescedSyncRunner } from "/src/sync-runtime.js";
import { applyProjectTaskMove, applyTaskDueChange, applyTaskHierarchyMove, applyTaskOrderKeys, applyTodoistProjectDelta, applyTodoistSectionDeltas, deletedTodoistProjectIds, discardTaskEdits, isRecurringTaskCompletion, isTaskCompletionStateCurrent, reconcileTodoistProjectSnapshot, restoreMissingTasks, restoreTaskOrderFields, restoreTaskSnapshots, setTaskAttachment, retainOmittedTaskFields, retainPendingCreates, retryablePendingTaskUpdates } from "/src/task-mutations.js";
import { appendCreatedTask, canCaptureInWorkspace, captureDestinationLabel, isCreateRateLimited, isDefinitiveCreateRejection, isTodoistRateLimited, mergeResolvedCreatedTask, parseCapture, resolveCaptureProject, shouldRestoreCaptureAfterCreateFailure, todoistRetryAfterSeconds } from "/src/task-capture.js";
const taskMutationQueues = new Map();
const taskActionGate = createTaskActionGate();
const syncCoordinator = createSyncCoordinator();
const runBackgroundRefresh = createCoalescedSyncRunner(async () => {
  const refreshed = await refreshFromSync({ background: true });
  if (refreshed) {
    for (const task of retryablePendingTaskUpdates(tasks)) {
      window.clearTimeout(task.keydoSaveTimer);
      task.keydoSaveTimer = null;
      void flushTaskUpdates(task, true);
    }
  }
  return refreshed;
});
let backgroundSyncTimer = null;
let tasks = [
  {
    id: "task-1",
    title: "Review the launch plan",
    project: "Launch plan",
    due: "Today",
    dueClass: "overdue",
    priority: 4,
    completed: false,
    description: "**Context**\n\nThe launch plan needs a final pass before the team review. Check the dependencies, trim the long tail, and make the next three actions obvious.\n\n- Confirm the rollback path\n- Share the final timeline\n- Ask for explicit owners",
    subtasks: [
      { title: "Confirm rollback path", completed: true },
      { title: "Share final timeline", completed: false },
      { title: "Ask for explicit owners", completed: false }
    ],
    attachment: null
  },
  {
    id: "task-2",
    title: "Write the project update",
    project: "Launch plan",
    parentId: "task-1",
    due: "Today",
    dueClass: "",
    priority: 3,
    completed: false,
    description: "Draft the short update for the team.\n\nKeep it to **three decisions** and one clear ask.",
    subtasks: [],
    attachment: null
  },
  {
    id: "task-3",
    title: "Reply to the design review",
    project: "Inbox",
    due: "Today",
    dueClass: "",
    priority: 2,
    completed: false,
    description: "Respond to the comments from design and capture the follow-up tasks.",
    subtasks: [{ title: "Capture follow-up tasks", completed: false }],
    attachment: null
  },
  {
    id: "task-4",
    title: "Pick up prescription",
    project: "Personal",
    due: "Today",
    dueClass: "",
    priority: 1,
    completed: false,
    description: "Pharmacy closes at 6:30.",
    subtasks: [],
    attachment: null
  },
  {
    id: "task-5",
    title: "Schedule research interviews",
    project: "Launch plan",
    due: "Tomorrow",
    dueClass: "",
    priority: 3,
    completed: false,
    description: "Find three people and send a short invitation.",
    subtasks: [],
    attachment: null
  },
  {
    id: "task-6",
    title: "Renew domain registration",
    project: "Personal",
    due: "Sep 28",
    dueClass: "",
    priority: 4,
    completed: false,
    description: "Auto-renew is enabled, but verify the payment method first.",
    subtasks: [],
    attachment: null
  },
  {
    id: "task-7",
    title: "Read Designing Data-Intensive Applications",
    project: "Reading",
    due: "Sep 30",
    dueClass: "",
    priority: 1,
    completed: false,
    description: "Read the replication chapter and capture questions for the next study session.",
    subtasks: [],
    attachment: null
  },
  {
    id: "task-8",
    title: "Clean the desk",
    project: "Home",
    due: "Oct 01",
    dueClass: "",
    priority: 1,
    completed: true,
    description: "Reset before the next work session.",
    subtasks: [],
    attachment: null
  }
];

tasks.forEach(task => { task.workspace = "Personal"; });
tasks[5].workspace = "Work";

// Declared before `state`: its initialiser reads stored sort preferences.
const SORT_STORAGE_KEY = "keydo.viewSort.v1";
const LAST_VIEW_STORAGE_KEY = "keydo.lastView.v1";
const SORT_DEFAULTS = { upcoming: "due", priority: "priority" };
const SORT_LABELS = { default: "Keydo order", due: "Due date", priority: "Priority", title: "Title", project: "Project", added: "Date added" };
const SORT_DIRECTIONS = {
  default: ["built-in", "reversed"],
  due: ["soonest first", "latest first"],
  priority: ["P1 first", "P4 first"],
  title: ["A–Z", "Z–A"],
  project: ["A–Z", "Z–A"],
  added: ["newest first", "oldest first"]
};

const state = {
  view: "today",
  workspace: "Personal",
  project: "Launch plan",
  projectId: null,
  projectsById: new Map(),
  sectionOrders: new Map(),
  sectionOrderKeys: new Map(),
  selectedId: "task-1",
  selected: new Set(),
  bulkSelecting: false,
  selectionAnchorId: null,
  rangeBaseSelection: null,
  rangeSelectedIds: new Set(),
  detailEditing: false,
  notesPreviewOverride: null,
  detailPresentationId: null,
  detailReturnId: null,
  place: null,
  placeReplacement: null,
  storedViewPending: true,
  viewLanding: false,
  booting: true,
  captureOpen: false,
  captureSaving: false,
  subtaskSaving: false,
  captureAttachment: null,
  collapsed: new Set(),
  liveTodoist: false,
  recentCompleted: [],
  completedLoading: false,
  completedError: false,
  reopeningCompleted: new Set(),
  demoCompletionSnapshots: new Map(),
  todoistTimeZone: null,
  todoistConfigured: null,
  runtimeStateLoading: false,
  inboxProjectId: null,
  moveFromId: null,
  moveTargetId: null,
  orderMutationPending: false,
  orderSyncUncertain: false,
  orderLockToken: null,
  orderLockReadOnly: false,
  deleteTargetId: null,
  dueTargetId: null,
  sortByView: loadSortPreferences(),
  query: "",
  commandMode: "all",
  commandIndex: 0,
  commands: [
    { title: "Go to Today", description: "Open the Today view", action: "view:today" },
    { title: "Go to Inbox", description: "Open the Inbox view", action: "view:inbox" },
    { title: "Go to Upcoming", description: "Open the Upcoming view", action: "view:upcoming" },
    { title: "Go to Priority", description: "Open high-priority tasks", action: "view:priority" },
    { title: "Go to Completed", description: "Review recently completed tasks and reopen one", action: "view:completed" },
    { title: "Go to project: Launch plan", description: "Browse the Launch plan project", action: "project:Launch plan" },
    { title: "Go to project: Personal", description: "Browse the Personal project", action: "project:Personal" },
    { title: "Go to project: Home", description: "Browse the Home project", action: "project:Home" },
    { title: "Go to project: Reading", description: "Browse the Reading project", action: "project:Reading" },
    { title: "Go to workspace: Personal", description: "Switch to the Personal workspace", action: "workspace:Personal" },
    { title: "Go to workspace: Work", description: "Switch to the Work workspace", action: "workspace:Work" },
    { title: "Sort this view", description: "Due date, priority, title, project, date added, or Keydo order", action: "sort:choose" },
    { title: "Sort by due date", description: "Soonest first; tasks without a date last", action: "sort:due" },
    { title: "Sort by priority", description: "P1 first, then by due date", action: "sort:priority" },
    { title: "Sort by title", description: "Alphabetical, A to Z", action: "sort:title" },
    { title: "Sort by project", description: "Group tasks by project name", action: "sort:project" },
    { title: "Sort by date added", description: "Newest tasks first", action: "sort:added" },
    { title: "Sort in Keydo order", description: "This view's built-in order", action: "sort:default" },
    { title: "Reverse sort direction", description: "Flip the current sort for this view", action: "sort:reverse" },
    { title: "Reorder selected task in its project", description: "Open the complete project list and clear search", action: "task:reorder-view" },
    { title: "Move selected task to Today", description: "Set the selected task's due date to today", action: "task:today" },
    { title: "Change selected task due date", description: "Today, tomorrow, next week, a date you pick, or no date", action: "task:date" },
    { title: "Add a subtask", description: "Create a child of the selected task", action: "task:subtask" },
    { title: "Move selected task to Tomorrow", description: "Set the selected task's due date to tomorrow", action: "task:tomorrow" },
    { title: "Increase priority", description: "Make the selected task more important", action: "task:priority-up" },
    { title: "Decrease priority", description: "Make the selected task less important", action: "task:priority-down" },
    { title: "Clear selected task date", description: "Remove the selected task's due date", action: "task:clear" },
    { title: "Complete selected task", description: "Toggle completion for the selected task", action: "task:complete" },
    { title: "Delete selected task", description: "Remove the selected task from Keydo and Todoist, after asking", action: "task:delete" },
    { title: "Move selected tasks to Today", description: "Set the selected tasks' due dates to today", action: "bulk:today" },
    { title: "Clear selected task dates", description: "Remove due dates from selected tasks", action: "bulk:clear" },
    { title: "Complete selected tasks", description: "Complete every selected task", action: "bulk:complete" },
    { title: "Edit selected task", description: "Enter the detail editor", action: "task:edit" },
    { title: "Open in Todoist", description: "Leave Keydo and open the original task", action: "task:open" },
    { title: "Attach screenshot", description: "Paste an image from the system clipboard", action: "task:attach" },
    { title: "Move selected task to a project", description: "Pick a project for the selected task", action: "task:moveto" },
    { title: "Move selected task under another task", description: "Pick a parent with the arrow keys, Enter drops", action: "task:nest" },
    { title: "Undo the last change", description: "Take back a completion, a new date or a new priority", action: "undo" },
    { title: "Switch theme", description: "Change between the light and the dark theme", action: "theme" },
    { title: "Turn sound on or off", description: "A soft chime when a task is completed", action: "sound" },
    { title: "Show keyboard help", description: "Open the keyboard map", action: "help" }
  ]
};

const taskList = document.getElementById("task-list");
const detailPane = document.getElementById("detail-pane");
const detailEmpty = document.getElementById("detail-empty");
const detailContent = document.getElementById("detail-content");
const workspaceGrid = document.getElementById("workspace-grid");
const searchInput = document.getElementById("search-input");
const toast = document.getElementById("toast");
const bulkBar = document.getElementById("bulk-bar");
const deleteBackdrop = document.getElementById("delete-backdrop");
const deleteCopy = document.getElementById("delete-copy");
const deleteCancel = document.getElementById("delete-cancel");
const deleteConfirm = document.getElementById("delete-confirm");
const commandBackdrop = document.getElementById("command-backdrop");
const commandSearch = document.getElementById("command-search");
const commandList = document.getElementById("command-list");
const helpBackdrop = document.getElementById("help-backdrop");
const dueBackdrop = document.getElementById("due-backdrop");
const dueSpecificForm = document.getElementById("due-specific-form");
const dueSpecificInput = document.getElementById("due-specific-input");
const sortBackdrop = document.getElementById("sort-backdrop");
const quickCapture = document.getElementById("quick-capture");
const captureInput = document.getElementById("capture-input");
const capturePreview = document.getElementById("capture-preview");
const bootOverlay = document.getElementById("boot-overlay");

// ── Three-pane interface (D-019): chrome that sits around the task logic ──
const listScroll = document.getElementById("list-scroll");
const rowGhosts = document.getElementById("row-ghosts");
const toastBox = document.getElementById("toast-box");
const dueCalendar = document.getElementById("due-calendar");
const helpDialog = document.getElementById("help-dialog");
const prefersReducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
const EASE = "cubic-bezier(.2,.8,.2,1)";
const THEME_STORAGE_KEY = "keydo.theme.v1";
const SOUND_STORAGE_KEY = "keydo.sound.v1";
const DONE_TODAY_STORAGE_KEY = "keydo.doneToday.v1";
const VIEW_KEYS = { 1: "today", 2: "upcoming", 3: "priority", 4: "inbox", 5: "completed" };
const KEY_LABELS = { Enter: "↵", "-": "−", "↑ ↓": "↑↓", "← →": "←→", PageUp: "PgUp", PageDown: "PgDn" };
// Todoist names its project colours; these are the values its own apps use.
const TODOIST_COLORS = { berry_red: "#b8255f", red: "#db4035", orange: "#ff9933", yellow: "#fad000", olive_green: "#afb83b", lime_green: "#7ecc49", green: "#299438", mint_green: "#6accbc", teal: "#158fad", sky_blue: "#14aaf5", light_blue: "#96c3eb", blue: "#4073ff", grape: "#884dff", violet: "#af38eb", lavender: "#eb96eb", magenta: "#e05194", salmon: "#ff8d85", charcoal: "#808080", grey: "#b8b8b8", taupe: "#ccac93" };
const FALLBACK_PROJECT_COLORS = ["#7c5cff", "#2c9a6a", "#d97a06", "#2f6fdb", "#e05194", "#158fad"];
const COMMAND_KEYS = {
  "view:today": ["1"], "view:upcoming": ["2"], "view:priority": ["3"], "view:inbox": ["4"], "view:completed": ["5"],
  "task:today": ["T"], "task:tomorrow": ["Shift", "T"], "task:date": ["D"], "task:clear": ["C"], "task:complete": ["Space"],
  "task:delete": ["Del"], "task:priority-up": ["+"], "task:priority-down": ["-"], "task:subtask": ["S"], "task:edit": ["Enter"],
  "task:open": ["O"], "task:moveto": ["M"], "task:nest": ["Shift", "M"], "task:reorder-view": ["R"], "task:attach": ["Ctrl", "V"],
  "sort:choose": ["B"], help: ["?"], undo: ["Z"]
};
// In details the same letters mean other things, so only these hold there.
const DETAIL_COMMAND_KEYS = {
  "task:complete": ["C"], "task:date": ["D"], "task:priority-up": ["+"], "task:priority-down": ["-"], "task:subtask": ["S"],
  "task:open": ["O"], "task:moveto": ["M"], "task:attach": ["Ctrl", "V"], help: ["?"], undo: ["Z"]
};
function commandKeysFor(action) {
  return (state.detailEditing ? DETAIL_COMMAND_KEYS : COMMAND_KEYS)[action];
}
// How a row leaves the list, by task id. The action that removes it says so before it renders.
const exitKinds = new Map();
const pulseIds = new Set();
const heldKeys = new Map();
let soundOn = readStored(SOUND_STORAGE_KEY) === "on";
let audioContext = null;
let pendingUndo = null;
let helpContext = "list";
let lastCounts = {};
let lastProjectsHtml = null;
let lastKeyBarHtml = null;
let allClearPending = false;
let lastPlaceKey = null;
let doneToday = { date: "", live: null, ids: [] };
let chromeSyncQueued = false;

function readStored(key) {
  try { return window.localStorage.getItem(key); } catch { return null; }
}

function writeStored(key, value) {
  try { window.localStorage.setItem(key, value); } catch { /* The choice still holds for this visit. */ }
}

function icon(name, extra = "") {
  return `<svg class="i ${extra}" aria-hidden="true"><use href="#i-${name}"/></svg>`;
}

function keycap(id) {
  return `<kbd data-k="${escapeAttr(id)}">${escapeHtml(KEY_LABELS[id] ?? id)}</kbd>`;
}

function keycaps(...ids) {
  return ids.length > 1 ? `<span class="keys">${ids.map(keycap).join("")}</span>` : keycap(ids[0]);
}

function projectColor(name, projectId) {
  const color = projectId ? state.projectsById.get(projectId)?.color : null;
  if (color && TODOIST_COLORS[color]) return TODOIST_COLORS[color];
  if (!name || name === "Inbox") return "var(--p4)";
  let hash = 0;
  for (const character of name) hash = (hash * 31 + character.codePointAt(0)) >>> 0;
  return FALLBACK_PROJECT_COLORS[hash % FALLBACK_PROJECT_COLORS.length];
}

// ── Dates for the due-date chooser ──
function todayKey() {
  return dueDateKeyForRelativeLabel("Today", new Date(), state.todoistTimeZone);
}

function shiftDateKey(key, days, months = 0) {
  const [year, month, day] = key.split("-").map(Number);
  if (!months) return new Date(Date.UTC(year, month - 1, day + days)).toISOString().slice(0, 10);
  const lastDay = new Date(Date.UTC(year, month + months, 0)).getUTCDate();
  return new Date(Date.UTC(year, month - 1 + months, Math.min(day, lastDay))).toISOString().slice(0, 10);
}

function nextWeekKey() {
  const today = todayKey();
  const weekday = new Date(`${today}T00:00:00Z`).getUTCDay();
  return shiftDateKey(today, ((8 - weekday) % 7) || 7);
}

function formatDateKey(key, options) {
  // A date in another year says which year.
  const year = key.slice(0, 4) === todayKey().slice(0, 4) ? {} : { year: "numeric" };
  return new Date(`${key}T00:00:00Z`).toLocaleDateString(undefined, { timeZone: "UTC", ...options, ...year });
}

// The demo tasks carry real dates counted from today, so they sort and group as Todoist's do.
const DEMO_DUE_DAYS = { Today: 0, Tomorrow: 1, "Sep 28": 9, "Sep 30": 11, "Oct 01": -3 };
for (const task of tasks) {
  if (!(task.due in DEMO_DUE_DAYS)) continue;
  task.dueDateKey = shiftDateKey(todayKey(), task.dueClass === "overdue" ? -1 : DEMO_DUE_DAYS[task.due]);
  Object.assign(task, dueStateForDateKey(task.dueDateKey, false, new Date(), state.todoistTimeZone));
}

function pickedDateKey() {
  return /^\d{4}-\d{2}-\d{2}$/.test(dueSpecificInput.value) ? dueSpecificInput.value : todayKey();
}

function renderDueCalendar() {
  const picked = pickedDateKey();
  const [year, month] = picked.split("-").map(Number);
  const firstWeekday = new Date(Date.UTC(year, month - 1, 1)).getUTCDay();
  const start = shiftDateKey(`${picked.slice(0, 8)}01`, -((firstWeekday + 6) % 7));
  const today = todayKey();
  const current = tasks.find(task => task.id === state.dueTargetId)?.dueDateKey ?? null;
  const choosing = !dueSpecificForm.hidden;
  let cells = "";
  for (let index = 0; index < 42; index += 1) {
    const key = shiftDateKey(start, index);
    const classes = [Number(key.slice(5, 7)) !== month ? "outside" : "", key === today ? "is-today" : "", key === current ? "is-current" : "", key === picked ? "is-picked" : ""].join(" ");
    cells += `<span class="${classes}" data-cal-date="${key}">${Number(key.slice(8))}</span>`;
  }
  dueCalendar.classList.toggle("active", choosing);
  dueCalendar.innerHTML = `<div class="calendar-head"><span>${escapeHtml(formatDateKey(picked, { month: "long", year: "numeric" }))}</span><span>${choosing ? escapeHtml(formatDateKey(picked, { weekday: "short", day: "numeric", month: "short" })) : ""}</span></div>
    <div class="calendar-grid">${["M", "T", "W", "T", "F", "S", "S"].map(day => `<span class="weekday">${day}</span>`).join("")}${cells}</div>`;
}

function moveDueCalendar(days, months) {
  dueSpecificInput.value = shiftDateKey(pickedDateKey(), days, months);
  renderDueCalendar();
}

// ── Sound and sparkle ──
function tone(frequency, at, duration, volume = 0.05, type = "triangle") {
  if (!soundOn) return;
  try {
    audioContext ??= new (window.AudioContext || window.webkitAudioContext)();
    if (audioContext.state === "suspended") void audioContext.resume();
    const oscillator = audioContext.createOscillator();
    const gain = audioContext.createGain();
    const start = audioContext.currentTime + at;
    oscillator.type = type;
    oscillator.frequency.value = frequency;
    gain.gain.setValueAtTime(0.0001, start);
    gain.gain.linearRampToValueAtTime(volume, start + 0.008);
    gain.gain.exponentialRampToValueAtTime(0.0001, start + duration);
    oscillator.connect(gain).connect(audioContext.destination);
    oscillator.start(start);
    oscillator.stop(start + duration + 0.02);
  } catch {
    // No audio device: the interface is complete without sound.
  }
}

function playSound(name) {
  if (name === "done") { tone(784, 0, 0.16); tone(1174.7, 0.07, 0.3, 0.045); }
  else if (name === "back") tone(587, 0, 0.12, 0.035, "sine");
  else if (name === "move") tone(523, 0, 0.1, 0.035, "sine");
  else if (name === "add") { tone(659, 0, 0.1, 0.04, "sine"); tone(880, 0.06, 0.16, 0.035, "sine"); }
  else if (name === "clear") [784, 988, 1175, 1568].forEach((frequency, index) => tone(frequency, index * 0.08, 0.34, 0.045));
}

function burst(target, count = 10, distance = 34) {
  if (prefersReducedMotion || !target) return;
  const box = target.getBoundingClientRect();
  const centerX = box.left + box.width / 2;
  const centerY = box.top + box.height / 2;
  const colors = ["var(--p1)", "var(--p2)", "var(--p3)", "var(--ink)"];
  const layer = document.getElementById("fx");
  for (let index = 0; index < count; index += 1) {
    const spark = document.createElement("i");
    const angle = (index / count) * Math.PI * 2 + Math.random() * 0.5;
    const reach = distance * (0.6 + Math.random() * 0.6);
    const dash = index % 2;
    spark.style.cssText = `left:${centerX}px;top:${centerY}px;width:${dash ? 9 : 5}px;height:${dash ? 3 : 5}px;background:${colors[index % 4]}`;
    layer.append(spark);
    const at = (offset, scale) => `translate(-50%,-50%) rotate(${angle}rad) translateX(${offset}px) scale(${scale})`;
    spark.animate(
      [{ transform: at(9, 1), opacity: 1 }, { transform: at(reach * 0.85, 1), opacity: 1, offset: 0.55 }, { transform: at(reach, 0.4), opacity: 0 }],
      { duration: 620, easing: "cubic-bezier(.15,.7,.3,1)" }
    ).onfinish = () => spark.remove();
  }
}

// Rows are replaced on every render. This plays the difference: rows that
// left finish as ghosts above the list, rows that stayed slide to their new
// place, and the cursor glides from the row it was on.
function animateListChange(before, previousSelectedId) {
  const marked = new Map(exitKinds);
  exitKinds.clear();
  if (prefersReducedMotion || !before) return;
  const rows = new Map([...taskList.querySelectorAll(".task-row")].map(row => [row.dataset.taskId, row]));
  if (!before.size) {
    // A different list: let it arrive from the top down.
    let index = 0;
    for (const row of rows.values()) {
      if (index >= 14) break;
      row.animate([{ opacity: 0, transform: "translateY(6px)" }, { opacity: 1, transform: "none" }], { duration: 200, delay: index * 16, easing: EASE, fill: "backwards" });
      index += 1;
    }
    return;
  }
  let hold = 0;
  for (const [id, old] of before) {
    if (rows.has(id)) continue;
    const kind = marked.get(id) ?? "gone";
    const ghost = old.row;
    // A ghost is only a picture of the row: it must never be found, counted or clicked as a task.
    ghost.className = `row-ghost x-${kind} ${ghost.classList.contains("completed") ? "completed" : ""}`;
    for (const attribute of ["data-task-id", "aria-current", "role", "tabindex", "data-index"]) ghost.removeAttribute(attribute);
    for (const part of ghost.querySelectorAll("[data-complete], [data-select], [data-collapse]")) {
      for (const attribute of ["data-complete", "data-select", "data-collapse", "aria-label", "title"]) part.removeAttribute(attribute);
    }
    ghost.style.top = `${old.top}px`;
    rowGhosts.append(ghost);
    if (kind === "done") { hold = 300; burst(ghost.querySelector(".complete-button")); }
    window.setTimeout(() => ghost.remove(), kind === "done" ? 470 : 210);
  }
  for (const [id, row] of rows) {
    const old = before.get(id);
    if (!old) {
      row.animate([{ opacity: 0, transform: "translateY(6px)" }, { opacity: 1, transform: "none" }], { duration: 200, delay: hold, easing: EASE, fill: "backwards" });
      continue;
    }
    const delta = old.top - row.offsetTop;
    if (delta) row.animate([{ transform: `translateY(${delta}px)` }, { transform: "none" }], { duration: 220, delay: hold, easing: EASE, fill: "backwards" });
  }
  const selectedRow = rows.get(state.selectedId);
  const previous = before.get(previousSelectedId);
  if (selectedRow && previous && previousSelectedId !== state.selectedId && rows.has(previousSelectedId) && !hold) {
    const delta = previous.top - selectedRow.offsetTop;
    for (const pseudoElement of ["::before", "::after"]) {
      selectedRow.animate([{ transform: `translateY(${delta}px)` }, { transform: "none" }], { duration: 90, easing: EASE, pseudoElement });
    }
  }
}

// ── Sidebar ──
function renderSidebar() {
  const open = filterTasksByWorkspaceAndQuery(tasks, state.workspace, "").filter(task => !task.completed);
  const counts = {
    today: open.filter(task => task.due === "Today" || task.dueClass === "overdue").length,
    upcoming: open.filter(task => task.due !== "Today" && task.due !== "No date" && task.dueClass !== "overdue").length,
    priority: open.filter(task => task.priority >= 3).length,
    inbox: open.filter(task => isTaskInProject(task, state.inboxProjectId, "Inbox")).length,
  };
  const overdue = open.some(task => task.dueClass === "overdue");
  for (const element of document.querySelectorAll("[data-count]")) {
    const key = element.dataset.count;
    const text = counts[key] ? String(counts[key]) : "";
    if (element.textContent !== text) {
      const changed = lastCounts[key] != null && element.textContent !== "";
      element.textContent = text;
      if (changed && !prefersReducedMotion) { element.classList.remove("bump"); void element.offsetWidth; element.classList.add("bump"); }
    }
    element.classList.toggle("hot", key === "today" && overdue);
  }
  lastCounts = counts;

  const projects = state.liveTodoist
    ? [...state.projectsById.values()].filter(project => project.id !== state.inboxProjectId).map(project => ({ id: project.id, name: project.name }))
    : [...new Set(filterTasksByWorkspaceAndQuery(tasks, state.workspace, "").map(task => task.project))].filter(name => name && name !== "Inbox").map(name => ({ id: null, name }));
  const html = projects.length ? projects.map(project => {
    const count = open.filter(task => isTaskInProject(task, project.id, project.name)).length;
    return `<button class="nav-item" type="button" tabindex="-1" data-project="${escapeAttr(project.name)}"${project.id ? ` data-project-id="${escapeAttr(project.id)}"` : ""}><span class="dot" style="color:${projectColor(project.name, project.id)}"></span><span class="nm">${escapeHtml(project.name)}</span><span class="ct">${count || ""}</span></button>`;
  }).join("") : `<div class="nav-empty">No projects yet</div>`;
  if (html !== lastProjectsHtml) {
    document.getElementById("nav-projects").innerHTML = html;
    lastProjectsHtml = html;
  }
  renderDayRing(counts.today);
}

// Tasks completed through Keydo today. Live counts survive a reload; demo counts do not.
function doneTodayIds() {
  const date = todayKey();
  if (doneToday.date !== date || doneToday.live !== state.liveTodoist) {
    let ids = [];
    if (state.liveTodoist) {
      try {
        const stored = JSON.parse(readStored(DONE_TODAY_STORAGE_KEY) ?? "null");
        if (stored?.date === date && Array.isArray(stored.ids)) ids = stored.ids.filter(id => typeof id === "string");
      } catch {
        ids = [];
      }
    }
    doneToday = { date, live: state.liveTodoist, ids };
  }
  return doneToday.ids;
}

function noteCompletion(taskId, completed) {
  const ids = doneTodayIds().filter(id => id !== taskId);
  if (completed) ids.push(taskId);
  doneToday.ids = ids;
  if (state.liveTodoist) writeStored(DONE_TODAY_STORAGE_KEY, JSON.stringify({ date: doneToday.date, ids }));
}

function renderDayRing(openToday) {
  const ring = document.getElementById("day-ring");
  const done = doneTodayIds().length;
  const total = done + openToday;
  const circumference = 2 * Math.PI * 10;
  if (!ring.firstChild) {
    ring.innerHTML = `<svg viewBox="0 0 26 26" aria-hidden="true"><circle class="trk" cx="13" cy="13" r="10"/><circle class="val" cx="13" cy="13" r="10" stroke-dasharray="${circumference}" stroke-dashoffset="${circumference}"/></svg><span class="num"></span><small>done today</small>`;
  }
  ring.querySelector(".val").setAttribute("stroke-dashoffset", String(circumference * (1 - (total ? done / total : 0))));
  const number = ring.querySelector(".num");
  const text = `${done} of ${total}`;
  if (number.textContent && number.textContent !== text && !prefersReducedMotion) { number.classList.remove("bump"); void number.offsetWidth; number.classList.add("bump"); }
  number.textContent = text;
}

// ── Key bar: the keys for wherever the keyboard is ──
function keyContext() {
  if (deleteBackdrop.classList.contains("visible")) return "delete";
  if (dueBackdrop.classList.contains("visible")) return dueSpecificForm.hidden ? "due" : "calendar";
  if (sortBackdrop.classList.contains("visible")) return "sort";
  if (helpBackdrop.classList.contains("visible")) return "help";
  if (commandBackdrop.classList.contains("visible")) return "commands";
  if (state.captureOpen) return "capture";
  if (state.moveFromId) return "move";
  const active = document.activeElement;
  if (active === searchInput) return "search";
  if (active?.id === "detail-title-input") return "title";
  if (active?.id === "description-editor") return "notes";
  if (active?.id === "subtask-create-input") return "subtask";
  if (state.detailEditing) return active?.closest?.("#subtask-list") ? "subtasks" : "detail";
  if (state.selected.size || state.bulkSelecting) return "bulk";
  return "list";
}

function renderKeyBar() {
  const task = currentTask();
  const completing = task?.completed || state.view === "completed" ? "Reopen" : "Complete";
  const bars = {
    list: ["List", state.view === "completed"
      ? [[["↑ ↓"], "Select"], [["Space"], "Reopen"], [["G"], "Go to"], [["/"], "Search"], [["N"], "New"], [["Z"], "Undo"]]
      : [[["↑ ↓"], "Select"], ...(state.query ? [[["Esc"], "Clear search"]] : []), [["Space"], "Complete"], [["Enter"], "Details"], [["T"], "Today"], [["D"], "Date"], [["-", "+"], "Priority"], [["M"], "Move"], [["N"], "New"], [["/"], "Search"], [["Z"], "Undo"]]],
    detail: ["Details", [[["T"], "Title"], [["N"], "Notes"], [["D"], "Date"], [["S"], "Add subtask"], [["Shift", "S"], "Browse subtasks"], ...(parentOfCurrentTask() ? [[["←"], "Parent"]] : []), [["C"], completing], [["Esc"], "Back to list"]]],
    subtasks: ["Subtasks", [[["↑ ↓"], "Move"], [["Enter"], "Open subtask"], ...(parentOfCurrentTask() ? [[["←"], "Parent"]] : []), [["S"], "Add subtask"], [["Esc"], "Back to list"]]],
    bulk: [`${state.selected.size} selected`, [...(state.selected.size ? [[["Space"], state.view === "completed" ? "Reopen this task" : "Complete the selection"], [["Enter"], "Actions for the selection"]] : []), [["Shift", "↑ ↓"], "Extend"], [["Shift", "Space"], "Add or remove a task"], [["Esc"], "Clear selection"]]],
    search: ["Search", [[["↑ ↓"], "Go to results"], [["Enter"], "First result"], [["Esc"], state.query ? "Clear search" : "Leave search"]]],
    title: ["Title", [[["Ctrl", "Enter"], "Save and return"], [["Esc"], "Done"], [["Alt", "N"], "Notes"], [["Alt", "S"], "Add subtask"]]],
    notes: ["Notes", [[["Ctrl", "Enter"], "Save and return"], [["Esc"], "Done"], [["Alt", "T"], "Title"], [["Alt", "S"], "Add subtask"]]],
    subtask: ["Subtask", [[["Enter"], "Add"], [["↑"], "Browse subtasks"], [["Esc"], "Done"]]],
    capture: ["New task", [[["Enter"], "Add"], [["Ctrl", "V"], "Attach a screenshot"], [["Esc"], "Cancel"]]],
    commands: ["Commands", [[["↑ ↓"], "Choose"], [["Enter"], "Run"], [["Esc"], "Close"]]],
    // Enter answers whichever button has the keyboard; Tab moves between them.
    delete: ["Delete", [[["Enter"], document.activeElement === deleteCancel ? "Cancel" : "Delete"], [["Tab"], "Switch"], [["Esc"], "Cancel"]]],
    due: ["Date", [[["↑ ↓"], "Choose"], [["Enter"], "Apply"], [["D"], "Pick a date"], [["Esc"], "Cancel"]]],
    calendar: ["Calendar", [[["← →"], "Day"], [["↑ ↓"], "Week"], [["PageUp", "PageDown"], "Month"], [["Enter"], "Apply"], [["Esc"], "Cancel"]]],
    sort: ["Sort", [[["↑ ↓"], "Choose"], [["Enter"], "Apply"], [["Esc"], "Cancel"]]],
    help: ["Keyboard map", [[["← →"], "List or details"], [["Esc"], "Close"]]],
    move: ["Move", [[["↑ ↓"], "Choose a parent"], [["Enter"], "Move here"], [["Esc"], "Cancel"]]]
  };
  const context = keyContext();
  const [label, keys] = bars[context];
  const html = keys.map(([ids, text]) => `<span>${keycaps(...ids)}${escapeHtml(text)}</span>`).join("");
  const signature = `${context}\u0000${label}\u0000${html}`;
  if (signature === lastKeyBarHtml) return;
  lastKeyBarHtml = signature;
  const contextLabel = document.getElementById("key-context");
  contextLabel.textContent = label;
  contextLabel.classList.toggle("alt", context !== "list");
  document.getElementById("key-list").innerHTML = html;
}

function keycapId(event) {
  const named = { " ": "Space", Escape: "Esc", ArrowUp: "↑", ArrowDown: "↓", ArrowLeft: "←", ArrowRight: "→", Delete: "Del", "=": "+", _: "-", Control: "Ctrl", Meta: "Ctrl" };
  return named[event.key] ?? (event.key.length === 1 ? event.key.toUpperCase() : event.key);
}

function showPressedKeycaps() {
  for (const [id, inList] of heldKeys) {
    for (const cap of document.querySelectorAll(`[data-k~="${id.replace(/["\\]/g, "\\$&")}"]`)) {
      // The sidebar's keys only apply while the list has the keyboard.
      if (!inList && cap.closest(".side")) continue;
      cap.classList.add("pressed");
    }
  }
}

function pressKeycap(id) {
  const context = keyContext();
  heldKeys.set(id, context === "list" || context === "bulk");
  showPressedKeycaps();
  window.clearTimeout(pressKeycap.timers?.get(id));
  pressKeycap.timers ??= new Map();
  pressKeycap.timers.set(id, window.setTimeout(() => {
    heldKeys.delete(id);
    for (const cap of document.querySelectorAll(`[data-k~="${id.replace(/["\\]/g, "\\$&")}"]`)) cap.classList.remove("pressed");
  }, 170));
}

// Dialogs open and close by class, and focus moves without a render, so the
// key bar follows every interaction a frame later.
function queueChromeSync() {
  if (chromeSyncQueued) return;
  chromeSyncQueued = true;
  window.requestAnimationFrame(() => {
    chromeSyncQueued = false;
    renderKeyBar();
    showPressedKeycaps();
  });
}

// ── Keyboard map ──
const KEY_MAP_ROWS = [
  [["Esc", 1.25], ["1"], ["2"], ["3"], ["4"], ["5"], ["6"], ["7"], ["8"], ["9"], ["0"], ["-"], ["+"], ["Del", 1.5]],
  [["Tab", 1.75], ["Q"], ["W"], ["E"], ["R"], ["T"], ["Y"], ["U"], ["I"], ["O"], ["P"], ["Enter", 3]],
  [["Caps", 2.25], ["A"], ["S"], ["D"], ["F"], ["G"], ["H"], ["J"], ["K"], ["L"], [";"], ["'"], ["PageUp", 1.5]],
  [["Shift", 2.75], ["Z"], ["X"], ["C"], ["V"], ["B"], ["N"], ["M"], [","], ["."], ["/"], ["↑"], ["PageDown", 1]],
  [["Ctrl", 1.5], ["Alt", 1.5], ["Space", 8.75], ["←"], ["↓"], ["→"]]
];
const KEY_MAP = {
  list: {
    Esc: "Back", 1: "Today", 2: "Upcoming", 3: "Priority", 4: "Inbox", 5: "Completed", "-": "Priority", "+": "Priority", Del: "Delete",
    Tab: "Details", E: "Details", R: "Reorder", T: "Today", O: "Todoist", Enter: "Open details", S: "Subtask", D: "Date", G: "Go to", PageUp: "Page",
    Z: "Undo", C: "Clear date", B: "Sort", N: "New", M: "Move", "/": "Search", "↑": "Select", PageDown: "Page",
    Space: "Complete", "←": "Collapse", "↓": "Select", "→": "Expand"
  },
  detail: {
    Esc: "To list", "-": "Priority", "+": "Priority", T: "Title", O: "Todoist", Enter: "Open subtask", S: "Subtask", D: "Date", G: "Go to",
    Z: "Undo", C: "Complete", N: "Notes", M: "Move", "/": "Search", "←": "Parent"
  }
};
const KEY_COMBOS = {
  list: [[["Shift", "T"], "Move to Tomorrow"], [["Shift", "↑ ↓"], "Select a range"], [["Shift", "Space"], "Select one more"], [["Alt", "↑ ↓"], "Reorder in a project"], [["Alt", "← →"], "Nest or outdent"], [["Shift", "M"], "Move under a task"], [["Ctrl", "K"], "Commands"], [["Ctrl", "V"], "Attach a screenshot"], [["?"], "This map"]],
  detail: [[["Shift", "Tab"], "Return to the list"], [["Shift", "S"], "Browse subtasks, then ↑ ↓"], [["Ctrl", "Enter"], "Save and return to the list"], [["Alt", "T"], "The same keys while typing"], [["Ctrl", "K"], "Commands"], [["Ctrl", "V"], "Attach a screenshot"], [["?"], "This map"]]
};

function renderKeyMap() {
  const map = KEY_MAP[helpContext];
  helpDialog.innerHTML = `<div class="help-head"><h2>Keyboard map</h2><div class="segmented"><button type="button" tabindex="-1" data-help-context="list" aria-pressed="${helpContext === "list"}">In a list</button><button type="button" tabindex="-1" data-help-context="detail" aria-pressed="${helpContext === "detail"}">In details</button></div>${keycap("← →")}</div>
    <div class="key-map">${KEY_MAP_ROWS.map(row => `<div class="key-map-row">${row.map(([id, width]) => `<div class="map-key ${map[id] ? "has" : ""} ${id === "Space" && map[id] ? "primary" : ""}" data-k="${escapeAttr(id)}" style="--w:${width ?? 1}"><span>${escapeHtml(KEY_LABELS[id] ?? id)}</span>${map[id] ? `<em>${escapeHtml(map[id])}</em>` : ""}</div>`).join("")}</div>`).join("")}</div>
    <div class="key-combos">${KEY_COMBOS[helpContext].map(([ids, text]) => `<div><span>${escapeHtml(text)}</span><span>${keycaps(...ids)}</span></div>`).join("")}</div>
    <div class="modal-foot"><span>Press any key to see it on the map</span><span class="sp"></span><span>${keycap("Esc")} close</span></div>`;
}

// ── Theme and sound ──
function applyTheme(theme) {
  document.documentElement.dataset.theme = theme;
  document.querySelector("meta[name='theme-color']")?.setAttribute("content", theme === "dark" ? "#0e111a" : "#f2f0eb");
  renderChromeButtons();
}

function toggleTheme() {
  const next = document.documentElement.dataset.theme === "dark" ? "light" : "dark";
  writeStored(THEME_STORAGE_KEY, next);
  applyTheme(next);
}

function toggleSound() {
  soundOn = !soundOn;
  writeStored(SOUND_STORAGE_KEY, soundOn ? "on" : "off");
  renderChromeButtons();
  showToast(soundOn ? "Sound on" : "Sound off");
  playSound("done");
}

function renderChromeButtons() {
  const dark = document.documentElement.dataset.theme === "dark";
  const themeButton = document.getElementById("theme-button");
  themeButton.innerHTML = icon(dark ? "sun" : "moon");
  themeButton.title = dark ? "Switch to the light theme" : "Switch to the dark theme";
  themeButton.setAttribute("aria-label", themeButton.title);
  const soundButton = document.getElementById("sound-button");
  soundButton.innerHTML = icon(soundOn ? "sound" : "mute");
  soundButton.title = soundOn ? "Turn sound off" : "Turn sound on";
  soundButton.setAttribute("aria-label", soundButton.title);
}

// ── Undo ──
// One change can be taken back: completing a task, a new date, or a new
// priority. Undo runs the opposite action through the same paths a key
// press would, after the change it reverses has finished saving.
const UNDO_MS = 12000;
function offerUndo(pending, reverse, what) {
  const undo = { pending, reverse, what };
  pendingUndo = undo;
  Promise.resolve(pending).then(() => expireUndoLater(undo));
}

function expireUndoLater(undo) {
  // The message carrying the Undo button leaves with the offer.
  window.setTimeout(() => { if (pendingUndo === undo) { clearUndo(); toastBox.classList.remove("visible"); } }, UNDO_MS);
}

function clearUndo() {
  pendingUndo = null;
  document.getElementById("toast-undo").hidden = true;
}

async function undoLast() {
  const undo = pendingUndo;
  if (!undo) { showToast("Nothing to undo"); return; }
  clearUndo();
  showToast("Undoing…");
  await undo.pending;
  // A reverse action answers false when it was refused, for example because
  // another change was still saving. The offer then stands, so Z works again.
  const reversed = await undo.reverse();
  if (reversed === false && !pendingUndo) {
    pendingUndo = undo;
    expireUndoLater(undo);
    // Say again why, this time with the Undo button and for as long as the offer lasts.
    showToast(toast.textContent);
  }
}

// Another window, or the phone, may have changed the task since. Read Todoist
// before putting an old value back; if that cannot be done, do not undo.
async function refreshBeforeUndo() {
  if (!state.liveTodoist) return true;
  if (await refreshFromSync()) return true;
  showToast("Could not check Todoist · not undone");
  return false;
}

async function reopenAfterUndo(snapshot) {
  let current = tasks.find(item => item.id === snapshot.id);
  if (current && !current.completed) { showToast("Already open · nothing to undo"); return true; }
  if (current) {
    await toggleComplete(snapshot.id, { undoing: true });
    current = tasks.find(item => item.id === snapshot.id);
    if (current?.completed) return false;
  }
  if (current) {
    // Reopened in place.
  } else if (state.liveTodoist) {
    // A sync has already taken the completed task off the active list, so
    // reopen it the way the Completed view does.
    if (!state.recentCompleted.some(item => item.id === snapshot.id)) state.recentCompleted = [{ ...snapshot, completed: true }, ...state.recentCompleted];
    // The reopen may be refused (the request fails, or another tab holds the order lock): the offer then stands.
    if (!await reopenRecentCompleted(snapshot.id, { undoing: true })) return false;
  } else {
    showToast("That task is gone · nothing to undo");
    return true;
  }
  returnCursorAfterUndo(snapshot.id);
  return true;
}

// D-017 in reverse: when an undone task comes back into the list, the
// cursor returns to it, unless the user has moved on since it left.
function returnCursorAfterUndo(taskId) {
  if (state.detailEditing || !visibleTasks().some(task => task.id === taskId)) return;
  // The user may have started something else while the undo was saving: never take the keyboard from it.
  if (state.captureOpen || state.moveFromId || document.querySelector(".modal-backdrop.visible") || document.activeElement?.matches?.("input, textarea")) return;
  const replacement = state.placeReplacement;
  const stillWhereItWasPut = replacement?.from === taskId && replacement.to === state.selectedId;
  if (state.selectedId != null && state.selectedId !== taskId && !stillWhereItWasPut) return;
  state.selectedId = taskId;
  state.placeReplacement = null;
  resetSelectionRange(taskId);
  render();
  focusSelectedTask();
}

// Today lists what is overdue before what is due today, each task with its subtasks.
function overdueFirst(list, reverse) {
  const byId = new Map(list.map(task => [task.id, task]));
  const rootOf = task => {
    let root = task;
    const seen = new Set();
    while (root.parentId && byId.has(root.parentId) && !seen.has(root.id)) { seen.add(root.id); root = byId.get(root.parentId); }
    return root;
  };
  const overdue = [];
  const rest = [];
  for (const task of list) (rootOf(task).dueClass === "overdue" ? overdue : rest).push(task);
  return reverse ? [...rest, ...overdue] : [...overdue, ...rest];
}

// Group headings appear only where the list's order already keeps each group together.
function taskGroup(task) {
  if (state.query.trim()) return null;
  const sort = currentSort();
  if (state.view === "today" && sort.key === "default") return task.dueClass === "overdue" ? { key: "overdue", label: "Overdue", warn: true } : { key: "today", label: "Today" };
  if (state.view === "upcoming" && sort.key === "due") {
    // Name the day from the date itself: a repeating task's own label is "Recurring", whatever its date.
    const key = typeof task.dueDateKey === "string" ? task.dueDateKey.slice(0, 10) : null;
    if (!key) return { key: task.due, label: task.due };
    return { key, label: key === shiftDateKey(todayKey(), 1) ? "Tomorrow" : formatDateKey(key, { weekday: "long", month: "short", day: "numeric" }) };
  }
  if (state.view === "priority" && sort.key === "priority") return { key: `p${task.priority}`, label: `Priority ${5 - task.priority}` };
  return null;
}

function escapeAttr(value) {
  return escapeHtml(value).replace(/`/g, "&#096;");
}

function randomUuid() {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = [...bytes].map(byte => byte.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

function queryTaskRow(taskId) {
  if (taskId == null) return null;
  try {
    const escaped = typeof CSS !== "undefined" && CSS.escape ? CSS.escape(String(taskId)) : String(taskId).replace(/"/g, "");
    return document.querySelector(`[data-task-id="${escaped}"]`);
  } catch {
    return null;
  }
}

function currentTask() {
  if (state.selectedId == null) return null;
  return tasks.find(task => task.id === state.selectedId) ?? null;
}

function updateTodoistTimeZone(user) {
  const timeZone = user?.tz_info?.timezone;
  if (typeof timeZone !== "string" || !timeZone.trim()) return false;
  try {
    new Intl.DateTimeFormat(undefined, { timeZone }).format();
    const changed = state.todoistTimeZone !== timeZone;
    state.todoistTimeZone = timeZone;
    return changed;
  } catch {
    // Ignore malformed account settings and keep the last valid zone.
    return false;
  }
}

function mapTodoistItem(item, projectId, projectMeta, projectName, attachments = []) {
  const dueDateKey = todoistDueDateKey(item.due, state.todoistTimeZone);
  const dueState = dueStateForDateKey(dueDateKey, Boolean(item.due?.is_recurring), new Date(), state.todoistTimeZone);
  return {
    id: item.id,
    title: item.content ?? "",
    projectId,
    projectOrderKey: projectMeta?.orderKey ?? null,
    projectChildOrder: projectMeta?.childOrder ?? null,
    projectOrderParentId: projectMeta?.parentId ?? null,
    sectionId: item.section_id ?? null,
    sectionOrder: state.sectionOrders.get(item.section_id) ?? null,
    sectionOrderKey: state.sectionOrderKeys.get(item.section_id) ?? null,
    orderKey: typeof item.order_key === "string" ? item.order_key : null,
    project: projectName ?? "Inbox",
    parentId: item.parent_id ?? null,
    due: dueState.due,
    dueDateKey,
    dueClass: dueState.dueClass,
    recurring: Boolean(item.due?.is_recurring),
    dueHasTime: typeof item.due?.date === "string" && item.due.date.includes("T"),
    todoistDue: todoistDueOf(item.due),
    dayOrder: typeof item.day_order === "number" ? item.day_order : null,
    addedAt: item.added_at ?? null,
    priority: item.priority ?? 1,
    completed: Boolean(item.checked),
    workspace: "Personal",
    description: item.description ?? "",
    childOrder: typeof item.child_order === "number" ? item.child_order : null,
    subtasks: [],
    attachments,
    attachment: null
  };
}

function mapTodoistTasks(payload) {
  updateTodoistTimeZone(payload.user);
  const projects = payload.projects ?? [];
  const projectsById = new Map(projects.map(project => [project.id, {
    name: project.name,
    orderKey: typeof project.order_key === "string" ? project.order_key : null,
    childOrder: typeof project.child_order === "number" ? project.child_order : null,
    parentId: project.parent_id ?? null
  }]));
  const inboxProject = projects.find(project => project.name?.toLowerCase() === "inbox");
  const attachmentsByItem = noteImageAttachmentsByItem(payload.notes ?? []);
  const mapped = (payload.items ?? [])
    .filter(item => item && !item.is_deleted)
    .map(item => {
      const projectId = item.project_id ?? inboxProject?.id ?? null;
      const projectMeta = projectsById.get(projectId);
      return mapTodoistItem(item, projectId, projectMeta, projectMeta?.name, attachmentsByItem.get(item.id) ?? []);
    });
  return orderTaskTree(mapped);
}

async function loadRecentCompleted() {
  if (!state.liveTodoist) return;
  state.completedLoading = true;
  state.completedError = false;
  render();
  try {
    const response = await fetch("/api/todoist/completed", { cache: "no-store" });
    if (!response.ok) throw new Error("Completed tasks request failed");
    const payload = await response.json();
    if (!Array.isArray(payload?.items)) throw new Error("Invalid completed tasks response");
    state.recentCompleted = payload.items.filter(item => item && !item.is_deleted).map(item => {
      const dueDateKey = todoistDueDateKey(item.due, state.todoistTimeZone);
      const dueState = dueStateForDateKey(dueDateKey, Boolean(item.due?.is_recurring), new Date(), state.todoistTimeZone);
      return {
        id: item.id,
        title: item.content ?? "",
        projectId: item.project_id ?? null,
        project: state.projectsById.get(item.project_id)?.name ?? "Project",
        parentId: item.parent_id ?? null,
        due: dueState.due,
        dueDateKey,
        dueClass: dueState.dueClass,
        priority: item.priority ?? 1,
        completed: true,
        completedAt: item.completed_at ?? "",
        addedAt: item.added_at ?? null,
        pendingReopen: Boolean(item.keydo_reopen_pending),
        workspace: "Personal",
        description: item.description ?? "",
        subtasks: [],
        attachment: null
      };
    }).filter(item => item.id).sort((a, b) => Number(b.pendingReopen) - Number(a.pendingReopen) || b.completedAt.localeCompare(a.completedAt));
  } catch {
    state.completedError = true;
    state.recentCompleted = [];
  } finally {
    state.completedLoading = false;
    if (state.view === "completed") render();
    if (state.viewLanding) {
      state.viewLanding = false;
      window.scrollTo(0, 0);
      listScroll.scrollTop = 0;
      focusSelectedTask(false);
    }
  }
}

function reconcileFullTodoistTasks(payload) {
  const previousById = new Map(tasks.map(task => [task.id, task]));
  const sourceItems = new Map((payload.items ?? []).filter(item => item?.id).map(item => [item.id, item]));
  const mappedTasks = retainPendingCreates(mapTodoistTasks(payload), tasks);
  const retainedIds = new Set(mappedTasks.map(task => task.id));
  let discardedDrafts = 0;
  for (const previous of tasks) {
    if (!retainedIds.has(previous.id) && !previous.keydoCreatePromise && discardTaskEdits(previous)) discardedDrafts += 1;
  }
  if (discardedDrafts) showToast(`${discardedDrafts} task${discardedDrafts === 1 ? "" : "s"} deleted in Todoist · unsaved edits discarded`);
  const reconciled = mappedTasks.map(mapped => {
    const previous = previousById.get(mapped.id);
    if (!previous) return mapped;
    const localAttachment = previous.attachment?.data && !previous.attachment.commentId ? previous.attachment : null;
    const localUpdates = { ...(previous.keydoSendingUpdates || {}), ...(previous.keydoPendingUpdates || {}) };
    Object.assign(previous, retainOmittedTaskFields(mapped, previous, sourceItems.get(mapped.id) ?? {}), {
      attachments: mapped.attachments,
      attachment: localAttachment,
    });
    if (Object.hasOwn(localUpdates, "content")) previous.title = localUpdates.content;
    if (Object.hasOwn(localUpdates, "description")) previous.description = localUpdates.description;
    return previous;
  });
  // Retaining omitted ordering fields can change the correct order after
  // mapTodoistTasks sorted by the fields present in this snapshot.
  return orderTaskTree(reconciled);
}

function applyTodoistProjects(projects) {
  const viewedProjectId = state.view === "project" ? state.projectId : null;
  for (const project of projects ?? []) {
    if (!project || !project.id) continue;
    state.projectId = applyTodoistProjectDelta(state.projectsById, [], state.projectId, project);
    if (project.is_deleted) {
      if (state.inboxProjectId === project.id) state.inboxProjectId = null;
      continue;
    }
    if (project.name && project.name.toLowerCase() === "inbox" && state.inboxProjectId !== project.id) {
      state.inboxProjectId = project.id;
    }
  }
  const projectNames = new Map([...state.projectsById].map(([id, project]) => [id, project.name]));
  for (const task of tasks) {
    const name = projectNames.get(task.projectId);
    const project = state.projectsById.get(task.projectId);
    if (name) task.project = name;
    task.projectOrderKey = project?.orderKey ?? null;
    task.projectChildOrder = project?.childOrder ?? null;
    task.projectOrderParentId = project?.parentId ?? null;
  }
  if (viewedProjectId && !state.projectsById.has(viewedProjectId)) {
    leaveDeletedProject();
  } else if (state.view === "project") {
    state.projectId ??= state.inboxProjectId;
    state.project = state.projectsById.get(state.projectId)?.name ?? "Inbox";
  }
}

// D-017: the project being viewed was deleted (e.g. in Todoist). Open
// Today and say so; the caller renders.
function leaveDeletedProject() {
  state.view = "today";
  state.selectedId = null;
  state.selected.clear();
  state.bulkSelecting = false;
  resetSelectionRange(null);
  state.moveFromId = null;
  state.moveTargetId = null;
  state.query = "";
  searchInput.value = "";
  state.detailEditing = false;
  state.detailReturnId = null;
  persistLastView();
  showToast("Project deleted · showing Today");
}

function replaceTodoistSections(sections) {
  state.sectionOrders = new Map();
  state.sectionOrderKeys = new Map();
  applyTodoistSectionDeltas(state.sectionOrders, state.sectionOrderKeys, sections);
  refreshTaskSectionOrders();
}

function refreshTaskSectionOrders() {
  for (const task of tasks) {
    task.sectionOrder = state.sectionOrders.get(task.sectionId) ?? null;
    task.sectionOrderKey = state.sectionOrderKeys.get(task.sectionId) ?? null;
  }
}

function applyTodoistSections(sections) {
  applyTodoistSectionDeltas(state.sectionOrders, state.sectionOrderKeys, sections);
  refreshTaskSectionOrders();
}

function mergeTodoistDelta(payload, opts = {}) {
  const timeZoneChanged = updateTodoistTimeZone(payload.user);
  const deletedProjectIds = deletedTodoistProjectIds(state.projectsById, payload.projects);
  const deletedSectionIds = (payload.sections ?? [])
    .filter(section => section?.id && section.is_deleted)
    .map(section => section.id);
  const projectDeltas = payload.projects ?? [];
  const projectDeltaIds = new Set(projectDeltas.map(project => project?.id).filter(Boolean));
  applyTodoistProjects([
    ...projectDeltas,
    ...[...deletedProjectIds]
      .filter(projectId => !projectDeltaIds.has(projectId))
      .map(id => ({ id, is_deleted: true }))
  ]);
  applyTodoistSections(payload.sections);
  const projectNames = new Map([...state.projectsById].map(([id, project]) => [id, project.name]));
  const inboxProjectId = state.inboxProjectId;
  let discardedDrafts = 0;
  const itemDeltas = payload.items ?? [];
  const deletedRoots = [
    ...itemDeltas.filter(item => item?.id && item.is_deleted).map(item => item.id),
    ...taskRootsForDeletedProjects(tasks, deletedProjectIds, itemDeltas),
    ...taskRootsForDeletedSections(tasks, deletedSectionIds, itemDeltas, deletedProjectIds)
  ];
  const parentOverrides = taskParentOverridesForDelta(tasks, itemDeltas, inboxProjectId);
  const deletedTaskIds = taskDeletionClosure(tasks, deletedRoots, parentOverrides);
  const taskById = new Map(tasks.map(task => [task.id, task]));
  for (const item of itemDeltas) {
    if (!item || !item.id) continue;
    if (item.is_deleted || deletedTaskIds.has(item.id)) continue;
    const projectId = item.project_id ?? inboxProjectId ?? null;
    const mapped = mapTodoistItem(item, projectId, state.projectsById.get(projectId), projectNames.get(projectId));
    const previous = taskById.get(item.id);
    if (previous) {
      const localUpdates = { ...(previous.keydoSendingUpdates || {}), ...(previous.keydoPendingUpdates || {}) };
      Object.assign(previous, retainOmittedTaskFields(mapped, previous, item), {
        attachments: previous.attachments ?? [],
        attachment: previous.attachment?.data && !previous.attachment.commentId ? previous.attachment : null,
        subtasks: previous.subtasks ?? []
      });
      if (Object.hasOwn(localUpdates, "content")) previous.title = localUpdates.content;
      if (Object.hasOwn(localUpdates, "description")) previous.description = localUpdates.description;
    } else {
      tasks.push(mapped);
      taskById.set(mapped.id, mapped);
    }
  }
  if (deletedTaskIds.size) {
    for (const id of deletedTaskIds) {
      const deletedTask = taskById.get(id);
      if (deletedTask && discardTaskEdits(deletedTask)) discardedDrafts += 1;
      taskById.delete(id);
      state.selected.delete(id);
    }
    tasks = tasks.filter(task => !deletedTaskIds.has(task.id));
  }
  const noteDeltas = payload.notes ?? [];
  const notesNeedFullSync = taskNoteDeltasNeedFullSync(tasks, noteDeltas);
  applyTaskNoteDeltas(tasks, noteDeltas);
  tasks = orderTaskTree(tasks);
  reconcileSyncedTaskInteractions();
  if (!opts.preserveView) {
    state.selected.clear();
    resetSelectionRange(state.selectedId);
    state.detailEditing = false;
  }
  render();
  if (discardedDrafts) showToast(`${discardedDrafts} task${discardedDrafts === 1 ? "" : "s"} deleted in Todoist · unsaved edits discarded`);
  return notesNeedFullSync || timeZoneChanged;
}

function applyTodoistSyncPayload(payload, opts = {}) {
  if (payload.full_sync || !state.liveTodoist) {
    const viewedProjectId = state.liveTodoist && state.view === "project" ? state.projectId : null;
    const projectSnapshot = reconcileTodoistProjectSnapshot(state.projectsById, state.projectId, payload.projects ?? []);
    state.projectsById = projectSnapshot.projectsById;
    state.projectId = projectSnapshot.selectedProjectId;
    state.project = projectSnapshot.selectedProject;
    if (viewedProjectId && !state.projectsById.has(viewedProjectId)) leaveDeletedProject();
    replaceTodoistSections(payload.sections);
    state.inboxProjectId = (payload.projects ?? []).find(project => project.name?.toLowerCase() === "inbox")?.id ?? null;
    tasks = reconcileFullTodoistTasks(payload);
    state.liveTodoist = true;
    reconcileSyncedTaskInteractions();
    render();
    return false;
  } else {
    state.liveTodoist = true;
    return mergeTodoistDelta(payload, { preserveView: opts.preserveView });
  }
}

function reconcileSyncedTaskInteractions() {
  const selection = reconcileTaskSelection(tasks, state.selectedId, state.selected);
  const selectionPruned = selection.selectedIds.size !== state.selected.size;
  state.selectedId = selection.selectedId;
  state.selected = selection.selectedIds;
  if (selection.selectionChanged) state.detailEditing = false;
  if (selection.selectionChanged || selectionPruned) resetSelectionRange(selection.selectedId);
  const taskIds = new Set(tasks.map(task => task.id));
  if (state.moveFromId && (!taskIds.has(state.moveFromId) || (state.moveTargetId && !taskIds.has(state.moveTargetId)))) {
    const sourceId = state.moveFromId;
    const sourceStillExists = taskIds.has(sourceId);
    state.moveFromId = null;
    state.moveTargetId = null;
    state.detailEditing = false;
    if (sourceStillExists) state.selectedId = sourceId;
    resetSelectionRange(state.selectedId);
    showToast("Move cancelled · task changed in Todoist");
  }
  if (state.deleteTargetId && !taskIds.has(state.deleteTargetId)) {
    if (deleteBackdrop.classList.contains("visible")) {
      closeDeleteConfirmation();
      showToast("Delete cancelled · task was removed in Todoist");
    } else state.deleteTargetId = null;
  }
}

function readStoredSyncToken() {
  try { return sessionStorage.getItem("keydo.syncToken"); } catch { return null; }
}

function writeStoredSyncToken(token) {
  if (!token) return;
  try { sessionStorage.setItem("keydo.syncToken", token); } catch {}
}

async function refreshOrMarkUncertain(options = {}) {
  const refreshed = await refreshFromSync(options);
  if (!refreshed) state.orderSyncUncertain = true;
  return refreshed;
}

async function flushPendingTaskEdits(targetTasks) {
  const saved = await Promise.all(targetTasks.map(async item => {
    window.clearTimeout(item.keydoSaveTimer);
    return flushTaskUpdates(item, false, { lockHeld: true });
  }));
  return saved.every(Boolean);
}

async function runWithOrderLockToken(token, readOnly, operation) {
  const previousToken = state.orderLockToken;
  const previousReadOnly = state.orderLockReadOnly;
  state.orderLockToken = token;
  state.orderLockReadOnly = readOnly;
  try {
    return await operation();
  } finally {
    state.orderLockToken = previousToken;
    state.orderLockReadOnly = previousReadOnly;
  }
}

async function refreshFromSync(options = {}) {
  const runSync = () => syncCoordinator.withSync(async () => {
    const releaseActions = options.background ? taskActionGate.pauseIfIdle() : taskActionGate.pause();
    if (!releaseActions) return { performed: false, success: false };
    try {
      return { performed: true, success: await performRefreshFromSync(options) };
    } finally {
      releaseActions();
    }
  }, { skipIfBusy: options.background === true });
  const result = options.lockHeld && state.orderLockToken && !state.orderLockReadOnly
    ? await runSync()
    : await withTaskOrderLock(runSync, { silent: options.background === true, readOnly: true });
  if (!result || result.skipped || !result.value.performed) return false;
  if (isPerformedSyncFailure(result)) state.orderSyncUncertain = true;
  return result.value.success;
}

function todoistFetch(input, init = {}, requiresOrderLock = false) {
  const headers = new Headers(init.headers);
  if (requiresOrderLock && state.orderLockToken) headers.set("X-Keydo-Order-Lock", state.orderLockToken);
  return fetch(input, { ...init, headers });
}

async function withLockedTodoistWrite(operation, { silent = false, lockHeld = false } = {}) {
  // Only callers already running inside withTaskOrderLock may reuse the
  // active write token. Concurrent saves in the same window must wait for
  // their own lease instead of borrowing a token that can expire mid-write.
  if (lockHeld && state.orderLockToken && !state.orderLockReadOnly) return await operation();
  const result = await withTaskOrderLock(operation, { silent });
  if (result === null) throw new OrderLockUnavailableError();
  return result;
}

function refreshWhenConnectedAndVisible() {
  if (refreshTaskDueStates(tasks, new Date(), state.todoistTimeZone)) render();
  const action = backgroundSyncAction({
    configured: state.todoistConfigured,
    liveTodoist: state.liveTodoist,
    online: navigator.onLine,
    visible: document.visibilityState === "visible"
  });
  if (action === "initialize") void loadRuntimeState();
  else if (action === "refresh") void runBackgroundRefresh();
}

function startBackgroundSync() {
  if (backgroundSyncTimer !== null) return;
  backgroundSyncTimer = window.setInterval(refreshWhenConnectedAndVisible, 60_000);
  window.addEventListener("online", refreshWhenConnectedAndVisible);
  document.addEventListener("visibilitychange", refreshWhenConnectedAndVisible);
}

function stopBackgroundSync() {
  if (backgroundSyncTimer === null) return;
  window.clearInterval(backgroundSyncTimer);
  backgroundSyncTimer = null;
  window.removeEventListener("online", refreshWhenConnectedAndVisible);
  document.removeEventListener("visibilitychange", refreshWhenConnectedAndVisible);
}

async function performRefreshFromSync(options = {}) {
  // Reconcile with Todoist after local writes: hydrates server-assigned
  // fields (child_order, ids) and converges any outside changes. Never
  // throws; optimistic state stands when the refresh fails.
  if (!state.liveTodoist) return false;
  try {
    const storedSyncToken = readStoredSyncToken();
    const response = await todoistFetch("/api/todoist/sync", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ syncToken: options.full ? "*" : storedSyncToken ?? "*", resourceTypes: ["projects", "sections", "items", "labels", "notes", "user"] })
    }, true);
    if (!response.ok) {
      const failure = await response.json().catch(() => null);
      if (!options.full && response.status === 502 && failure?.status === 400) {
        return await performRefreshFromSync({ ...options, full: true });
      }
      setConnectionStatus("Sync unavailable", "error");
      return false;
    }
    const payload = await response.json();
    if (!Array.isArray(payload.items) || !hasSyncToken(payload)) {
      setConnectionStatus("Sync unavailable", "error");
      return false;
    }
    const notesNeedFullSync = applyTodoistSyncPayload(payload, { preserveView: true });
    if (notesNeedFullSync && !options.full) {
      // Do not advance past a delta that requires a full rebuild until
      // that rebuild succeeds; otherwise a failed snapshot would lose the
      // note or timezone change that made it necessary.
      return await performRefreshFromSync({ ...options, full: true });
    }
    writeStoredSyncToken(payload.sync_token);
    if (requiresSyncCatchup(payload)) {
      const catchupCount = options.fullSyncCatchups ?? 0;
      if (catchupCount >= 2) return false;
      const caughtUp = await performRefreshFromSync({ ...options, full: false, fullSyncCatchups: catchupCount + 1 });
      if (!caughtUp) return false;
    }
    // A successful incremental read from the last stored cursor also
    // reconciles any writes whose earlier post-mutation refresh failed.
    // Full snapshots reach here only after their incremental catch-up.
    state.orderSyncUncertain = false;
    setConnectionStatus("Synced · Todoist");
    return true;
  } catch {
    setConnectionStatus("Sync unavailable", "error");
    return false;
  }
}

async function ensureTaskOrderKnown(action = "the next move", { lockHeld = false } = {}) {
  if (!state.liveTodoist) return true;
  showToast(`Refreshing Todoist order before ${action}…`);
  if (await refreshFromSync({ full: state.orderSyncUncertain, lockHeld })) return true;
  showToast(`Task order is uncertain · sync before ${action}`);
  return false;
}

async function persistTaskMutation(task, action, payload = {}, { lockHeld = false } = {}) {
  if (!state.liveTodoist) return;
  if (task.keydoCreatePromise) await task.keydoCreatePromise;
  const taskId = task.id;
  const previous = taskMutationQueues.get(taskId) ?? Promise.resolve();
  const runMutation = async () => {
    if (task.keydoDeleted) throw new Error("Todoist task was deleted");
    const syncToken = readOrderSyncToken(action, readStoredSyncToken);
    const response = await todoistFetch(`/api/todoist/tasks/${encodeURIComponent(taskId)}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action, ...(action === "update" ? { updates: payload } : {}), ...(action === "move" ? payload : {}), ...(action === "reschedule" ? payload : {}), ...(action === "reorder" ? { ...payload, sync_token: syncToken } : {}) })
    }, true);
    if (!response.ok) {
      const error = new Error("Todoist task mutation failed");
      if (action === "complete" || action === "reopen") {
        const payload = await response.clone().json().catch(() => null);
        error.recoveryPending = Boolean(payload?.recovery_pending);
        if (typeof payload?.error === "string") error.message = payload.error;
      }
      if (action === "reorder") {
        const payload = await response.clone().json().catch(() => null);
        error.rateLimited = isTodoistRateLimited(response.status, payload);
        error.retryAfterSeconds = todoistRetryAfterSeconds(payload);
      }
      throw error;
    }
    let mutationResult;
    if (action === "reorder") {
      mutationResult = await response.json();
      // Sync command responses document command status, but do not promise
      // resource arrays. Keep the read cursor unchanged so the subsequent
      // read sync includes the order write and any concurrent changes.
    }
    return mutationResult;
  };
  const request = previous.catch(() => {}).then(() => withLockedTodoistWrite(() =>
    action === "reorder"
      ? syncCoordinator.withSerializedMutation(runMutation)
      : syncCoordinator.withMutation(runMutation)
  , { lockHeld }));
  taskMutationQueues.set(taskId, request);
  try {
    return await request;
  } finally {
    if (taskMutationQueues.get(taskId) === request) taskMutationQueues.delete(taskId);
  }
}

async function persistTaskOrderKeys(updates) {
  if (!state.liveTodoist) return;
  return syncCoordinator.withSerializedMutation(async () => {
    const syncToken = readOrderSyncToken("reorder", readStoredSyncToken);
    const response = await todoistFetch("/api/todoist/task-order", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ updates: updates.map(({ id, orderKey }) => ({ id, order_key: orderKey })), sync_token: syncToken })
    }, true);
    if (!response.ok) {
      const payload = await response.clone().json().catch(() => null);
      const error = new Error("Todoist task ordering failed");
      error.rateLimited = isTodoistRateLimited(response.status, payload);
      error.retryAfterSeconds = todoistRetryAfterSeconds(payload);
      throw error;
    }
    return response.json();
  });
}

async function flushTaskUpdatesWithLock(task, automaticRetry = false) {
  if (!state.liveTodoist) return true;
  if (task.keydoSavePromise) return task.keydoSavePromise;
  let failedBatch = null;
  const savePromise = (async () => {
    try {
      while (Object.keys(task.keydoPendingUpdates || {}).length) {
        if (task.keydoDeleted) return true;
        const pending = task.keydoPendingUpdates;
        task.keydoPendingUpdates = {};
        failedBatch = pending;
        task.keydoSendingUpdates = pending;
        await persistTaskMutation(task, "update", pending, { lockHeld: true });
        if (task.keydoDeleted) return true;
        task.keydoSendingUpdates = null;
        failedBatch = null;
        task.keydoUpdateAutoRetryCount = 0;
        setConnectionStatus("Synced · Todoist");
      }
      return true;
    } catch {
      if (task.keydoDeleted) return true;
      task.keydoSendingUpdates = null;
      task.keydoPendingUpdates = { ...(failedBatch || {}), ...(task.keydoPendingUpdates || {}) };
      if (automaticRetry) task.keydoUpdateAutoRetryCount = (task.keydoUpdateAutoRetryCount ?? 0) + 1;
      setConnectionStatus("Sync error", "error");
      return false;
    }
  })();
  task.keydoSavePromise = savePromise;
  const saved = await savePromise;
  task.keydoSavePromise = null;
  if (saved && Object.keys(task.keydoPendingUpdates || {}).length) {
    task.keydoSaveTimer = window.setTimeout(() => flushTaskUpdates(task), 0);
  }
  return saved;
}

async function flushTaskUpdates(task, automaticRetry = false, { lockHeld = false } = {}) {
  if (!state.liveTodoist) return true;
  if (lockHeld) return flushTaskUpdatesWithLock(task, automaticRetry);
  const saved = await withTaskOrderLock(() => flushTaskUpdatesWithLock(task, automaticRetry), { silent: automaticRetry });
  return saved === true;
}

function queueTaskUpdate(task, updates) {
  clearUndo();
  if (!state.liveTodoist) return;
  task.keydoPendingUpdates = { ...(task.keydoPendingUpdates || {}), ...updates };
  task.keydoUpdateAutoRetryCount = 0;
  window.clearTimeout(task.keydoSaveTimer);
  task.keydoSaveTimer = window.setTimeout(() => flushTaskUpdates(task), 500);
}

function setConnectionStatus(label, status = "") {
  const element = document.getElementById("sync-state");
  element.lastElementChild.textContent = label;
  element.classList.toggle("demo", status === "demo");
  element.classList.toggle("error", status === "error");
}

async function loadRuntimeState() {
  if (state.runtimeStateLoading) return;
  state.runtimeStateLoading = true;
  try {
    const configResponse = await fetch("/api/config");
    if (!configResponse.ok) throw new Error("Configuration request failed");
    const config = await configResponse.json();
    state.todoistConfigured = Boolean(config.todoist?.configured);
    if (!config.todoist?.configured) {
      stopBackgroundSync();
      setConnectionStatus("Demo data", "demo");
      return;
    }

    // Start retry triggers before initial synchronization so a transient
    // boot failure can recover on an interval, reconnect, or return.
    startBackgroundSync();
    setConnectionStatus("Syncing…");
    // Boot with a full sync: an incremental delta cannot rebuild the
    // in-memory list from the demo placeholders, and replacing the list
    // with a delta wipes every task (incremental items is [] when nothing
    // changed). The fresh token is stored for later incremental use.
    const payload = await withCrossTabOrderLock(token => runWithOrderLockToken(token, true, async () => {
      const syncResponse = await todoistFetch("/api/todoist/sync", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ syncToken: "*", resourceTypes: ["projects", "sections", "items", "labels", "notes", "user"] })
      }, true);
      if (!syncResponse.ok) throw new Error("Sync request failed");
      const payload = await syncResponse.json();
      if (!Array.isArray(payload.items) || !hasSyncToken(payload)) throw new Error("Sync response is missing its items resource or sync token");
      if (payload.full_sync || !state.liveTodoist) {
        const projectSnapshot = reconcileTodoistProjectSnapshot(state.projectsById, state.projectId, payload.projects ?? []);
        state.projectsById = projectSnapshot.projectsById;
        state.projectId = projectSnapshot.selectedProjectId;
        state.project = projectSnapshot.selectedProject;
        replaceTodoistSections(payload.sections);
        state.inboxProjectId = (payload.projects ?? []).find(project => project.name?.toLowerCase() === "inbox")?.id ?? null;
        tasks = mapTodoistTasks(payload);
        state.liveTodoist = true;
        state.selectedId = tasks[0]?.id ?? null;
        state.selected.clear();
        resetSelectionRange(state.selectedId);
        state.detailEditing = false;
        render();
      } else {
        state.liveTodoist = true;
        mergeTodoistDelta(payload);
      }
      writeStoredSyncToken(payload.sync_token);
      return payload;
    }));
    if (requiresSyncCatchup(payload) && !await refreshOrMarkUncertain()) {
      throw new Error("Initial Todoist sync could not catch up from its full snapshot");
    }
    setConnectionStatus("Synced · Todoist");
  } catch {
    setConnectionStatus("Sync unavailable", "error");
    // If config lookup itself failed, retry that lookup on the next
    // trigger. A confirmed unconfigured state disables the scheduler.
    if (state.todoistConfigured !== false) startBackgroundSync();
  } finally {
    state.runtimeStateLoading = false;
    // Live boot that failed to sync keeps the restore pending for retry.
    if (state.todoistConfigured === false || state.liveTodoist) restoreStoredView();
    state.booting = false;
    bootOverlay.hidden = true;
  }
}

function hasChildren(taskId) {
  return tasks.some(task => task.parentId === taskId);
}

// The tasks that belong to the current view, as opposed to subtasks shown only because their parent does.
let lastViewMatchIds = null;
function visibleTasks() {
  refreshTaskDueStates(tasks, new Date(), state.todoistTimeZone);
  const query = state.query.trim().toLowerCase();
  lastViewMatchIds = null;
  if (state.view === "completed") {
    const completed = state.liveTodoist ? state.recentCompleted : tasks.filter(task => task.completed);
    const sort = currentSort();
    return sortVisibleTasks(filterTasksByWorkspaceAndQuery(completed, state.workspace, query), sort.key, sort.reverse);
  }
  const workspaceTasks = filterTasksByWorkspaceAndQuery(tasks, state.workspace, query);
  if (query) return workspaceTasks;
  const matching = workspaceTasks.filter(task =>
    state.view === "today" ? (task.due === "Today" || task.dueClass === "overdue") && !task.completed
      : state.view === "inbox" ? isTaskInProject(task, state.inboxProjectId, "Inbox") && !task.completed
      : state.view === "upcoming" ? task.due !== "Today" && task.due !== "No date" && task.dueClass !== "overdue" && !task.completed
      : state.view === "priority" ? task.priority >= 3 && !task.completed
      : state.view === "project" ? isTaskInProject(task, state.projectId, state.project) && !task.completed
      : true
  );
  lastViewMatchIds = new Set(matching.map(task => task.id));
  const withChildren = ["today", "upcoming", "priority"].includes(state.view)
    ? includeTaskDescendants(workspaceTasks, matching)
    : matching;
  let filtered = projectVisibleTree(withChildren, state.collapsed, tasks);
  if (state.view === "today" || state.view === "upcoming") {
    filtered = orderTasksByDayOrder(filtered);
  }
  const sort = currentSort();
  const sorted = sortVisibleTasks(filtered, sort.key, sort.reverse);
  return state.view === "today" && sort.key === "default" ? overdueFirst(sorted, sort.reverse) : sorted;
}

function priorityLabel(priority) {
  return priority === 4 ? "P1 · Urgent" : priority === 3 ? "P2 · High" : priority === 2 ? "P3 · Medium" : "P4 · Low";
}

function showToast(message, { undo = true } = {}) {
  toast.textContent = message;
  // Undo is offered on every message while a change can still be taken back,
  // except a message about some other change.
  const undoable = undo && Boolean(pendingUndo);
  if (undoable) document.getElementById("toast-undo-label").textContent = `Undo ${pendingUndo.what}`;
  document.getElementById("toast-undo").hidden = !undoable;
  toastBox.classList.add("visible");
  window.clearTimeout(showToast.timer);
  showToast.timer = window.setTimeout(() => toastBox.classList.remove("visible"), undoable ? UNDO_MS : 2600);
}

function renderTaskList() {
  const filtered = visibleTasks();
  const matchIds = lastViewMatchIds;
  const belonging = matchIds ? matchIds.size : filtered.length;
  const visibleIds = new Set(filtered.map(task => task.id));
  if (state.selected.size) {
    let selectionPruned = false;
    for (const id of [...state.selected]) {
      if (!visibleIds.has(id)) {
        state.selected.delete(id);
        selectionPruned = true;
      }
    }
    if (selectionPruned) {
      if (!state.selected.size) state.bulkSelecting = false;
      if (state.selectionAnchorId && !visibleIds.has(state.selectionAnchorId)) resetSelectionRange(state.selectedId);
    }
  }
  const listTasks = state.view === "completed" ? filtered : tasks;
  const parentById = new Map(listTasks.map(task => [task.id, task]));
  const parentIdsWithChildren = taskParentIdsWithChildren(listTasks);
  // D-017: a selected task that leaves this list hands the cursor to the
  // task that took its place. A different list (view, project, search)
  // starts at the top.
  const placeKey = [state.workspace, state.view, state.projectId ?? "", state.project ?? "", state.query].join("\u0000");
  const filteredIds = filtered.map(task => task.id);
  if (!filtered.some(task => task.id === state.selectedId) && !(state.detailEditing && tasks.some(task => task.id === state.selectedId))) {
    const removedId = state.selectedId;
    state.selectedId = state.place?.key === placeKey
      ? selectionAfterRemoval(state.place.ids, removedId, filteredIds)
      : filteredIds[0] ?? null;
    state.placeReplacement = removedId && state.selectedId ? { from: removedId, to: state.selectedId } : null;
    state.detailEditing = false;
    state.detailReturnId = null;
    resetSelectionRange(state.selectedId);
  }
  if (filteredIds.includes(state.selectedId)) state.place = { key: placeKey, ids: filteredIds };
  const query = state.query.trim();
  const celebrate = allClearPending;
  allClearPending = false;
  const doneCount = doneTodayIds().length;
  const allClear = state.view === "today" && !query;
  const emptyState = state.view === "completed" && state.completedLoading
    ? `<div class="empty-state"><strong>Loading completed tasks…</strong></div>`
    : state.view === "completed" && state.completedError
    ? `<div class="empty-state"><strong>Completed tasks unavailable</strong><span>Try opening Completed again.</span></div>`
    : state.liveTodoist && state.workspace !== "Personal"
    ? `<div class="empty-state"><strong>Work workspace unavailable</strong><span>Live Todoist tasks are not classified by workspace yet. Switch to Personal to view and capture synced tasks.</span></div>`
    : state.view === "completed"
    ? `<div class="empty-state"><strong>No recent completed tasks</strong><span>Up to 100 tasks completed in the last 30 days appear here.</span></div>`
    : allClear
    ? `<div class="empty-state"><div class="all-clear-mark"></div><strong>All clear for today</strong><span>${doneCount ? `${doneCount} done today. ` : ""}Press ${keycap("2")} to look ahead, or ${keycap("N")} to add something.</span></div>`
    : `<div class="empty-state"><strong>${query ? "No matching tasks" : "No tasks here"}</strong><span>${query ? `Create “${escapeHtml(query)}” as a new task, or change your search.` : `Press ${keycap("N")} to add one, or ${keycap("G")} to go somewhere else.`}</span>${query ? `<button class="quiet-button" data-create-search type="button">Create this task ${keycap("N")}</button>` : ""}</div>`;

  const childCounts = new Map();
  for (const task of listTasks) {
    if (task.parentId) childCounts.set(task.parentId, (childCounts.get(task.parentId) ?? 0) + 1);
  }
  const depths = filtered.map(task => taskDepth(task, parentById, visibleIds));
  const groups = [];
  const groupSizes = new Map();
  let group = null;
  filtered.forEach((task, index) => {
    if (depths[index] === 0) group = taskGroup(task);
    groups[index] = group;
    // Headings count the tasks that belong to the view, to agree with the summary above the list and the sidebar.
    if (group && (matchIds ? matchIds.has(task.id) : depths[index] === 0)) groupSizes.set(group.key, (groupSizes.get(group.key) ?? 0) + 1);
  });
  const showProject = state.view !== "project" && state.view !== "inbox";
  let headingKey = null;
  const rowsHtml = filtered.map((task, index) => {
    const selected = task.id === state.selectedId;
    const bulkSelected = state.selected.has(task.id);
    const depth = depths[index];
    const collapsed = state.collapsed.has(task.id);
    const rowGroup = groups[index];
    const heading = depth === 0 && rowGroup && rowGroup.key !== headingKey
      ? `<div class="group-head ${rowGroup.warn ? "warn" : ""}"><span>${escapeHtml(rowGroup.label)}</span><span class="n">${groupSizes.get(rowGroup.key)}</span></div>`
      : "";
    if (depth === 0) headingKey = rowGroup?.key ?? null;
    const subtaskCount = childCounts.get(task.id) ?? task.subtasks?.length ?? 0;
    const hasDate = Boolean(task.due) && task.due !== "No date";
    const meta = [
      task.description?.trim() ? icon("note") : "",
      taskImages(task).length ? icon("image") : "",
      subtaskCount ? `<span class="task-count" title="${subtaskCount} subtask${subtaskCount === 1 ? "" : "s"}">${icon("tree")}${subtaskCount}</span>` : "",
      showProject ? `<span class="task-project"><span class="dot" style="color:${projectColor(task.project, task.projectId)}"></span><span>${escapeHtml(task.project)}</span></span>` : "",
      `<span class="task-due ${escapeAttr(task.dueClass ?? "")} ${task.due === "Today" ? "today" : ""}"${hasDate ? ` aria-label="${task.dueClass === "overdue" ? "Overdue: " : ""}${escapeAttr(task.due)}"` : ""}>${hasDate ? escapeHtml(task.due) : ""}</span>`
    ].join("");
    return `${heading}<article class="task-row depth-${depth} ${selected ? "selected" : ""} ${task.completed && !task.pendingReopen ? "completed" : ""} ${bulkSelected ? "bulk-selected" : ""} ${task.id === state.moveTargetId ? "move-target" : ""} ${task.id === state.moveFromId ? "move-source" : ""}" style="--task-depth: ${depth}" role="listitem" aria-current="${selected}" data-task-id="${escapeAttr(task.id)}" data-index="${index}" tabindex="${selected ? 0 : -1}">
      ${parentIdsWithChildren.has(task.id) ? `<button class="tree-toggle" type="button" tabindex="-1" data-collapse="${escapeAttr(task.id)}" aria-label="${collapsed ? "Expand" : "Collapse"} subtasks of ${escapeAttr(task.title)}" aria-expanded="${!collapsed}">${icon("chev")}</button>` : `<span class="tree-toggle" aria-hidden="true"></span>`}
      <button class="select-box" type="button" tabindex="-1" aria-label="Select ${escapeAttr(task.title)}" aria-pressed="${bulkSelected}" data-select="${escapeAttr(task.id)}">${icon("check")}</button>
      <button class="complete-button p${task.priority} ${pulseIds.has(task.id) ? "pulse" : ""}" type="button" tabindex="-1" title="${priorityLabel(task.priority)}" aria-label="${task.pendingReopen ? "Retry reopening subtasks of" : task.completed ? "Reopen" : "Complete"} ${escapeAttr(task.title)} · ${priorityLabel(task.priority)}" data-complete="${escapeAttr(task.id)}">${icon("check")}</button>
      <div class="task-main"><div class="task-title" title="${escapeAttr(task.title)}">${escapeHtml(task.title)}</div>${task.pendingReopen ? `<span class="retry-note">Retry reopening unfinished subtasks</span>` : ""}</div>
      <div class="task-meta">${meta}</div>
    </article>`;
  }).join("");

  // Remember where each row was, so the change can be played back.
  const previousSelectedId = taskList.querySelector(".task-row.selected")?.dataset.taskId ?? null;
  const before = prefersReducedMotion ? null : new Map();
  if (before && lastPlaceKey === placeKey) {
    for (const row of taskList.querySelectorAll(".task-row")) before.set(row.dataset.taskId, { top: row.offsetTop, row });
  }
  taskList.innerHTML = filtered.length ? rowsHtml : emptyState;
  lastPlaceKey = placeKey;
  pulseIds.clear();
  animateListChange(before, previousSelectedId);
  if (!filtered.length && allClear && celebrate && !prefersReducedMotion) {
    window.setTimeout(() => { burst(taskList.querySelector(".all-clear-mark"), 26, 96); playSound("clear"); }, 180);
  }

  const selecting = state.bulkSelecting || state.selected.size > 0;
  taskList.classList.toggle("bulk-selecting", selecting);
  document.getElementById("bulk-button").disabled = filtered.length === 0 && !selecting;
  document.getElementById("bulk-button").textContent = selecting ? "Cancel selection" : "Select tasks";
  document.getElementById("bulk-button").setAttribute("aria-pressed", String(selecting));
  document.getElementById("bulk-count").textContent = `${state.selected.size} selected`;
  bulkBar.classList.toggle("visible", state.selected.size > 0);
  document.body.classList.toggle("bulk-actions-visible", state.selected.size > 0);
  const selectedProject = state.projectsById.get(state.projectId);
  const duplicateProjectName = selectedProject && [...state.projectsById.values()].some(project => project.id !== selectedProject.id && project.name === selectedProject.name);
  const viewTitle = state.view === "project"
    ? duplicateProjectName ? `${selectedProject.name} · ${selectedProject.id}` : state.project
    : state.view.charAt(0).toUpperCase() + state.view.slice(1);
  // A search looks through every task, so it does not carry the view's name or its counts.
  const searching = Boolean(query) && state.view !== "completed";
  document.getElementById("view-title").textContent = searching ? "Search" : viewTitle;
  document.title = `${query ? "Search" : viewTitle}${belonging ? ` · ${belonging}` : ""} — Keydo`;
  const today = new Date();
  const date = document.getElementById("view-eyebrow");
  date.textContent = today.toLocaleDateString(undefined, { weekday: "long", month: "long", day: "numeric", year: "numeric" });
  date.setAttribute("datetime", [today.getFullYear(), String(today.getMonth() + 1).padStart(2, "0"), String(today.getDate()).padStart(2, "0")].join("-"));
  const taskLabel = belonging === 1 ? "task" : "tasks";
  const summary = searching
    ? [[filtered.length, filtered.length === 1 ? "result in all tasks" : "results in all tasks"]]
    : state.view === "today"
    ? [[belonging, taskLabel], [filtered.filter(task => task.priority >= 3 && !task.completed).length, "high priority"], [filtered.filter(task => task.dueClass === "overdue" && !task.completed).length, "overdue"]]
    : [[belonging, state.view === "completed" ? "recently completed" : taskLabel]];
  document.getElementById("view-subtitle").innerHTML = summary.map(([count, label]) => `<span class="summary-metric ${label === "overdue" && count ? "warn" : ""}"><strong>${count}</strong><span>${label}</span></span>`).join("")
    + (searching ? `<span class="summary-hint">${keycap("Esc")} to clear</span>` : state.view === "completed" ? `<span class="summary-hint">${keycap("Space")} to reopen</span>` : "");
  const sortButton = document.getElementById("view-sort");
  document.getElementById("view-sort-label").textContent = isCustomSort() ? `Sort: ${sortDescription()}` : "Sort";
  sortButton.classList.toggle("sorted", isCustomSort());
  sortButton.title = `Sort this view · ${sortDescription()}`;
  renderSidebar();
  document.querySelectorAll(".nav-item").forEach(button => {
    const isProjectButton = Boolean(button.dataset.project);
    const viewActive = !searching && button.dataset.view === state.view && !isProjectButton;
    const projectActive = searching ? false : button.dataset.projectId ? button.dataset.projectId === state.projectId && state.view === "project" : button.dataset.project === state.project && state.view === "project";
    button.classList.toggle("active", viewActive || projectActive);
    if (button.dataset.view) button.setAttribute("aria-current", viewActive ? "page" : "false");
  });
}

function fitNotesEditor() {
  if (!state.detailEditing) return;
  const editor = document.getElementById("description-editor");
  editor.style.height = "auto";
  editor.style.height = `${Math.min(480, Math.max(160, editor.scrollHeight + 2))}px`;
}

function updateNotesPresentation() {
  const task = currentTask();
  if (!task) return;
  const richDescription = /(\*\*|__|`|^[-*] |^#+ |^(?:---+|___+)$|(?:^|[^!])\[[^\]]+\]\()/m.test(task.description);
  const showPreview = state.notesPreviewOverride ?? richDescription;
  document.getElementById("notes-preview").hidden = !showPreview;
  const toggle = document.getElementById("toggle-notes-width");
  toggle.textContent = showPreview ? "Hide preview" : "Show preview";
  toggle.setAttribute("aria-expanded", String(showPreview));
  document.getElementById("preview-mode").textContent = richDescription ? "Rendered live" : "Plain text";
  fitNotesEditor();
}

function renderDetail() {
  // With Todoist connected, the Completed view's rows are not among the open tasks. Show them to read.
  const active = currentTask();
  const task = active ?? (state.view === "completed" ? state.recentCompleted.find(item => item.id === state.selectedId) ?? null : null);
  detailContent.classList.toggle("read-only", Boolean(task) && !active);
  document.getElementById("open-hint").innerHTML = state.view === "completed" ? `${keycap("Space")} to reopen` : `${keycap("Enter")} to work on it`;
  workspaceGrid.classList.toggle("detail-open", Boolean(task && state.detailEditing));
  if (!task) {
    state.detailEditing = false;
    detailPane.classList.remove("editing");
    detailEmpty.hidden = false;
    detailContent.hidden = true;
    return;
  }
  detailEmpty.hidden = true;
  detailContent.hidden = false;
  detailPane.classList.toggle("editing", state.detailEditing);
  if (state.detailPresentationId !== task.id) {
    state.detailPresentationId = task.id;
    state.notesPreviewOverride = null;
    detailPane.scrollTop = 0;
  }
  const description = task.description ?? "";
  const parent = task.parentId ? tasks.find(item => item.id === task.parentId) : null;
  document.getElementById("detail-label").textContent = parent ? `${task.project} › ${parent.title}` : task.project;
  document.getElementById("detail-dot").style.color = projectColor(task.project, task.projectId);
  const title = document.getElementById("detail-title");
  title.textContent = task.title;
  title.classList.toggle("completed", Boolean(task.completed));
  document.getElementById("detail-title-input").value = task.title;
  const notes = document.getElementById("detail-notes-read");
  notes.innerHTML = description.trim() ? renderMarkdown(description) : "No notes yet.";
  notes.classList.toggle("none", !description.trim());
  document.getElementById("description-preview").innerHTML = renderMarkdown(description);
  document.getElementById("description-editor").value = description;
  const hasDate = Boolean(task.due) && task.due !== "No date";
  document.getElementById("detail-due-text").textContent = hasDate ? task.due : "No date";
  document.getElementById("detail-due-value").className = `prop-value ${task.dueClass === "overdue" && !task.completed ? "overdue" : ""} ${hasDate ? "" : "none"}`;
  document.getElementById("detail-due-date").value = task.dueDateKey ?? "";
  document.getElementById("detail-priority-text").textContent = `Priority ${5 - task.priority}`;
  document.getElementById("detail-priority-value").className = `prop-value p${task.priority}`;
  document.getElementById("detail-project-name").textContent = task.project;
  document.getElementById("detail-project-dot").style.color = projectColor(task.project, task.projectId);
  updateNotesPresentation();
  const completeButton = document.getElementById("complete-detail");
  completeButton.className = `complete-button large p${task.priority} ${task.completed ? "done" : ""}`;
  completeButton.title = task.completed ? "Reopen task" : "Complete task";
  completeButton.setAttribute("aria-label", completeButton.title);
  document.getElementById("detail-status").textContent = `${task.completed ? "Completed" : "Open"}${task.recurring ? " · repeats" : ""}`;

  const images = taskImages(task);
  // D-006: screenshots sit above the notes, and only take room when there are any.
  document.getElementById("attachment-section").hidden = !images.length;
  document.getElementById("attachment-count").textContent = images.length > 1 ? String(images.length) : "";
  document.getElementById("preview-media").innerHTML = images.map(image => {
    const src = attachmentSrcFor(image);
    const key = image.commentId || "local";
    return `<div class="attachment-card"><div class="attachment-thumb">${src ? `<img src="${escapeAttr(src)}" alt="Pasted screenshot">` : "Image unavailable"}</div><div class="attachment-foot"><div class="attachment-copy"><div class="attachment-name">${escapeHtml(image.name)}</div><div class="attachment-meta">${escapeHtml(image.type)} · ${image.commentId ? "synced to Todoist" : "stored locally"}</div></div><button class="attachment-view" type="button" tabindex="-1" data-view-attachment="${escapeAttr(key)}">View larger</button><button class="attachment-view" type="button" tabindex="-1" data-remove-attachment="${escapeAttr(key)}">Remove</button></div></div>`;
  }).join("");

  const childTasks = tasks.filter(item => item.parentId === task.id);
  const subtasks = childTasks.length ? childTasks : task.subtasks || [];
  const finished = subtasks.filter(item => item.completed).length;
  document.getElementById("subtask-count").textContent = subtasks.length ? `${finished} of ${subtasks.length}` : "";
  const progress = document.getElementById("subtask-progress");
  progress.hidden = !subtasks.length;
  progress.firstElementChild.style.width = subtasks.length ? `${(finished / subtasks.length) * 100}%` : "0";
  document.getElementById("subtask-list").innerHTML = subtasks.map(item => item.id
    ? `<button class="subtask ${item.completed ? "done" : ""}" type="button" data-subtask="${escapeAttr(item.id)}" tabindex="-1"><span class="complete-button p${item.priority ?? 1}" data-complete-subtask="${escapeAttr(item.id)}" title="${item.completed ? "Reopen" : "Complete"}">${icon("check")}</span><span class="t">${escapeHtml(item.title)}</span>${item.due && item.due !== "No date" && !item.completed ? `<span class="due">${escapeHtml(item.due)}</span>` : ""}</button>`
    : `<div class="subtask ${item.completed ? "done" : ""}"><span class="bullet" aria-hidden="true">•</span><span class="t">${escapeHtml(item.title)}</span></div>`).join("");
  document.getElementById("subtask-create-input").tabIndex = state.detailEditing && active ? 0 : -1;
}

function render() {
  // Re-rendering replaces the rows, which drops focus to the page. Keep
  // it on the selected row when it was in the list, but never take it
  // from an input, the details pane or a dialog.
  const active = document.activeElement;
  const listHadFocus = active === document.body || Boolean(active?.closest?.(".task-row"));
  renderTaskList();
  renderDetail();
  renderKeyBar();
  if (listHadFocus && !state.detailEditing && !state.captureOpen && document.activeElement !== queryTaskRow(state.selectedId)) {
    queryTaskRow(state.selectedId)?.focus({ preventScroll: true });
  }
}

// After a failed change is reverted, put the cursor back on the task only
// if it is still where the place rule moved it; never undo the user's own
// navigation.
function reclaimSelection(taskId) {
  const replacement = state.placeReplacement;
  if (!replacement || replacement.from !== taskId || replacement.to !== state.selectedId) return;
  state.selectedId = taskId;
  state.placeReplacement = null;
  resetSelectionRange(taskId);
}

function focusSelectedTask(scroll = true) {
  const row = queryTaskRow(state.selectedId);
  if (row) {
    row.focus({ preventScroll: true });
    // The first task brings the top of the list with it, headings included.
    if (scroll && row === taskList.querySelector(".task-row")) listScroll.scrollTop = 0;
    else if (scroll) row.scrollIntoView({ block: "nearest", inline: "nearest" });
  } else {
    taskList.focus({ preventScroll: true });
  }
}

function focusCurrentTaskContext() {
  if (state.captureOpen) captureInput.focus({ preventScroll: true });
  else if (state.detailEditing) detailPane.focus({ preventScroll: true });
  else focusSelectedTask(false);
}

function resetSelectionRange(anchorId = state.selectedId) {
  state.selectionAnchorId = anchorId;
  state.rangeBaseSelection = null;
  state.rangeSelectedIds = new Set();
}

function moveSelectionByPage(direction) {
  // On a narrow window the list is as tall as its content and the page scrolls, so a page is the window.
  const pageSize = Math.max(1, Math.floor(Math.min(listScroll.clientHeight, window.innerHeight) / 44) - 1);
  moveSelection(direction * pageSize);
}

function selectTask(taskId) {
  state.selectedId = taskId;
  resetSelectionRange(taskId);
  state.detailEditing = false;
  render();
  focusSelectedTask();
}

function moveSelection(delta, extend = false) {
  const filtered = visibleTasks();
  if (!filtered.length) return;
  const visibleCurrentIndex = filtered.findIndex(task => task.id === state.selectedId);
  const currentIndex = visibleCurrentIndex >= 0 ? visibleCurrentIndex : delta < 0 ? filtered.length - 1 : 0;
  const nextIndex = selectionIndexAfterMove(filtered, state.selectedId, delta);
  if (extend) {
    if (!state.rangeBaseSelection || !filtered.some(task => task.id === state.selectionAnchorId)) {
      state.selectionAnchorId = filtered[currentIndex].id;
      state.rangeBaseSelection = new Set(state.selected);
    }
    state.selected = new Set(state.rangeBaseSelection);
    state.rangeSelectedIds = new Set(taskRangeIds(filtered, state.selectionAnchorId, filtered[nextIndex].id));
    for (const id of state.rangeSelectedIds) state.selected.add(id);
    state.selectedId = filtered[nextIndex].id;
  } else {
    state.selectedId = filtered[nextIndex].id;
    resetSelectionRange(state.selectedId);
  }
  state.detailEditing = false;
  render();
  focusSelectedTask();
  // On a narrow window the page itself scrolls: the first task also brings the page top back.
  if (delta < 0 && !extend && currentIndex === 0 && nextIndex === 0 && window.scrollY > 0) window.scrollTo({ top: 0 });
}

function canEditTaskOrder() {
  return isCompleteProjectOrderView(tasks, state.view, state.query, state.projectId ?? state.project, state.workspace);
}

async function withTaskOrderLock(operation, { silent = false, readOnly = false } = {}) {
  try {
    if (!state.liveTodoist) return await withLocalOrderLock(operation);
    return await withCrossTabOrderLock(token => runWithOrderLockToken(token, readOnly, operation));
  } catch (error) {
    if (!(error instanceof OrderLockUnavailableError)) throw error;
    if (!silent) showToast("Shared task sync is unavailable · try again");
    return null;
  }
}

function toggleCollapse(direction) {
  const task = currentTask();
  if (!task || !hasChildren(task.id)) {
    showToast("No subtasks to open or close");
    return;
  }
  setTaskCollapsed(task.id, direction !== "right");
}

function setTaskCollapsed(taskId, collapsed) {
  if (collapsed) state.collapsed.add(taskId);
  else state.collapsed.delete(taskId);
  state.selectedId = taskId;
  render();
  focusSelectedTask();
}

async function toggleComplete(taskId, options = {}) {
  // Every way of completing or reopening withdraws an earlier undo offer once it goes ahead, including the Completed view's.
  if (state.liveTodoist && state.view === "completed" && state.recentCompleted.some(item => item.id === taskId)) {
    return reopenRecentCompleted(taskId);
  }
  const task = tasks.find(item => item.id === taskId);
  if (!task) {
    if (state.view === "completed") return reopenRecentCompleted(taskId);
    return;
  }
  const observedCompleted = task.completed;
  const snapshot = { ...task };
  let settle;
  const pending = new Promise(resolve => { settle = resolve; });
  const run = withTaskOrderLock(() => toggleCompleteWithOrderLock(taskId, observedCompleted, {
    onApplied(completed) {
      if (!options.undoing) clearUndo();
      playSound(completed ? "done" : "back");
      if (completed && !snapshot.recurring && !options.undoing) offerUndo(pending, () => reopenAfterUndo(snapshot), "complete");
      options.onApplied?.(completed);
    }
  }));
  run.then(settle, settle).then(() => {
    // A completion that was refused or rolled back leaves nothing to take back.
    const current = tasks.find(item => item.id === taskId);
    if (pendingUndo?.pending === pending && current && !current.completed) clearUndo();
  });
  return run;
}

// D-017: completing the task shown in details returns to the list on the
// task that took its place, or to the parent's details when the user had
// drilled into a subtask. Reopening stays put. Navigation waits for the
// optimistic change, so a refused completion never moves anything.
function completeFromDetail() {
  const taskId = state.selectedId;
  const returnId = state.detailReturnId;
  return toggleComplete(taskId, {
    onApplied(completed) {
      if (!completed || !state.detailEditing || state.selectedId !== taskId) return;
      if (returnId && tasks.some(task => task.id === returnId)) {
        state.selectedId = returnId;
        state.detailReturnId = null;
        render();
        detailPane.focus({ preventScroll: true });
        return;
      }
      leaveDetail();
    }
  });
}

// Answers whether the task was reopened in Todoist.
async function reopenRecentCompleted(taskId, { undoing = false } = {}) {
  const task = state.recentCompleted.find(item => item.id === taskId);
  if (!task || state.reopeningCompleted.has(taskId)) return false;
  if (!undoing) clearUndo();
  let reopened = false;
  state.reopeningCompleted.add(taskId);
  showToast("Reopening task in Todoist…");
  try {
    await withTaskOrderLock(async () => {
      try {
        await persistTaskMutation(task, "reopen", {}, { lockHeld: true });
        reopened = true;
        state.recentCompleted = state.recentCompleted.filter(item => item.id !== taskId);
        noteCompletion(taskId, false);
        exitKinds.set(taskId, "sooner");
        render();
        const refreshed = await refreshOrMarkUncertain({ full: true, lockHeld: true });
        showToast(refreshed ? "Task reopened in Todoist" : "Task reopened · active list will refresh on sync");
      } catch (error) {
        await refreshFromSync({ full: true, lockHeld: true });
        reopened = tasks.some(item => item.id === taskId && !item.completed);
        showToast(error.recoveryPending ? "Some subtasks remain completed · retry this task in Completed" : error.message || "Reopen result uncertain · refreshing completed tasks");
      }
    });
  } finally {
    state.reopeningCompleted.delete(taskId);
    await loadRecentCompleted();
  }
  return reopened;
}

async function toggleCompleteWithOrderLock(taskId, observedCompleted, { onApplied } = {}) {
  if (state.orderMutationPending) {
    showToast("Wait for the current order change to finish");
    return;
  }
  if (state.liveTodoist && !await ensureTaskOrderKnown("the next move", { lockHeld: true })) return;
  const task = tasks.find(item => item.id === taskId);
  if (!task) return;
  if (!isTaskCompletionStateCurrent(task, observedCompleted)) {
    showToast("Completion changed in Todoist · action cancelled");
    return;
  }
  if (task.keydoCreatePromise) {
    showToast("Wait for task creation before changing completion");
    return;
  }
  const previous = task.completed;
  const subtreeIds = taskSubtreeIds(tasks, taskId);
  const releaseAction = state.liveTodoist ? taskActionGate.acquire(subtreeIds) : () => {};
  if (!releaseAction) {
    showToast("Wait for the current task change to finish");
    return;
  }
  if (state.liveTodoist) {
    const pendingTasks = tasks.filter(item => previous ? item.id === taskId : subtreeIds.has(item.id));
    if (!await flushPendingTaskEdits(pendingTasks)) {
      releaseAction();
      showToast("Save your edits before completing this task");
      return;
    }
  }
  const previousCompletion = new Map(tasks.filter(item => subtreeIds.has(item.id)).map(item => [item.id, item.completed]));
  const completed = !previous;
  for (const id of subtreeIds) exitKinds.set(id, completed ? "done" : "sooner");
  if (completed) allClearPending = true;
  noteCompletion(taskId, completed);
  if (!state.liveTodoist && completed && !task.recurring) state.demoCompletionSnapshots.set(taskId, previousCompletion);
  task.completed = completed;
  if (completed) setTaskSubtreeCompletion(tasks, taskId, true, Boolean(task.recurring));
  render();
  onApplied?.(completed);
  if (!state.liveTodoist) {
    if (!completed) {
      const snapshot = state.demoCompletionSnapshots.get(taskId);
      if (snapshot) restoreTaskSnapshots(tasks, [...snapshot].map(([id, completed]) => ({ id, completed })));
      state.demoCompletionSnapshots.delete(taskId);
      setTaskAncestorCompletion(tasks, taskId, false);
      render();
    }
    showToast(task.completed ? "Task completed · demo mode" : "Task reopened · demo mode");
    releaseAction();
    return;
  }
  showToast(task.completed ? "Task completed · syncing to Todoist" : "Task reopened · syncing to Todoist");
  try {
    await persistTaskMutation(task, completed ? "complete" : "reopen", {}, { lockHeld: true });
    if (completed && task.recurring) {
      // Todoist advances a recurring task while retaining subtask state by
      // default. Restore the pre-action state before applying that Sync delta.
      restoreTaskSnapshots(tasks, [...previousCompletion].map(([id, completed]) => ({ id, completed })));
    } else if (completed) setTaskSubtreeCompletion(tasks, taskId, true);
    else {
      const currentTask = tasks.find(item => item.id === taskId);
      if (currentTask) currentTask.completed = false;
      setTaskAncestorCompletion(tasks, taskId, false);
    }
    render();
    const refreshed = await refreshOrMarkUncertain({ full: requiresFullSyncAfterCompletionChange(completed), lockHeld: true });
    if (isRecurringTaskCompletion(task, completed)) {
      // Closing a recurring task schedules its next occurrence instead of
      // leaving it completed. If refresh failed, undo the optimistic mark
      // so the UI does not claim the next occurrence is already done.
      if (!refreshed) {
        restoreTaskSnapshots(tasks, [...previousCompletion].map(([id, completed]) => ({ id, completed })));
        render();
      }
      showToast(refreshed ? "Recurring task refreshed from Todoist" : "Saved · recurring task refresh unavailable");
      releaseAction();
      return;
    }
    showToast(refreshed ? "Saved to Todoist" : "Saved · Todoist order refresh unavailable");
  } catch (error) {
    // A failed response can be ambiguous: Todoist may have applied the
    // completion/reopen before the connection failed, including changing
    // the task's position in its parent list.
    restoreTaskSnapshots(tasks, [...previousCompletion].map(([id, completed]) => ({ id, completed })));
    noteCompletion(taskId, previous);
    reclaimSelection(taskId);
    render();
    const refreshed = await refreshOrMarkUncertain({ full: true, lockHeld: true });
    if (!refreshed) {
      for (const item of tasks) {
        if (previousCompletion.has(item.id)) item.completed = previousCompletion.get(item.id);
      }
      render();
    }
    showToast(error.recoveryPending ? "Some subtasks remain completed · retry this task in Completed" : refreshed ? "Update result uncertain · list reloaded from Todoist" : "Todoist update failed · change reverted; order is uncertain");
  }
  releaseAction();
}

function toggleSelection(taskId) {
  resetSelectionRange(taskId);
  if (state.selected.has(taskId)) state.selected.delete(taskId);
  else state.selected.add(taskId);
  render();
}

function refocusIfIdle() {
  if (document.activeElement === document.body) focusCurrentTaskContext();
}

// D-020 withdrawn: Todoist cannot restore a deleted task, so Delete asks first and is not undoable.
function openDeleteConfirmation() {
  const task = currentTask();
  if (!task) return;
  state.deleteTargetId = task.id;
  deleteCopy.textContent = `“${task.title}” will be removed from Keydo and Todoist. This cannot be undone.`;
  deleteBackdrop.classList.add("visible");
  deleteConfirm.focus();
}

function closeDeleteConfirmation() {
  state.deleteTargetId = null;
  deleteBackdrop.classList.remove("visible");
  focusCurrentTaskContext();
}

async function deleteSelectedTask() {
  const taskId = state.deleteTargetId;
  const task = tasks.find(item => item.id === taskId);
  deleteBackdrop.classList.remove("visible");
  focusCurrentTaskContext();
  if (!task) { state.deleteTargetId = null; return; }
  // A delete withdraws an earlier undo offer: Undo never refers to an older change than the last one.
  clearUndo();
  const title = task.title;
  exitKinds.set(task.id, "gone");
  const outcome = await deleteTaskNow(taskId);
  if (outcome === "deleted" && !state.liveTodoist) showToast(`Deleted “${title}” · demo mode`);
  else if (outcome === "refused") showToast(`Could not delete “${title}” · nothing was changed`);
  else if (outcome === "gone") showToast(`“${title}” is already gone`);
}

// Deletes the task in Todoist now. Answers "deleted", "failed" (rolled back, with a message),
// "refused" (nothing was sent) or "gone" (there was nothing left to delete).
async function deleteTaskNow(taskId) {
  state.deleteTargetId = taskId;
  let requestedTaskId = taskId;
  const selectedTask = tasks.find(item => item.id === requestedTaskId);
  if (selectedTask?.keydoCreatePromise) {
    const creationPromise = selectedTask.keydoCreatePromise;
    showToast("Waiting for task creation before deleting…");
    try {
      await creationPromise;
    } catch {
      state.deleteTargetId = null;
      return "gone";
    }
    if (selectedTask.keydoCreatePromise === creationPromise) selectedTask.keydoCreatePromise = null;
    if (!isCurrentTaskSelection(tasks, selectedTask.id, state.deleteTargetId)) {
      return "refused";
    }
    requestedTaskId = selectedTask.id;
  }
  const outcome = await withTaskOrderLock(() => deleteTaskNowWithLock(requestedTaskId), { silent: true });
  if (outcome !== "deleted") state.deleteTargetId = null;
  return outcome ?? "refused";
}

async function deleteTaskNowWithLock(requestedTaskId) {
  if (!isCurrentTaskTarget(tasks, requestedTaskId, state.deleteTargetId)) {
    return "refused";
  }
  if (state.orderMutationPending) {
    return "refused";
  }
  const taskId = requestedTaskId;
  if (state.liveTodoist && !await ensureTaskOrderKnown("the next move", { lockHeld: true })) return "refused";
  if (!isCurrentTaskTarget(tasks, taskId, state.deleteTargetId)) {
    return "refused";
  }
  if (state.orderMutationPending) {
    return "refused";
  }
  let task = tasks.find(item => item.id === taskId);
  if (!task) return "gone";
  if (task.keydoCreatePromise) {
    return "refused";
  }
  const subtreeIds = taskSubtreeIds(tasks, taskId);
  const releaseAction = state.liveTodoist ? taskActionGate.acquire(subtreeIds) : () => {};
  if (!releaseAction) {
    return "refused";
  }
  if (state.liveTodoist && !await flushPendingTaskEdits(tasks.filter(item => subtreeIds.has(item.id)))) {
    releaseAction();
    return "refused";
  }
  const previousSelectedId = state.selectedId;
  const removedTasks = tasks.map((item, index) => ({ item, index })).filter(entry => subtreeIds.has(entry.item.id));
  const removedSelection = new Set([...state.selected].filter(id => subtreeIds.has(id)));
  state.deleteTargetId = null;
  let outcome = "deleted";
  tasks = tasks.filter(item => !subtreeIds.has(item.id));
  for (const id of subtreeIds) state.selected.delete(id);
  render();
  refocusIfIdle();
  if (!state.liveTodoist) {
    releaseAction();
    return outcome;
  }
  try {
    await persistTaskMutation(task, "delete", {}, { lockHeld: true });
    // A queued snapshot may have changed the subtree while DELETE waited
    // behind another mutation. Recompute from the current list, then read
    // Todoist so descendants added or moved outside this tab also settle.
    const confirmedDeletionIds = taskDeletionClosure(tasks, [taskId]);
    tasks = tasks.filter(item => !confirmedDeletionIds.has(item.id));
    state.recentCompleted = state.recentCompleted.filter(item => !confirmedDeletionIds.has(item.id));
    for (const id of confirmedDeletionIds) state.selected.delete(id);
    render();
    refocusIfIdle();
    const refreshed = await refreshOrMarkUncertain({ lockHeld: true });
    showToast(refreshed ? `Deleted “${task.title}” in Todoist` : `Deleted “${task.title}” in Todoist · sync refresh unavailable; order is uncertain`, { undo: false });
  } catch {
    tasks = orderTaskTree(restoreMissingTasks(tasks, removedTasks));
    const refreshed = await refreshOrMarkUncertain({ full: true, lockHeld: true });
    if (refreshed) {
      const taskIds = new Set(tasks.map(item => item.id));
      for (const id of removedSelection) {
        if (taskIds.has(id)) state.selected.add(id);
      }
      if (taskIds.has(previousSelectedId)) reclaimSelection(previousSelectedId);
      render();
      refocusIfIdle();
    } else {
      // A snapshot may already have restored some or all of these tasks.
      // Merge by ID so rollback cannot create duplicate tasks.
      tasks = orderTaskTree(restoreMissingTasks(tasks, removedTasks));
      for (const id of removedSelection) state.selected.add(id);
      reclaimSelection(previousSelectedId);
      render();
      refocusIfIdle();
    }
    showToast(refreshed ? "Delete failed · list reloaded from Todoist" : "Todoist delete failed · task restored", { undo: false });
    outcome = "failed";
  }
  releaseAction();
  return outcome;
}

async function moveHierarchy(direction, requestedTaskId = state.selectedId) {
  if (sortBlocksStructuralMove()) return;
  return withTaskOrderLock(() => moveHierarchyWithLock(direction, requestedTaskId));
}

function taskPlacementSnapshots(taskIds) {
  const taskById = new Map(tasks.map(task => [task.id, task]));
  const taskIndexById = new Map(tasks.map((task, index) => [task.id, index]));
  return [...taskIds].flatMap(id => {
    const task = taskById.get(id);
    return task ? [{
      id: task.id,
      index: taskIndexById.get(task.id),
      project: task.project,
      projectId: task.projectId ?? null,
      projectOrderKey: task.projectOrderKey ?? null,
      projectChildOrder: task.projectChildOrder ?? null,
      projectOrderParentId: task.projectOrderParentId ?? null,
      parentId: task.parentId ?? null,
      sectionId: task.sectionId ?? null,
      sectionOrder: task.sectionOrder ?? null,
      sectionOrderKey: task.sectionOrderKey ?? null,
      orderKey: task.orderKey ?? null,
      childOrder: task.childOrder ?? null,
      dayOrder: task.dayOrder ?? null
    }] : [];
  });
}

async function executeStructuralMove({ task, destination, lockIds, demoMessage, syncingMessage, applyOptimistic, beforeRender, focusAfter = true, reclaimOnFail = false, revertBeforeRefresh = true }) {
  const releaseAction = state.liveTodoist ? taskActionGate.acquire(lockIds) : () => {};
  if (!releaseAction) {
    showToast("Wait for the current task change to finish");
    return;
  }
  const previousSubtree = taskPlacementSnapshots(taskSubtreeIds(tasks, task.id));
  clearUndo();
  applyOptimistic();
  beforeRender?.();
  render();
  if (focusAfter) focusSelectedTask();
  if (!state.liveTodoist) {
    showToast(demoMessage);
    releaseAction();
    return;
  }
  state.orderMutationPending = true;
  showToast(syncingMessage);
  try {
    await persistTaskMutation(task, "move", { destination }, { lockHeld: true });
    clearUndo();
    applyOptimistic();
    render();
    if (focusAfter) focusSelectedTask();
    const refreshed = await refreshOrMarkUncertain({ lockHeld: true });
    showToast(refreshed ? "Saved to Todoist" : "Saved · Todoist order refresh unavailable");
  } catch {
    if (revertBeforeRefresh) {
      restoreTaskSnapshots(tasks, previousSubtree);
      tasks = orderTaskTree(tasks);
      if (reclaimOnFail) reclaimSelection(task.id);
      render();
    }
    const refreshed = await refreshOrMarkUncertain({ full: true, lockHeld: true });
    if (!refreshed) {
      restoreTaskSnapshots(tasks, previousSubtree);
      tasks = orderTaskTree(tasks);
      render();
      if (focusAfter) focusSelectedTask();
    }
    showToast(refreshed ? "Move reloaded from Todoist after the save failed" : "Todoist move failed · local change reverted");
  } finally {
    state.orderMutationPending = false;
    releaseAction();
  }
}

async function moveHierarchyWithLock(direction, requestedTaskId = state.selectedId) {
  if (!canEditTaskOrder()) {
    showToast("Press R to open this task's complete project list, then retry");
    return;
  }
  if (state.orderMutationPending) {
    showToast("Wait for the current order change to finish");
    return;
  }
  if (!await ensureTaskOrderKnown("the next move", { lockHeld: true })) return;
  if (state.orderMutationPending) {
    showToast("Wait for the current order change to finish");
    return;
  }
  if (!canEditTaskOrder()) {
    showToast("Press R to open this task's complete project list, then retry");
    return;
  }
  if (!isCurrentTaskSelection(tasks, requestedTaskId, state.selectedId)) {
    showToast("Move cancelled · selected task changed during sync");
    return;
  }
  const task = tasks.find(item => item.id === requestedTaskId);
  if (!task) {
    showToast("No task selected");
    return;
  }
  const filtered = visibleTasks();
  const index = filtered.findIndex(item => item.id === task.id);
  if (index < 0) {
    showToast("Task is hidden by the current view or search");
    return;
  }
  if (direction === "right") {
    const previous = filtered[index - 1];
    if (!previous || !canNestTask(tasks, task.id, previous.id)) {
      showToast("There is no valid task above this one to nest under");
      return;
    }
    if (task.keydoCreatePromise || previous.keydoCreatePromise) {
      showToast("Wait for task creation before changing the hierarchy");
      return;
    }
    await executeStructuralMove({
      task,
      destination: { parent_id: previous.id },
      lockIds: [...taskSubtreeIds(tasks, task.id), previous.id],
      demoMessage: `Nested under “${previous.title}” · demo mode`,
      syncingMessage: `Nested under “${previous.title}” · syncing to Todoist`,
      applyOptimistic: () => { tasks = orderTaskTree(applyTaskHierarchyMove(tasks, task.id, previous.id)); }
    });
    return;
  }
  if (direction === "left") {
    if (!task.parentId) {
      showToast("Task is already at the top level");
      return;
    }
    if (task.keydoCreatePromise) {
      showToast("Wait for task creation before changing the hierarchy");
      return;
    }
    // One level up the ancestor chain. Todoist's move endpoint treats a
    // null parent_id as "no destination" (400), so fully un-nesting goes
    // through the current project instead.
    const grandparentId = tasks.find(item => item.id === task.parentId)?.parentId ?? null;
    const destination = taskOutdentDestination(task, grandparentId);
    if (state.liveTodoist && !destination) {
      showToast("Todoist project is unavailable · move cancelled");
      return;
    }
    await executeStructuralMove({
      task,
      destination,
      lockIds: taskSubtreeIds(tasks, task.id),
      demoMessage: "Moved out one level · demo mode",
      syncingMessage: "Moved out one level · syncing to Todoist",
      applyOptimistic: () => { tasks = orderTaskTree(applyTaskHierarchyMove(tasks, task.id, grandparentId)); }
    });
    return;
  }
  if (direction === "up" || direction === "down") {
    const siblings = tasks.filter(item => sameTaskSiblingGroup(item, task));
    if (siblings.some(item => item.keydoCreatePromise)) {
      showToast("Wait for task creation before changing sibling order");
      return;
    }
    const siblingIndex = siblings.findIndex(item => item.id === task.id);
    const target = siblings[siblingIndex + (direction === "up" ? -1 : 1)];
    if (!target) {
      showToast(direction === "up" ? "Already first among its siblings" : "Already last among its siblings");
      return;
    }
    clearUndo();
    if (!state.liveTodoist) {
      const taskIndex = tasks.indexOf(task);
      const targetIndex = tasks.indexOf(target);
      [tasks[taskIndex], tasks[targetIndex]] = [tasks[targetIndex], tasks[taskIndex]];
      tasks = orderTaskTree(tasks);
      render();
      focusSelectedTask();
      showToast("Reordered among siblings · demo mode");
      return;
    }
    const fractionalMove = makeSiblingReorder(siblings, task.id, direction);
    if (fractionalMove) {
      const affectedIds = fractionalMove.updates.length > 1
        ? [...taskSubtreeIdsByRoot(tasks, fractionalMove.ordered.map(item => item.id)).values()].flatMap(ids => [...ids])
        : [...taskSubtreeIds(tasks, task.id), ...taskSubtreeIds(tasks, target.id)];
      const releaseAction = taskActionGate.acquire(affectedIds);
      if (!releaseAction) {
        showToast("Wait for the current task change to finish");
        return;
      }
      const tasksById = new Map(tasks.map(item => [item.id, item]));
      const previousOrder = fractionalMove.updates.map(update => {
        const item = tasksById.get(update.id);
        return { id: update.id, orderKey: item?.orderKey ?? null, childOrder: item?.childOrder ?? null };
      });
      state.orderMutationPending = true;
      for (const update of fractionalMove.updates) {
        const item = tasksById.get(update.id);
        if (item) item.orderKey = update.orderKey;
      }
      tasks = orderTaskTree(tasks);
      render();
      focusSelectedTask();
      showToast("Reordered among siblings · syncing to Todoist");
      try {
        if (fractionalMove.updates.length > 1) await persistTaskOrderKeys(fractionalMove.updates);
        else await persistTaskMutation(task, "reorder", { order_key: fractionalMove.orderKey }, { lockHeld: true });
        // A sync queued ahead of this write may have replaced task objects
        // and discarded the optimistic keys. Reapply the accepted write
        // to the current array before a possibly failing post-write read.
        applyTaskOrderKeys(tasks, fractionalMove.updates);
        tasks = orderTaskTree(tasks);
        render();
        focusSelectedTask();
        const refreshed = await refreshOrMarkUncertain({ lockHeld: true });
        showToast(refreshed ? "Saved to Todoist" : "Saved · Todoist order refresh unavailable");
      } catch (error) {
        restoreTaskOrderFields(tasks, previousOrder);
        tasks = orderTaskTree(tasks);
        render();
        const refreshed = await refreshOrMarkUncertain({ full: true, lockHeld: true });
        if (!refreshed) {
          restoreTaskOrderFields(tasks, previousOrder);
          tasks = orderTaskTree(tasks);
          render();
          focusSelectedTask();
        }
        const retryMessage = error?.rateLimited
          ? error.retryAfterSeconds ? `Rate limited · retry in ${error.retryAfterSeconds}s` : "Rate limited · try again shortly"
          : "Order reloaded from Todoist after the save failed";
        showToast(refreshed ? retryMessage : error?.rateLimited ? `${retryMessage} · local order reverted` : "Todoist reorder failed · local change reverted");
      } finally {
        state.orderMutationPending = false;
        releaseAction();
      }
      return;
    }
    showToast("Todoist did not provide a usable sibling order · change not saved");
    return;
  }
}

async function changePriority(delta, { taskId = state.selectedId, undoing = false } = {}) {
  let settle;
  let appliedFrom = null;
  const pending = new Promise(resolve => { settle = resolve; });
  try {
    return await applyPriorityChange(delta, taskId, (previous, next) => {
      appliedFrom = previous;
      if (!undoing) clearUndo();
      pulseIds.add(taskId);
      playSound("move");
      if (!undoing) offerUndo(pending, async () => {
        if (!await refreshBeforeUndo()) return false;
        const current = tasks.find(item => item.id === taskId);
        if (!current) { showToast("That task is gone · nothing to undo"); return true; }
        // Put the old value back only while the new one still stands: the save may have failed, or Todoist may have changed it.
        if (current.priority !== next) { showToast("The priority has changed since · nothing to undo"); return true; }
        await changePriority(previous - next, { taskId, undoing: true });
        if (tasks.find(item => item.id === taskId)?.priority === next) return false;
        returnCursorAfterUndo(taskId);
        return true;
      }, "priority");
    });
  } finally {
    settle();
    // A priority change that was rolled back leaves nothing to take back.
    const current = tasks.find(item => item.id === taskId);
    if (appliedFrom != null && pendingUndo?.pending === pending && current?.priority === appliedFrom) clearUndo();
  }
}

async function applyPriorityChange(delta, taskId, onApplied) {
  return withTaskOrderLock(() => applyPriorityChangeWithLock(delta, taskId, onApplied));
}

async function applyPriorityChangeWithLock(delta, taskId, onApplied) {
  const task = tasks.find(item => item.id === taskId);
  if (!task) return;
  if (task.keydoCreatePromise) {
    showToast("Wait for task creation before changing priority");
    return;
  }
  const next = Math.max(1, Math.min(4, task.priority + delta));
  if (next === task.priority) {
    showToast(delta > 0 ? "Already at highest priority" : "Already at lowest priority");
    return;
  }
  const releaseAction = state.liveTodoist ? taskActionGate.acquire([task.id]) : () => {};
  if (!releaseAction) {
    showToast("Wait for the current task change to finish");
    return;
  }
  const previous = task.priority;
  task.priority = next;
  onApplied(previous, next);
  render();
  if (!state.liveTodoist) {
    showToast(`Priority ${priorityLabel(next)} · demo mode`);
    releaseAction();
    return;
  }
  showToast(`Priority ${priorityLabel(next)} · syncing to Todoist`);
  try {
    await persistTaskMutation(task, "update", { priority: next }, { lockHeld: true });
    // A queued full snapshot can apply while this write waits behind the
    // sync fence. The confirmed write should remain visible afterward.
    const currentTask = tasks.find(item => item.id === taskId);
    if (currentTask) currentTask.priority = next;
    render();
    showToast("Saved to Todoist");
  } catch {
    // A dropped response can arrive after Todoist accepted the update.
    // Reconcile before deciding whether to keep or revert the optimistic
    // value, just as for other writes with ambiguous outcomes.
    const optimisticTask = tasks.find(item => item.id === taskId);
    if (optimisticTask) optimisticTask.priority = previous;
    render();
    const refreshed = await refreshFromSync({ full: true, lockHeld: true });
    const currentTask = tasks.find(item => item.id === taskId);
    if (!refreshed && currentTask) currentTask.priority = previous;
    render();
    showToast(refreshed
      ? currentTask?.priority === next ? "Saved to Todoist" : currentTask ? "Todoist update failed · list reloaded" : "Task removed in Todoist"
      : "Priority update uncertain · sync unavailable");
  } finally {
    releaseAction();
  }
}

function enterDetail() {
  // Completed tasks are shown read-only; Space reopens them.
  if (state.view === "completed" || !currentTask()) return;
  state.detailReturnId = null;
  state.notesPreviewOverride = null;
  state.detailEditing = true;
  render();
  // Focus the pane, not the editor: single-letter detail keys must stay
  // live on entry, and Alt+T/N/D/S/C reach sections/actions while editing.
  detailPane.focus({ preventScroll: true });
}

function leaveDetail() {
  state.detailEditing = false;
  if (state.detailReturnId && tasks.some(task => task.id === state.detailReturnId)) state.selectedId = state.detailReturnId;
  state.detailReturnId = null;
  render();
  focusSelectedTask();
}

function focusDetailTitle() {
  const input = document.getElementById("detail-title-input");
  input.focus();
  input.setSelectionRange(0, input.value.length);
}

function focusDetailNotes() {
  const editor = document.getElementById("description-editor");
  editor.focus();
  editor.setSelectionRange(editor.value.length, editor.value.length);
}

function focusFirstSubtask() {
  const first = document.querySelector("#subtask-list [data-subtask]");
  if (first) {
    first.focus();
    return;
  }
  focusSubtaskComposer();
}

function focusSubtaskComposer() {
  if (!currentTask()) { showToast("Select a task first"); return; }
  if (!state.detailEditing) enterDetail();
  const input = document.getElementById("subtask-create-input");
  input.focus();
  input.scrollIntoView({ block: "nearest" });
}

function parentOfCurrentTask() {
  const parentId = currentTask()?.parentId;
  return parentId ? tasks.find(task => task.id === parentId) ?? null : null;
}

function openSubtask(taskId) {
  if (!tasks.some(task => task.id === taskId)) return;
  state.detailReturnId = state.selectedId;
  state.selectedId = taskId;
  state.detailEditing = true;
  render();
  detailPane.focus({ preventScroll: true });
}

async function saveDescription() {
  const task = currentTask();
  if (!task) return;
  const nextDescription = document.getElementById("description-editor").value;
  const nextTitle = document.getElementById("detail-title-input").value.trim() || task.title;
  const updates = { ...(task.keydoPendingUpdates || {}) };
  if (nextDescription !== (task.description || "")) {
    task.description = nextDescription;
    updates.description = nextDescription;
  }
  if (nextTitle !== task.title) {
    task.title = nextTitle;
    updates.content = nextTitle;
  }
  state.detailEditing = false;
  render();
  focusSelectedTask();
  if (!state.liveTodoist) {
    showToast("Notes saved locally · demo mode");
    return;
  }
  window.clearTimeout(task.keydoSaveTimer);
  if (!Object.keys(updates).length) {
    const saved = task.keydoSavePromise ? await task.keydoSavePromise : true;
    showToast(saved ? "Saved to Todoist" : "Todoist save failed · kept until reload; will retry");
    return;
  }
  task.keydoPendingUpdates = updates;
  showToast("Notes saved · syncing to Todoist");
  const saved = await flushTaskUpdates(task);
  showToast(saved ? "Saved to Todoist" : "Todoist save failed · kept until reload; will retry");
}

function captureProjectNames() {
  const names = state.liveTodoist
    ? [...state.projectsById.values()].map(project => project.name)
    : tasks.map(task => task.project);
  return [...new Set(names.filter(name => typeof name === "string" && name.length > 0))];
}

function updateCapturePreview() {
  if (state.liveTodoist && !state.captureAttachment) {
    capturePreview.textContent = captureInput.value.trim()
      ? "Todoist reads the whole line: dates, times, #project and p1 to p4."
      : "Try a task with a date or time, such as tomorrow at 3pm.";
    return;
  }
  const parsed = parseCapture(captureInput.value, captureProjectNames());
  if (!parsed.title) {
    capturePreview.textContent = "Type a task. Add today or tomorrow, #project, and p1 to p4.";
    return;
  }
  capturePreview.innerHTML = `<span class="chip">${icon("cal")}${escapeHtml(parsed.due)}</span><span class="chip"><span class="dot" style="color:${projectColor(parsed.project, null)}"></span>${escapeHtml(parsed.project)}</span>${parsed.priority > 1 ? `<span class="chip">${icon("flag")}Priority ${5 - parsed.priority}</span>` : ""}`;
}

function openQuickCapture(initialText = "") {
  state.captureOpen = true;
  state.captureSaving = false;
  state.captureAttachment = null;
  quickCapture.hidden = false;
  captureInput.value = initialText;
  document.getElementById("capture-save").disabled = false;
  renderCaptureAttachment();
  render();
  captureInput.focus();
}

function closeQuickCapture() {
  state.captureOpen = false;
  state.captureSaving = false;
  state.captureAttachment = null;
  quickCapture.hidden = true;
  renderCaptureAttachment();
  const row = queryTaskRow(state.selectedId);
  if (row) row.focus({ preventScroll: true });
}

function renderCaptureAttachment() {
  const pending = state.captureAttachment;
  document.getElementById("capture-attachment").hidden = !pending;
  if (pending) {
    document.getElementById("capture-thumb").src = pending.dataUrl;
    document.getElementById("capture-file-name").textContent = pending.name;
  }
  renderCaptureActions();
  updateCapturePreview();
}

function renderCaptureActions() {
  const smart = state.liveTodoist && !state.captureAttachment;
  document.getElementById("capture-save").innerHTML = `${smart ? "Smart Add" : "Create task"} ${keycap("Enter")}`;
  document.getElementById("capture-exact").hidden = !smart;
}

function validateImageFile(file) {
  if (!file || !isSupportedRasterImageType(file.type)) {
    showToast("Use a PNG, JPEG, GIF, or WebP image");
    return false;
  }
  if (file.size > 5 * 1024 * 1024) {
    showToast("Screenshot too large · 5 MB limit");
    return false;
  }
  return true;
}

function capturePasteImage(file) {
  if (!validateImageFile(file)) return;
  const reader = new FileReader();
  reader.addEventListener("load", () => {
    state.captureAttachment = { file, name: file.name || "pasted-screenshot.png", type: file.type, dataUrl: reader.result };
    renderCaptureAttachment();
    captureInput.focus();
  });
  reader.readAsDataURL(file);
}

async function createDetailSubtask() {
  if (state.subtaskSaving) return;
  const parent = currentTask();
  const input = document.getElementById("subtask-create-input");
  const button = document.getElementById("subtask-create-button");
  const title = input.value.trim();
  if (!parent || !title) return;
  clearUndo();
  if (state.liveTodoist && !canCaptureInWorkspace(state.workspace, true)) {
    showToast("Work workspace is demo-only until live task classification is configured");
    return;
  }

  const child = {
    id: `task-local-${randomUuid()}`,
    title,
    project: parent.project,
    projectId: parent.projectId ?? state.inboxProjectId ?? null,
    parentId: parent.id,
    sectionId: parent.sectionId ?? null,
    due: "No date",
    dueDateKey: null,
    dueClass: "",
    priority: parent.priority ?? 1,
    completed: false,
    workspace: parent.workspace,
    description: "",
    subtasks: [],
    attachment: null
  };
  state.subtaskSaving = true;
  button.disabled = true;
  button.textContent = "Saving…";
  try {
    tasks.push(child);
    render();
    if (!state.liveTodoist) {
      input.value = "";
      showToast("Subtask added in demo mode");
      input.focus();
      return;
    }

    const parentCreatePromise = parent.keydoCreatePromise;
    const commandUuid = randomUuid();
    const tempId = randomUuid();
    if (parentCreatePromise) await parentCreatePromise;
    const liveParent = tasks.find(task => task.id === parent.id) ?? parent;
    if (liveParent.id.startsWith("task-local-")) throw new Error("Save the parent task before adding a subtask");
    child.parentId = liveParent.id;
    child.projectId = liveParent.projectId ?? child.projectId;
    const body = JSON.stringify({
      content: title,
      parent_id: liveParent.id,
      ...(child.projectId ? { project_id: child.projectId } : {}),
      command_uuid: commandUuid,
      temp_id: tempId,
      sync_token: readSyncToken(readStoredSyncToken)
    });
    const result = await withTaskOrderLock(async () => {
      const created = await syncCoordinator.withSerializedMutation(async () => {
        let response;
        for (let attempt = 0; attempt < 2; attempt += 1) {
          try {
            response = await todoistFetch("/api/todoist/tasks", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body
            }, true);
          } catch (error) {
            if (attempt === 1) throw error;
            continue;
          }
          if (response.ok) break;
          let payload = null;
          try { payload = await response.clone().json(); } catch {}
          if (response.status >= 500 && attempt === 0) continue;
          throw new Error(payload?.error || `Todoist rejected the subtask (${response.status})`);
        }
        const created = await response.json();
        if (!created?.id) throw new Error("Todoist did not return the new subtask ID");
        child.id = created.id;
        if (typeof created.child_order === "number") child.childOrder = created.child_order;
        if (typeof created.order_key === "string") child.orderKey = created.order_key;
        tasks = orderTaskTree(tasks);
        return created;
      });
      await refreshOrMarkUncertain({ lockHeld: true });
      return created;
    });
    if (result === null) throw new OrderLockUnavailableError();
    input.value = "";
    render();
    showToast("Subtask saved to Todoist");
    input.focus();
  } catch (error) {
    tasks = tasks.filter(task => task !== child);
    render();
    showToast(`Subtask not saved · ${error?.message || "try again"}`);
    input.focus();
  } finally {
    state.subtaskSaving = false;
    button.disabled = false;
    button.textContent = "Add";
  }
}

async function uploadTaskAttachment(taskId, file, dataUrl, { handle404 = false } = {}) {
  const compressed = await compressImageForUpload(file);
  const form = new FormData();
  form.set("file", compressed.blob, compressed.name);
  const response = await withLockedTodoistWrite(() => syncCoordinator.withMutation(() => todoistFetch(`/api/todoist/tasks/${encodeURIComponent(taskId)}/attachments`, { method: "POST", body: form }, true)));
  if (!response.ok) {
    if (handle404 && response.status === 404) throw new Error("Upload endpoint missing · restart the server with bun run dev");
    if (response.status === 413) throw new Error("Image exceeds the 5 MB limit");
    const detail = handle404 ? await response.json().catch(() => null) : null;
    throw new Error(typeof detail?.error === "string" ? detail.error : "Attachment upload failed");
  }
  const result = await response.json();
  addTaskImageAttachment(tasks, taskId, { name: result.attachment.name, type: result.attachment.type, data: dataUrl, url: result.attachment.url, commentId: result.attachment.commentId, postedAt: result.comment?.posted_at });
}

async function createSmartTask() {
  if (!state.liveTodoist || state.captureAttachment) return createQuickTask();
  if (state.captureSaving) return;
  if (!canCaptureInWorkspace(state.workspace, true)) {
    showToast("Work workspace is demo-only until live task classification is configured");
    return;
  }
  const captureText = captureInput.value.trim();
  if (!captureText || captureText.length > 1000) {
    showToast("Enter 1 to 1000 characters for Smart Add");
    captureInput.focus();
    return;
  }
  clearUndo();
  state.captureSaving = true;
  const saveButton = document.getElementById("capture-save");
  const exactButton = document.getElementById("capture-exact");
  saveButton.disabled = true;
  exactButton.disabled = true;
  saveButton.textContent = "Saving…";
  const beforeIds = new Set(tasks.map(task => task.id));
  let requestAttempted = false;
  try {
    const result = await withTaskOrderLock(async () => {
      const response = await syncCoordinator.withSerializedMutation(async () => {
        requestAttempted = true;
        return todoistFetch("/api/todoist/tasks/quick", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ text: captureText })
        }, true);
      });
      const payload = await response.json().catch(() => null);
      if (!response.ok) {
        const error = new Error("Todoist Smart Add failed");
        error.definitelyRejected = isDefinitiveCreateRejection(response.status, payload);
        throw error;
      }
      const createdId = payload?.task?.id ?? payload?.id ?? null;
      const refreshed = await refreshOrMarkUncertain({ full: true, lockHeld: true });
      return { createdId, refreshed };
    });
    if (!result) return;
    const newTasks = result.refreshed ? tasks.filter(task => !beforeIds.has(task.id)) : [];
    const created = tasks.find(task => task.id === result.createdId)
      ?? (newTasks.length === 1 ? newTasks[0] : null);
    // D-017: capture keeps the current view (see createQuickTask).
    const shownHere = Boolean(created) && visibleTasks().some(task => task.id === created.id);
    if (shownHere) {
      state.selectedId = created.id;
      state.selected.clear();
      state.bulkSelecting = false;
      resetSelectionRange(created.id);
    }
    closeQuickCapture();
    render();
    focusSelectedTask();
    showToast(created && !shownHere
      ? `Added to ${captureDestinationLabel(created)} · saved to Todoist`
      : result.refreshed ? "Smart Add saved to Todoist" : "Smart Add saved · task list will refresh on sync");
  } catch (error) {
    if (requestAttempted && !error?.definitelyRejected) {
      await refreshOrMarkUncertain({ full: true });
      showToast("Smart Add result uncertain · check Todoist before retrying");
    } else {
      showToast("Todoist rejected Smart Add · edit the text and try again");
    }
    captureInput.focus();
  } finally {
    state.captureSaving = false;
    saveButton.disabled = false;
    exactButton.disabled = false;
    renderCaptureActions();
  }
}

async function createQuickTask() {
  if (state.captureSaving) return;
  if (state.orderMutationPending) {
    showToast("Wait for the current order change to finish");
    return;
  }
  if (!canCaptureInWorkspace(state.workspace, state.liveTodoist)) {
    showToast("Work workspace is demo-only until live task classification is configured");
    return;
  }
  const captureText = captureInput.value;
  const parsed = parseCapture(captureText, captureProjectNames());
  if (!parsed.title) { showToast("Enter a task name before saving"); captureInput.focus(); return; }
  if (state.liveTodoist && state.orderSyncUncertain && !await ensureTaskOrderKnown("creating a task")) return;
  const project = resolveCaptureProject(parsed.project, state.projectsById, state.liveTodoist ? [] : captureProjectNames());
  if (!project) {
    showToast(`Project “${parsed.project}” is unknown or ambiguous`);
    return;
  }
  clearUndo();
  const previousSelectedId = state.selectedId;
  const pendingAttachment = state.captureAttachment;
  state.captureAttachment = null;
  const projectState = state.projectsById.get(project.id ?? state.inboxProjectId);
  const task = { id: `task-local-${randomUuid()}`, title: parsed.title, project: project.name, projectId: project.id ?? state.inboxProjectId ?? null, projectOrderKey: projectState?.orderKey ?? null, projectOrderParentId: projectState?.parentId ?? null, parentId: null, sectionId: null, due: parsed.due, dueDateKey: dueDateKeyForRelativeLabel(parsed.due, new Date(), state.todoistTimeZone), dueClass: "", priority: parsed.priority, completed: false, workspace: state.workspace, description: "", subtasks: [], attachment: null, addedAt: new Date().toISOString() };
  state.captureSaving = true;
  document.getElementById("capture-save").disabled = true;
  document.getElementById("capture-save").textContent = "Saving…";
  tasks.unshift(task);
  // D-017: capture keeps the current view. Select the new task only if it
  // belongs here; otherwise keep the cursor and say where it went.
  const shownHere = visibleTasks().some(item => item.id === task.id);
  const captured = shownHere ? "Task captured" : `Added to ${captureDestinationLabel(task)}`;
  if (shownHere) {
    state.selectedId = task.id;
    state.selected.clear();
    state.bulkSelecting = false;
    resetSelectionRange(task.id);
  }
  closeQuickCapture();
  render();
  focusSelectedTask();
  if (!state.liveTodoist) {
    if (pendingAttachment) {
      task.attachment = { name: pendingAttachment.name, type: pendingAttachment.type, data: pendingAttachment.dataUrl };
      render();
      showToast(`${captured} with screenshot · demo mode`);
    } else {
      showToast(shownHere ? "Task captured in demo mode" : `${captured} · demo mode`);
    }
    state.captureSaving = false;
    return;
  }
  const localTaskId = task.id;
  const creationCommandUuid = randomUuid();
  const creationTempId = randomUuid();
  let createRequestAttempted = false;
  const creationPromise = (async () => {
    const createOnce = () => withTaskOrderLock(async () => {
      // Keep the sync fence through response parsing and optimistic-ID
      // reconciliation. A waiting snapshot can otherwise add the real task
      // while this optimistic task still has its temporary ID.
      const result = await syncCoordinator.withSerializedMutation(async () => {
        const body = JSON.stringify({
          content: parsed.title,
          description: task.description,
          priority: parsed.priority,
          due_string: parsed.due.toLowerCase(),
          ...(project.id ? { project_id: project.id } : {}),
          command_uuid: creationCommandUuid,
          temp_id: creationTempId,
          sync_token: readSyncToken(readStoredSyncToken)
        });
        let result;
        for (let attempt = 0; attempt < 2; attempt += 1) {
          let response;
          try {
            createRequestAttempted = true;
            response = await todoistFetch("/api/todoist/tasks", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body
            }, true);
          } catch (error) {
            if (attempt === 1) throw error;
            continue;
          }
          if (!response.ok) {
            let payload = null;
            try { payload = await response.clone().json(); } catch {}
            if (isCreateRateLimited(response.status, payload)) {
              const error = new Error("Todoist rate limit reached");
              error.definitelyRejected = true;
              error.rateLimited = true;
              error.retryAfterSeconds = todoistRetryAfterSeconds(payload);
              throw error;
            }
            if (isDefinitiveCreateRejection(response.status, payload)) {
              const error = new Error("Todoist rejected task creation");
              error.definitelyRejected = true;
              throw error;
            }
            if (response.status >= 500 && attempt === 0) continue;
            throw new Error("Todoist task creation failed");
          }
          try {
            result = await response.json();
          } catch (error) {
            if (attempt === 1) throw error;
            continue;
          }
          if (result?.id) break;
          if (attempt === 1) throw new Error("Todoist task creation response is missing its task ID");
        }
        if (result.id) {
          const duplicateSyncedTask = tasks.find(item => item !== task && item.id === result.id);
          if (duplicateSyncedTask) {
            tasks = mergeResolvedCreatedTask(tasks, task, duplicateSyncedTask);
          }
          task.id = result.id;
          if (state.selectedId === localTaskId) state.selectedId = task.id;
          if (state.selectionAnchorId === localTaskId) state.selectionAnchorId = task.id;
          if (state.deleteTargetId === localTaskId) state.deleteTargetId = task.id;
          if (state.selected.delete(localTaskId)) state.selected.add(task.id);
          if (state.rangeSelectedIds.delete(localTaskId)) state.rangeSelectedIds.add(task.id);
          if (state.rangeBaseSelection?.delete(localTaskId)) state.rangeBaseSelection.add(task.id);
          // item_add without explicit ordering creates at the end of its
          // sibling list. Preserve that placement if the response omits
          // order fields and the follow-up sync cannot hydrate them.
          tasks = appendCreatedTask(tasks, task);
        }
        if (typeof result.child_order === "number") task.childOrder = result.child_order;
        if (typeof result.order_key === "string") task.orderKey = result.order_key;
        if (typeof result.day_order === "number") task.dayOrder = result.day_order;
        if (typeof result.section_id === "string") task.sectionId = result.section_id;
        if (typeof result.project_id === "string") task.projectId = result.project_id;
        tasks = orderTaskTree(tasks);
        return result;
      });
      // item_add returns a temp-ID mapping but not the task's final ordering
      // fields. Read while still holding the shared order lock so capture
      // placement matches Todoist before another structural action starts.
      await refreshOrMarkUncertain({ lockHeld: true });
      return result;
    });
    let created;
    try {
      created = await createOnce();
    } catch (error) {
      if (error instanceof OrderLockUnavailableError) throw error;
      if (error?.definitelyRejected) throw error;
      // The request may have created the task even if its response was
      // lost. Replay the same Sync command under a fresh lock so Todoist's
      // stable command UUID/temp ID can return the original task mapping.
      created = await createOnce();
    }
    if (!created) throw new OrderLockUnavailableError();
    if (pendingAttachment) {
      task.attachment = { name: pendingAttachment.name, type: pendingAttachment.type, data: pendingAttachment.dataUrl };
      render();
      showToast(`${captured} · uploading screenshot…`);
      try {
        await uploadTaskAttachment(task.id, pendingAttachment.file, pendingAttachment.dataUrl);
        render();
        showToast(`${captured} with screenshot · saved to Todoist`);
      } catch {
        await refreshOrMarkUncertain({ full: true });
        render();
        showToast(taskImages(task).some(image => image.commentId)
          ? `${captured} with screenshot · saved to Todoist`
          : "Task saved · screenshot kept locally");
      }
    }
    return created;
  })();
  task.keydoCreatePromise = creationPromise;
  try {
    await creationPromise;
    if (!pendingAttachment) showToast(`${captured} · saved to Todoist`);
  } catch (error) {
    let refreshed = false;
    if (createRequestAttempted && !error?.definitelyRejected) {
      // The command may have committed even though every response was
      // lost. Drop the pending marker before reconciliation so a full
      // snapshot can replace the temporary row with the real task.
      task.keydoCreatePromise = null;
      refreshed = (await withTaskOrderLock(() => refreshFromSync({ full: true, lockHeld: true }))) ?? false;
      if (!refreshed) state.orderSyncUncertain = true;
    }
    tasks = tasks.filter(item => item !== task);
    if (state.selectedId === task.id) state.selectedId = previousSelectedId;
    render();
    if (shouldRestoreCaptureAfterCreateFailure({
      requestAttempted: createRequestAttempted,
      definitelyRejected: error?.definitelyRejected,
      rateLimited: error?.rateLimited
    })) {
      captureInput.value = captureText;
      state.captureAttachment = pendingAttachment;
      state.captureOpen = true;
      quickCapture.hidden = false;
      renderCaptureAttachment();
      captureInput.focus();
    }
    showToast(error?.rateLimited ? `Todoist rate limit${error.retryAfterSeconds ? ` · retry in ${error.retryAfterSeconds}s` : " · try again shortly"}`
      : error?.definitelyRejected ? "Todoist rejected the task · not created"
      : error instanceof OrderLockUnavailableError && !createRequestAttempted
      ? "Shared task ordering unavailable · task not created"
      : refreshed ? "Create result uncertain · list reloaded from Todoist"
        : createRequestAttempted ? "Create result uncertain · sync before retrying"
          : "Todoist capture failed · task not created");
  } finally {
    task.keydoCreatePromise = null;
    state.captureSaving = false;
    document.getElementById("capture-save").disabled = false;
    renderCaptureActions();
  }
}

function openCommands(mode = "all", prefix = "") {
  helpBackdrop.classList.remove("visible");
  state.commandMode = mode;
  state.commandIndex = 0;
  commandSearch.value = prefix;
  commandSearch.placeholder = mode === "goto" ? "Go to a view, project, or workspace…" : mode === "moveto" ? "Move to project…" : "Type a command…";
  renderCommands();
  commandBackdrop.classList.add("visible");
  commandSearch.focus();
}

function openHelp() {
  commandBackdrop.classList.remove("visible");
  helpContext = state.detailEditing ? "detail" : "list";
  renderKeyMap();
  helpBackdrop.classList.add("visible");
  helpDialog.focus({ preventScroll: true });
}

function closeHelp() {
  helpBackdrop.classList.remove("visible");
  focusCurrentTaskContext();
}

function commandMatches() {
  const query = commandSearch.value.trim().toLowerCase();
  const allProjects = [...state.projectsById.values()];
  const duplicateProjectNames = new Set(allProjects
    .filter(project => allProjects.some(other => other.id !== project.id && other.name === project.name))
    .map(project => project.name));
  const projectLabel = project => duplicateProjectNames.has(project.name)
    ? `${project.name} · ${project.id}`
    : project.name;
  if (state.commandMode === "moveto") {
    return allProjects
      .map(project => ({ title: `Move to ${projectLabel(project)}`, description: "Move the selected task into this project", action: `moveto:${project.id}` }))
      .filter(command => `${command.title} ${command.description}`.toLowerCase().includes(query));
  }
  const projectCommands = state.liveTodoist
    ? allProjects.map(project => ({
      title: `Go to project: ${projectLabel(project)}`,
      description: `Browse the ${projectLabel(project)} project`,
      action: `project:${project.id}`
    }))
    : state.commands.filter(command => command.action.startsWith("project:"));
  return [...state.commands.filter(command => !command.action.startsWith("project:")), ...projectCommands].filter(command => {
    const modeMatch = state.commandMode === "goto" ? command.action.startsWith("view:") || command.action.startsWith("project:") || command.action.startsWith("workspace:") : true;
    return modeMatch && `${command.title} ${command.description}`.toLowerCase().includes(query);
  });
}

function renderCommands() {
  const matches = commandMatches();
  state.commandIndex = Math.min(state.commandIndex, Math.max(0, matches.length - 1));
  commandList.innerHTML = matches.length ? matches.map((command, index) => {
    const keys = commandKeysFor(command.action);
    return `<div class="command-item ${index === state.commandIndex ? "active" : ""}" data-command="${escapeHtml(command.action)}"><div><div class="command-item-title">${escapeHtml(command.title)}</div><div class="command-item-description">${escapeHtml(command.description)}</div></div>${keys ? keycaps(...keys) : ""}</div>`;
  }).join("") : `<div class="command-empty">No command matches. Try a different phrase.</div>`;
  commandList.querySelector(".command-item.active")?.scrollIntoView({ block: "nearest" });
}

function closeModals() {
  commandBackdrop.classList.remove("visible");
  helpBackdrop.classList.remove("visible");
  commandSearch.blur();
  focusCurrentTaskContext();
}

function openTaskInTodoist() {
  const task = currentTask();
  if (!task) return;
  if (task.keydoCreatePromise) {
    showToast("Task is still being created · try again when saved");
    return;
  }
  if (!state.liveTodoist) {
    showToast("Open in Todoist requires a connected account");
    return;
  }
  const opened = window.open("about:blank", "_blank");
  if (!opened) {
    showToast("Popup blocked · allow popups to open Todoist");
    return;
  }
  opened.opener = null;
  opened.location.replace(`https://app.todoist.com/app/task/${encodeURIComponent(task.id)}`);
}

function setView(view, project = state.project, projectId = state.projectId) {
  state.view = view;
  state.project = project;
  state.projectId = view === "project" ? projectId : state.projectId;
  state.selected.clear();
  state.bulkSelecting = false;
  state.selectedId = null;
  resetSelectionRange(null);
  state.moveFromId = null;
  state.moveTargetId = null;
  state.query = "";
  searchInput.value = "";
  state.detailEditing = false;
  state.detailReturnId = null;
  state.viewLanding = view === "completed" && state.liveTodoist;
  state.storedViewPending = false;
  persistLastView();
  render();
  if (!state.viewLanding) {
    window.scrollTo(0, 0);
    listScroll.scrollTop = 0;
    focusSelectedTask(false);
  }
  if (view === "completed") void loadRecentCompleted();
}

function persistLastView() {
  writeStored(LAST_VIEW_STORAGE_KEY, JSON.stringify({ view: state.view, project: state.project, projectId: state.projectId, workspace: state.workspace }));
}

// D-017: reopen the last view once the projects it may refer to are
// known. Any view the user picks first cancels this.
function restoreStoredView() {
  if (!state.storedViewPending) return;
  state.storedViewPending = false;
  let stored = null;
  try {
    stored = JSON.parse(readStored(LAST_VIEW_STORAGE_KEY) ?? "null");
  } catch {
    return;
  }
  if (!stored) return;
  const restored = resolveStoredView(stored, {
    liveTodoist: state.liveTodoist,
    projectsById: state.projectsById,
    projectNames: captureProjectNames(),
    workspaces: ["Personal", "Work"]
  });
  state.workspace = restored.workspace;
  setView(restored.view, restored.project ?? state.project, restored.projectId);
}

function switchWorkspace(workspace) {
  state.workspace = workspace;
  setView("today");
  if (state.liveTodoist && workspace !== "Personal") {
    showToast("Work workspace is demo-only until live task classification is configured");
  } else {
    showToast(`Switched to ${state.workspace} workspace`);
  }
}

function openProjectForReorder() {
  const task = currentTask();
  if (!task) return;
  state.workspace = task.workspace;
  state.view = "project";
  state.project = task.project;
  state.projectId = task.projectId ?? null;
  state.query = "";
  searchInput.value = "";
  state.detailEditing = false;
  state.storedViewPending = false;
  persistLastView();
  state.selected.clear();
  state.bulkSelecting = false;
  resetSelectionRange(task.id);
  render();
  focusSelectedTask();
  showToast(!canEditTaskOrder() ? "This project spans workspaces · reorder is unavailable here" : isCustomSort() ? "Project is sorted · press B then M for Keydo order to reorder" : "Project ready to reorder · Alt+↑↓ moves the selected task");
}

function loadSortPreferences() {
  try {
    const stored = JSON.parse(readStored(SORT_STORAGE_KEY) ?? "{}");
    if (!stored || typeof stored !== "object" || Array.isArray(stored)) return {};
    return Object.fromEntries(Object.entries(stored).filter(([, sort]) => sort && SORT_LABELS[sort.key] && typeof sort.reverse === "boolean"));
  } catch {
    return {};
  }
}

function saveSortPreferences() {
  writeStored(SORT_STORAGE_KEY, JSON.stringify(state.sortByView));
}

// Each view remembers its own sort; all project views share one.
function currentSort(view = state.view) {
  return state.sortByView[view] ?? { key: SORT_DEFAULTS[view] ?? "default", reverse: false };
}

function isCustomSort(view = state.view) {
  const sort = currentSort(view);
  return sort.key !== "default" || sort.reverse;
}

function sortDescription(sort = currentSort()) {
  return `${SORT_LABELS[sort.key]} · ${SORT_DIRECTIONS[sort.key][sort.reverse ? 1 : 0]}`;
}

function openSortChooser() {
  const sort = currentSort();
  document.getElementById("sort-view-name").textContent = `Sorting ${document.getElementById("view-title").textContent}`;
  sortBackdrop.querySelectorAll("[data-sort-choice]").forEach(button => {
    const active = button.dataset.sortChoice === sort.key;
    if (button.getAttribute("role") === "menuitemradio") button.setAttribute("aria-checked", String(active));
    button.querySelector(".sort-direction")?.remove();
    if (active) button.querySelector("kbd").insertAdjacentHTML("beforebegin", `<span class="sort-direction">${escapeHtml(SORT_DIRECTIONS[sort.key][sort.reverse ? 1 : 0])}</span>`);
  });
  commandBackdrop.classList.remove("visible");
  helpBackdrop.classList.remove("visible");
  sortBackdrop.classList.add("visible");
  (sortBackdrop.querySelector(`[data-sort-choice="${sort.key}"]`) ?? sortBackdrop.querySelector("[data-sort-choice]")).focus();
}

function closeSortChooser() {
  sortBackdrop.classList.remove("visible");
  focusCurrentTaskContext();
}

// Choosing the active key again, or "reverse", flips direction; a new key starts in its natural direction.
function applySortChoice(choice) {
  const sort = currentSort();
  const next = choice === "reverse" || choice === sort.key
    ? { key: sort.key, reverse: !sort.reverse }
    : { key: choice, reverse: false };
  if (!SORT_LABELS[next.key]) return;
  state.sortByView = { ...state.sortByView, [state.view]: next };
  saveSortPreferences();
  if (sortBackdrop.classList.contains("visible")) sortBackdrop.classList.remove("visible");
  render();
  focusSelectedTask(false);
  showToast(`Sorted by ${sortDescription(next).replace(" · ", ", ")}`);
}

function sortBlocksStructuralMove() {
  if (state.view !== "project" || !isCustomSort()) return false;
  showToast("This list is sorted · press B then M for Keydo order to rearrange");
  return true;
}

function openDueChooser() {
  const task = currentTask();
  if (!task) { showToast("Select a task first"); return; }
  if (task.recurring) { showToast(REPEAT_REFUSAL); return; }
  state.dueTargetId = task.id;
  document.getElementById("due-task-name").textContent = `${task.title} · ${task.due}`;
  dueSpecificInput.value = task.dueDateKey ?? todayKey();
  dueSpecificForm.hidden = true;
  for (const [choice, key] of [["today", todayKey()], ["tomorrow", shiftDateKey(todayKey(), 1)], ["nextweek", nextWeekKey()]]) {
    dueBackdrop.querySelector(`[data-due-hint="${choice}"]`).textContent = formatDateKey(key, { weekday: "short", day: "numeric", month: "short" });
  }
  renderDueCalendar();
  commandBackdrop.classList.remove("visible");
  helpBackdrop.classList.remove("visible");
  dueBackdrop.classList.add("visible");
  dueBackdrop.querySelector("[data-due-choice='today']").focus();
}

function closeDueChooser() {
  state.dueTargetId = null;
  dueBackdrop.classList.remove("visible");
  focusCurrentTaskContext();
}

async function applyDueChoice(choice) {
  if (choice === "specific") {
    dueSpecificForm.hidden = false;
    dueSpecificInput.focus();
    renderDueCalendar();
    return;
  }
  const taskId = state.dueTargetId;
  if (!taskId) return;
  const date = choice === "nextweek" ? nextWeekKey() : dueSpecificInput.value;
  if (choice === "date" && !dueSpecificInput.reportValidity()) return;
  closeDueChooser();
  if (!tasks.some(task => task.id === taskId)) { showToast("Task no longer available"); return; }
  const label = choice === "today" ? "Today" : choice === "tomorrow" ? "Tomorrow" : choice === "clear" ? "No date" : date;
  const dueString = choice === "today" ? "today" : choice === "tomorrow" ? "tomorrow" : choice === "clear" ? "no date" : date;
  await setTaskDue(label, dueString, taskId);
  // List rerenders replace the focused row; never steal focus from a new editor.
  if (document.activeElement === document.body) focusCurrentTaskContext();
}

async function setTaskDue(label, dueString, taskId = currentTask()?.id, { undoing = false } = {}) {
  if (!taskId) return;
  if (!undoing) {
    // Keys that would write nothing say so before anything else happens: an earlier undo offer and a held delete stay.
    // The same checks run again inside the lock, after the refresh, against the task as Todoist has it then.
    const target = tasks.find(item => item.id === taskId);
    const refusal = target && dueRefusal(target, dueChangeFor(label, dueString));
    if (refusal) { showToast(refusal); return; }
  }
  let settle;
  let before = null;
  const pending = new Promise(resolve => { settle = resolve; });
  const run = withTaskOrderLock(() => setTaskDueWithOrderLock(taskId, label, dueString, ({ previousDueDateKey, previousLabel, nextDueDateKey, displayLabel, changed, restorable }) => {
    before = { key: previousDueDateKey ?? null, label: previousLabel };
    if (!undoing) clearUndo();
    playSound("move");
    // A repeating task or a due time cannot be put back from a date alone, so those are not offered.
    if (undoing || !changed || !restorable) return;
    const relative = ["Today", "Tomorrow", "No date"].includes(previousLabel);
    if (!previousDueDateKey && !relative) return;
    // The new date still stands when the task carries it; a task with no date key is told by its label.
    // A time of day added to that same day elsewhere is a newer change too: Keydo could only write the day over it.
    const stands = item => !item.dueHasTime && !item.recurring && (item.dueDateKey ?? "").slice(0, 10) === (nextDueDateKey ?? "") && (Boolean(nextDueDateKey) || item.due === displayLabel);
    offerUndo(pending, async () => {
      if (!await refreshBeforeUndo()) return false;
      const current = tasks.find(item => item.id === taskId);
      if (!current) { showToast("That task is gone · nothing to undo"); return true; }
      if (!stands(current)) { showToast("The date has changed since · nothing to undo"); return true; }
      if (previousDueDateKey) await setTaskDue(previousDueDateKey, previousDueDateKey, taskId, { undoing: true });
      else await setTaskDue(previousLabel, previousLabel.toLowerCase(), taskId, { undoing: true });
      const after = tasks.find(item => item.id === taskId);
      if (after && stands(after)) return false;
      returnCursorAfterUndo(taskId);
      return true;
    }, "date");
  }));
  run.then(settle, settle).then(() => {
    // A date change that was rolled back leaves nothing to take back.
    const current = tasks.find(item => item.id === taskId);
    if (before && pendingUndo?.pending === pending && current && (current.dueDateKey ?? null) === before.key && current.due === before.label) clearUndo();
  });
  return run;
}

// Repeating tasks are managed in Todoist itself; Keydo never changes their dates (D-021).
const REPEAT_REFUSAL = "Repeating task · change its date in Todoist (O opens it)";

// Why a date key changes nothing for this task, or null. Days are compared, not labels:
// a repeating task's label reads "Recurring" whatever its day.
function dueRefusal(task, { nextDueDateKey, displayLabel }) {
  if (task.recurring) return REPEAT_REFUSAL;
  const currentDay = typeof task.dueDateKey === "string" ? task.dueDateKey.slice(0, 10) : null;
  if (currentDay === nextDueDateKey && (nextDueDateKey || !task.due || task.due === "No date")) return nextDueDateKey ? `Already due ${displayLabel}` : "No date to clear";
  return null;
}

// What a date key asks for: the day, and the words the list will show for it.
function dueChangeFor(label, dueString) {
  const chosenDate = /^\d{4}-\d{2}-\d{2}$/.test(dueString) ? dueString : null;
  const nextDueDateKey = chosenDate ?? dueDateKeyForRelativeLabel(label, new Date(), state.todoistTimeZone);
  const displayLabel = chosenDate ? dueStateForDateKey(chosenDate, false, new Date(), state.todoistTimeZone).due : label;
  return { chosenDate, nextDueDateKey, displayLabel };
}

async function setTaskDueWithOrderLock(taskId, label, dueString, onApplied) {
  if (state.liveTodoist && !await ensureTaskOrderKnown("the next move", { lockHeld: true })) return;
  const task = tasks.find(item => item.id === taskId);
  if (!task) return;
  if (task.keydoCreatePromise) {
    showToast("Wait for task creation before changing its date");
    return;
  }
  const releaseAction = state.liveTodoist ? taskActionGate.acquire([task.id]) : () => {};
  if (!releaseAction) {
    showToast("Wait for the current task change to finish");
    return;
  }
  const previousLabel = task.due;
  const previousDueDateKey = task.dueDateKey;
  const previousClass = task.dueClass;
  const previousDayOrder = task.dayOrder;
  const previousHasTime = task.dueHasTime;
  const previousRecurring = task.recurring;
  const previousTodoistDue = task.todoistDue;
  const { chosenDate, nextDueDateKey, displayLabel } = dueChangeFor(label, dueString);
  const refusal = dueRefusal(task, { nextDueDateKey, displayLabel });
  if (refusal) {
    // Nothing is written: a repeating task keeps its repeat, and an earlier undo offer stands.
    showToast(refusal);
    releaseAction();
    return;
  }
  // A time of day is kept on the new day.
  const keptTime = dueKeepingTime(task.todoistDue, typeof previousDueDateKey === "string" ? previousDueDateKey.slice(0, 10) : null, nextDueDateKey, state.todoistTimeZone);
  if (keptTime?.refuse) {
    showToast("This task's time cannot be placed on that day here · move it in Todoist (O)");
    releaseAction();
    return;
  }
  const restorable = !task.recurring && !task.dueHasTime;
  exitKinds.set(task.id, !previousDueDateKey || !nextDueDateKey || nextDueDateKey > previousDueDateKey ? "later" : "sooner");
  applyTaskDueChange(task, displayLabel, nextDueDateKey, keptTime);
  onApplied?.({ previousDueDateKey, previousLabel, nextDueDateKey, displayLabel, changed: previousLabel !== displayLabel || previousDueDateKey !== nextDueDateKey, restorable });
  render();
  if (!state.liveTodoist) {
    showToast(`${label === "No date" ? "Due date cleared" : `Due ${displayLabel}`} · demo mode`);
    releaseAction();
    return;
  }
  showToast(`${label === "No date" ? "Due date cleared" : `Due ${displayLabel}`} · syncing to Todoist`);
  try {
    if (keptTime) await persistTaskMutation(task, "reschedule", { due: keptTime }, { lockHeld: true });
    else await persistTaskMutation(task, "update", chosenDate ? { due_date: chosenDate } : { due_string: dueString }, { lockHeld: true });
    const currentTask = tasks.find(item => item.id === task.id);
    if (currentTask) {
      applyTaskDueChange(currentTask, displayLabel, nextDueDateKey, keptTime);
      render();
    }
    const refreshed = await refreshOrMarkUncertain({ lockHeld: true });
    showToast(refreshed
      ? (keptTime ? "Saved to Todoist · same time of day" : "Saved to Todoist")
      : "Saved · Todoist order refresh unavailable");
  } catch {
    // A dropped response can follow a successful Todoist update. Reload
    // before deciding the date; if that also fails, the old day position
    // is no longer safe to present as current.
    const optimisticTask = tasks.find(item => item.id === task.id);
    if (optimisticTask) {
      optimisticTask.due = previousLabel;
      optimisticTask.dueDateKey = previousDueDateKey;
      optimisticTask.dueClass = previousClass;
      optimisticTask.dayOrder = previousDayOrder;
      optimisticTask.dueHasTime = previousHasTime;
      optimisticTask.recurring = previousRecurring;
      optimisticTask.todoistDue = previousTodoistDue;
    }
    reclaimSelection(task.id);
    render();
    const refreshed = await refreshOrMarkUncertain({ full: true, lockHeld: true });
    const currentTask = tasks.find(item => item.id === task.id);
    if (!refreshed && currentTask) {
      currentTask.due = previousLabel;
      currentTask.dueDateKey = previousDueDateKey;
      currentTask.dueClass = previousClass;
      currentTask.dayOrder = null;
      currentTask.dueHasTime = previousHasTime;
      currentTask.recurring = previousRecurring;
      currentTask.todoistDue = previousTodoistDue;
    }
    render();
    showToast(refreshed ? "Todoist update failed · list reloaded" : "Todoist update failed · sync unavailable; order is unknown");
  }
  releaseAction();
}

async function runBulk(kind) {
  const requestedIds = [...state.selected];
  if (["complete", "today", "clear"].includes(kind)) {
    return withTaskOrderLock(() => runBulkWithOrderLock(kind, requestedIds));
  }
  return runBulkWithOrderLock(kind, requestedIds);
}

function removeRequestedSelection(ids) {
  const currentAnchor = state.selectionAnchorId;
  state.selected = removeTaskSelectionIds(state.selected, new Set(ids));
  if (!state.selected.has(currentAnchor)) resetSelectionRange(state.selectedId);
}

function bulkLeftNote({ repeating, timed }) {
  return [repeating ? `${repeating} repeating task${repeating === 1 ? "" : "s"} left as ${repeating === 1 ? "it is" : "they are"}` : "", timed ? `${timed} with a time in another time zone left as ${timed === 1 ? "it is" : "they are"}` : ""].filter(Boolean).join(" · ");
}

async function runBulkWithOrderLock(kind, requestedIds) {
  const ids = requestedIds;
  if (!ids.length) return;
  let bulkLeft = { repeating: 0, timed: 0 };
  const bulkKeptTime = new Map();
  const requestedIdSet = new Set(ids);
  if (tasks.some(task => requestedIdSet.has(task.id) && task.keydoCreatePromise)) {
    showToast("Wait for task creation before applying bulk changes");
    return;
  }
  if (["complete", "today", "clear"].includes(kind) && state.orderMutationPending) {
    showToast("Wait for the current order change to finish");
    return;
  }
  // The selected root set depends on current parent links. Refresh while
  // holding the shared order lock so another Keydo client cannot have
  // changed the hierarchy since this selection was made.
  if (["complete", "today", "clear"].includes(kind) && state.liveTodoist && !await ensureTaskOrderKnown("the next move", { lockHeld: true })) return;
  let actionIds = ids;
  let affectedIds = new Set(ids);
  let subtreeIdsByRoot = new Map();
  let releaseTaskActions = () => {};
  if (kind === "complete") {
    actionIds = selectedTaskRoots(tasks, requestedIdSet, true, true);
    subtreeIdsByRoot = taskSubtreeIdsByRoot(tasks, actionIds);
    affectedIds = new Set([...subtreeIdsByRoot.values()].flatMap(subtree => [...subtree]));
    if (!actionIds.length) {
      removeRequestedSelection(ids);
      render();
      showToast("No active selected tasks to complete");
      return;
    }
    releaseTaskActions = state.liveTodoist ? taskActionGate.acquire(affectedIds) : () => {};
    if (!releaseTaskActions) {
      showToast("Wait for the current task change to finish");
      return;
    }
    if (state.liveTodoist && !await flushPendingTaskEdits(tasks.filter(task => affectedIds.has(task.id)))) {
      releaseTaskActions();
      showToast("Save pending edits before completing the selected tasks");
      return;
    }
  } else if (kind === "today" || kind === "clear") {
    actionIds = retainExistingTaskIds(tasks, ids);
    if (!actionIds.length) {
      removeRequestedSelection(ids);
      render();
      showToast("No selected tasks remain in Todoist");
      return;
    }
    // Leave out every repeating task, and anything the change would leave as it is.
    const todayDay = kind === "today" ? todayKey() : null;
    const byId = new Map(tasks.map(task => [task.id, task]));
    bulkLeft = { repeating: 0, timed: 0 };
    actionIds = actionIds.filter(id => {
      const task = byId.get(id);
      const refusal = task && dueRefusal(task, { nextDueDateKey: todayDay, displayLabel: kind === "today" ? "Today" : "No date" });
      if (refusal === REPEAT_REFUSAL) { bulkLeft.repeating += 1; return false; }
      if (refusal || kind === "clear") return !refusal;
      const kept = dueKeepingTime(task.todoistDue, typeof task.dueDateKey === "string" ? task.dueDateKey.slice(0, 10) : null, todayDay, state.todoistTimeZone);
      if (kept?.refuse) { bulkLeft.timed += 1; return false; }
      if (kept) bulkKeptTime.set(id, kept);
      return true;
    });
    if (!actionIds.length) {
      removeRequestedSelection(ids);
      render();
      showToast(bulkLeft.repeating || bulkLeft.timed ? `Nothing changed · ${bulkLeftNote(bulkLeft)}` : kind === "today" ? "Already due Today" : "No dates to clear");
      return;
    }
    affectedIds = new Set(actionIds);
    releaseTaskActions = state.liveTodoist ? taskActionGate.acquire(actionIds) : () => {};
    if (!releaseTaskActions) {
      showToast("Wait for the current task change to finish");
      return;
    }
  }
  clearUndo();
  const optimisticTasksById = new Map(tasks.map(task => [task.id, task]));
  const previous = new Map(tasks.filter(task => affectedIds.has(task.id)).map(task => [task.id, { due: task.due, dueDateKey: task.dueDateKey, dueClass: task.dueClass, dayOrder: task.dayOrder, dueHasTime: task.dueHasTime, recurring: task.recurring, todoistDue: task.todoistDue, completed: task.completed }]));
  if (kind === "today") actionIds.forEach(id => { const task = optimisticTasksById.get(id); if (task) applyTaskDueChange(task, "Today", todayKey(), bulkKeptTime.get(id) ?? null); });
  if (kind === "clear") actionIds.forEach(id => { const task = optimisticTasksById.get(id); if (task) applyTaskDueChange(task, "No date", null); });
  if (kind === "complete") {
    for (const id of actionIds) {
      const task = optimisticTasksById.get(id);
      if (!state.liveTodoist && task && !task.recurring) {
        const subtree = subtreeIdsByRoot.get(id);
        state.demoCompletionSnapshots.set(id, new Map(tasks.filter(item => subtree?.has(item.id)).map(item => [item.id, item.completed])));
      }
      if (task) { setTaskSubtreeCompletion(tasks, id, true, Boolean(task.recurring)); noteCompletion(id, true); }
    }
  }
  if (kind === "complete") removeRequestedSelection(ids);
  else {
    state.selected.clear();
    resetSelectionRange(state.selectedId);
  }
  if (!state.selected.size) state.bulkSelecting = false;
  render();
  if (!state.liveTodoist) {
    showToast(kind === "today" ? `Selected tasks moved to Today${bulkLeftNote(bulkLeft) ? ` · ${bulkLeftNote(bulkLeft)}` : ""} · demo mode` : kind === "clear" ? `Due dates cleared${bulkLeftNote(bulkLeft) ? ` · ${bulkLeftNote(bulkLeft)}` : ""} · demo mode` : "Selected tasks completed · demo mode");
    releaseTaskActions();
    return;
  }
  showToast("Saving selected tasks to Todoist…");
  let failed = 0;
  const failedIds = new Set();
  const savedIds = new Set();
  const requestTasksById = new Map(tasks.map(task => [task.id, task]));
  await Promise.all(actionIds.map(async id => {
    const task = requestTasksById.get(id);
    if (!task) return;
    try {
      if (kind === "today" && bulkKeptTime.has(id)) await persistTaskMutation(task, "reschedule", { due: bulkKeptTime.get(id) }, { lockHeld: true });
      else if (kind === "today") await persistTaskMutation(task, "update", { due_string: "today" }, { lockHeld: true });
      else if (kind === "clear") await persistTaskMutation(task, "update", { due_string: "no date" }, { lockHeld: true });
      else await persistTaskMutation(task, "complete", {}, { lockHeld: true });
      savedIds.add(id);
    } catch {
      failed += 1;
      failedIds.add(id);
    }
  }));
  // Sync snapshots can replace task objects while these writes wait their
  // turn. Reapply confirmed results to the current array before refreshing.
  const currentTasksById = new Map(tasks.map(task => [task.id, task]));
  const currentSubtreeIdsByRoot = kind === "complete"
    ? taskSubtreeIdsByRoot(tasks, actionIds)
    : subtreeIdsByRoot;
  for (const id of failedIds) {
    if (kind === "complete") noteCompletion(id, false);
    const rollbackIds = kind === "complete" ? currentSubtreeIdsByRoot.get(id) ?? [] : [id];
    for (const rollbackId of rollbackIds) {
      const currentTask = currentTasksById.get(rollbackId);
      const prev = previous.get(rollbackId);
      if (currentTask && prev) Object.assign(currentTask, prev);
    }
  }
  if (kind === "complete") {
    // Restore recurring roots first, then reapply successful ordinary
    // descendant completions. Request completion order is nondeterministic.
    for (const id of savedIds) {
      if (!currentTasksById.get(id)?.recurring) continue;
      for (const descendantId of currentSubtreeIdsByRoot.get(id) ?? []) {
        const currentTask = currentTasksById.get(descendantId);
        const previousTask = previous.get(descendantId);
        if (currentTask && previousTask) currentTask.completed = previousTask.completed;
      }
    }
    for (const id of savedIds) {
      if (currentTasksById.get(id)?.recurring) continue;
      for (const descendantId of currentSubtreeIdsByRoot.get(id) ?? []) {
        const currentTask = currentTasksById.get(descendantId);
        if (currentTask) currentTask.completed = true;
      }
    }
  } else {
    for (const id of savedIds) {
      const currentTask = currentTasksById.get(id);
      if (!currentTask) continue;
      applyTaskDueChange(currentTask, kind === "today" ? "Today" : "No date", dueDateKeyForRelativeLabel(kind === "today" ? "Today" : "No date", new Date(), state.todoistTimeZone), kind === "today" ? bulkKeptTime.get(id) ?? null : null);
    }
  }
  const refreshed = await refreshOrMarkUncertain({ full: failed > 0, lockHeld: true });
  if (!refreshed && failedIds.size && (kind === "today" || kind === "clear")) {
    const tasksById = new Map(tasks.map(task => [task.id, task]));
    for (const id of failedIds) {
      const currentTask = tasksById.get(id);
      if (currentTask) currentTask.dayOrder = null;
    }
  }
  render();
  const left = (kind === "today" || kind === "clear") && bulkLeftNote(bulkLeft) ? ` · ${bulkLeftNote(bulkLeft)}` : "";
  showToast((failed ? `Saved ${actionIds.length - failed} · ${failed} failed · reverted` : refreshed ? `Saved ${actionIds.length} to Todoist` : `Saved ${actionIds.length} · list refresh unavailable`) + left);
  releaseTaskActions();
}

async function moveTaskToProject(projectId) {
  if (state.selectedId) exitKinds.set(state.selectedId, "later");
  const requestedTaskId = state.selectedId;
  return withTaskOrderLock(() => moveTaskToProjectWithLock(projectId, requestedTaskId));
}

async function moveTaskToProjectWithLock(projectId, requestedTaskId) {
  if (state.orderMutationPending) {
    showToast("Wait for the current order change to finish");
    return;
  }
  if (!await ensureTaskOrderKnown("the next move", { lockHeld: true })) return;
  if (state.orderMutationPending) {
    showToast("Wait for the current order change to finish");
    return;
  }
  if (!isCurrentTaskSelection(tasks, requestedTaskId, state.selectedId)) {
    showToast("Move cancelled · selected task changed during sync");
    return;
  }
  const task = tasks.find(item => item.id === requestedTaskId);
  if (!task) return;
  if (task.keydoCreatePromise) {
    showToast("Wait for task creation before moving it to another project");
    return;
  }
  const projectName = state.projectsById.get(projectId)?.name;
  if (!projectName) {
    showToast("Unknown project");
    return;
  }
  if (task.projectId === projectId) {
    showToast(`Already in ${projectName}`);
    return;
  }
  await executeStructuralMove({
    task,
    destination: { project_id: projectId },
    lockIds: taskSubtreeIds(tasks, task.id),
    demoMessage: `Moved to ${projectName} · demo mode`,
    syncingMessage: `Moving to ${projectName} · syncing to Todoist`,
    focusAfter: false,
    reclaimOnFail: true,
    applyOptimistic: () => {
      const dest = state.projectsById.get(projectId);
      tasks = orderTaskTree(applyProjectTaskMove(tasks, task.id, projectId, projectName, dest?.orderKey ?? null, dest?.childOrder ?? null, dest?.parentId ?? null));
    }
  });
}

function moveModeTargets() {
  return validTaskNestTargets(tasks, state.moveFromId, visibleTasks());
}

async function enterMoveMode() {
  if (sortBlocksStructuralMove()) return;
  const requestedTaskId = state.selectedId;
  if (!canEditTaskOrder()) {
    showToast("Press R to open this task's complete project list, then retry");
    return;
  }
  if (state.orderMutationPending) {
    showToast("Wait for the current order change to finish");
    return;
  }
  if (!await ensureTaskOrderKnown()) return;
  if (!canEditTaskOrder()) {
    showToast("Press R to open this task's complete project list, then retry");
    return;
  }
  if (!isCurrentTaskSelection(tasks, requestedTaskId, state.selectedId)) {
    showToast("Move mode cancelled · selected task changed during sync");
    return;
  }
  const task = tasks.find(item => item.id === requestedTaskId);
  if (!task) return;
  if (task.keydoCreatePromise) {
    showToast("Wait for task creation before entering move mode");
    return;
  }
  state.moveFromId = task.id;
  state.moveTargetId = moveModeTargets()[0]?.id ?? null;
  state.selectedId = state.moveTargetId ?? task.id;
  resetSelectionRange(state.selectedId);
  render();
  focusSelectedTask();
  showToast("Move mode · ↑↓ pick a parent · Enter drops · Esc cancels");
}

function exitMoveMode() {
  state.moveFromId = null;
  state.moveTargetId = null;
  resetSelectionRange(state.selectedId);
  render();
}

async function confirmMoveMode() {
  const requestedSourceId = state.moveFromId;
  const requestedTargetId = state.moveTargetId;
  return withTaskOrderLock(() => confirmMoveModeWithLock(requestedSourceId, requestedTargetId));
}

async function confirmMoveModeWithLock(requestedSourceId, requestedTargetId) {
  if (!canEditTaskOrder()) {
    exitMoveMode();
    showToast("Press R to open this task's complete project list, then retry");
    return;
  }
  if (state.orderMutationPending) {
    exitMoveMode();
    showToast("Wait for the current order change to finish");
    return;
  }
  if (!await ensureTaskOrderKnown("the next move", { lockHeld: true })) return;
  if (state.orderMutationPending) {
    exitMoveMode();
    showToast("Wait for the current order change to finish");
    return;
  }
  if (!canEditTaskOrder()) {
    exitMoveMode();
    showToast("Press R to open this task's complete project list, then retry");
    return;
  }
  if (state.moveFromId !== requestedSourceId || state.moveTargetId !== requestedTargetId) {
    exitMoveMode();
    showToast("Move cancelled · task changed during sync");
    return;
  }
  const task = tasks.find(item => item.id === requestedSourceId);
  const target = tasks.find(item => item.id === requestedTargetId);
  if (!task || !target || !visibleTasks().some(item => item.id === requestedSourceId) || !moveModeTargets().some(item => item.id === requestedTargetId)) {
    exitMoveMode();
    showToast("Move cancelled · the source or target is no longer visible");
    return;
  }
  state.moveFromId = null;
  state.moveTargetId = null;
  if (!canNestTask(tasks, task.id, target.id)) {
    render();
    showToast("Move cancelled · the target is no longer valid");
    return;
  }
  if (task.keydoCreatePromise || target.keydoCreatePromise) {
    showToast("Wait for task creation before changing the hierarchy");
    return;
  }
  await executeStructuralMove({
    task,
    destination: { parent_id: target.id },
    lockIds: [...taskSubtreeIds(tasks, task.id), target.id],
    demoMessage: `Moved under “${target.title}” · demo mode`,
    syncingMessage: `Moving under “${target.title}” · syncing to Todoist`,
    applyOptimistic: () => { tasks = orderTaskTree(applyTaskHierarchyMove(tasks, task.id, target.id)); },
    beforeRender: () => {
      state.selectedId = task.id;
      resetSelectionRange(task.id);
    },
    revertBeforeRefresh: false
  });
}

function runCommand(action) {
  closeModals();
  if (action.startsWith("view:")) { setView(action.slice(5)); return; }
  if (action.startsWith("project:")) {
    const projectId = action.slice(8);
    const project = state.projectsById.get(projectId);
    if (project) setView("project", project.name, project.id);
    else setView("project", projectId, null);
    return;
  }
  if (action.startsWith("workspace:")) { switchWorkspace(action.slice(10)); return; }
  if (action === "task:today") { setTaskDue("Today", "today"); return; }
  if (action === "task:date") { openDueChooser(); return; }
  if (action === "sort:choose") { openSortChooser(); return; }
  if (action.startsWith("sort:")) { applySortChoice(action.slice(5)); return; }
  if (action === "task:subtask") { focusSubtaskComposer(); return; }
  if (action === "task:tomorrow") { setTaskDue("Tomorrow", "tomorrow"); return; }
  if (action === "task:clear") { setTaskDue("No date", "no date"); return; }
  if (action === "task:priority-up") { changePriority(1); return; }
  if (action === "task:priority-down") { changePriority(-1); return; }
  if (action === "task:complete") { if (state.detailEditing) completeFromDetail(); else toggleComplete(state.selectedId); return; }
  if (action === "task:reorder-view") { openProjectForReorder(); return; }
  if (action === "task:delete") { openDeleteConfirmation(); return; }
  if (action === "task:edit") { enterDetail(); return; }
  if (action === "task:open") { openTaskInTodoist(); return; }
  if (action === "task:attach") { showToast("Copy a screenshot, then press Ctrl+V"); return; }
  if (action === "task:moveto") { openCommands("moveto"); return; }
  if (action === "task:nest") { enterMoveMode(); return; }
  if (action.startsWith("moveto:")) { moveTaskToProject(action.slice(7)); return; }
  if (action === "bulk:today") { runBulk("today"); return; }
  if (action === "bulk:clear") { runBulk("clear"); return; }
  if (action === "bulk:complete") { runBulk("complete"); return; }
  if (action === "undo") { void undoLast(); return; }
  if (action === "theme") { toggleTheme(); return; }
  if (action === "sound") { toggleSound(); return; }
  if (action === "help") openHelp();
}

function taskImages(task) {
  if (!task) return [];
  const synced = Array.isArray(task.attachments) ? task.attachments : [];
  const pending = task.attachment?.data && !task.attachment.commentId ? [task.attachment] : [];
  const legacy = task.attachment?.commentId && !synced.some(image => image.commentId === task.attachment.commentId) ? [task.attachment] : [];
  return [...synced, ...legacy, ...pending];
}

function attachmentSrcFor(image) {
  if (!image) return "";
  if (typeof image.data === "string" && image.data.startsWith("data:image/")) return image.data;
  // Todoist file URLs require authorization, which a bare <img> cannot
  // send, so remote images load through the same-origin proxy instead.
  if (typeof image.url === "string" && image.url.startsWith("https://")) return `/api/todoist/files?url=${encodeURIComponent(image.url)}`;
  return "";
}

async function removeAttachment(commentId) {
  const task = currentTask();
  const images = taskImages(task);
  const image = images.find(item => (item.commentId || "local") === commentId);
  if (!task || !image) return;
  const taskId = task.id;
  const releaseAction = state.liveTodoist && image.commentId ? taskActionGate.acquire([task.id]) : () => {};
  if (!releaseAction) {
    showToast("Wait for the current task change to finish");
    return;
  }
  clearUndo();
  removeTaskImageAttachment(tasks, taskId, commentId);
  render();
  if (!image.commentId || !state.liveTodoist) {
    showToast("Attachment removed locally");
    releaseAction();
    return;
  }
  try {
    const response = await withLockedTodoistWrite(() => syncCoordinator.withMutation(() => todoistFetch(`/api/todoist/comments/${encodeURIComponent(image.commentId)}`, { method: "DELETE" }, true)));
    if (!response.ok) throw new Error("Attachment removal failed");
    removeTaskImageAttachment(tasks, taskId, image.commentId);
    render();
    const refreshed = await refreshOrMarkUncertain({ full: true });
    showToast(refreshed ? "Attachment removed from Todoist" : "Attachment removed · sync refresh unavailable");
  } catch {
    const refreshed = await refreshOrMarkUncertain({ full: true });
    if (!refreshed) addTaskImageAttachment(tasks, taskId, image);
    render();
    showToast(refreshed ? "Attachment state reloaded from Todoist" : "Removal uncertain · attachment restored locally");
  } finally {
    releaseAction();
  }
}

async function compressImageForUpload(file) {
  const limit = Math.floor(4.5 * 1024 * 1024);
  if (file.size <= limit) return { blob: file, name: file.name || "pasted-screenshot.png", type: file.type };
  let bitmap;
  try {
    bitmap = await createImageBitmap(file);
    const encode = (maxDim, quality) => new Promise(resolve => {
      const scale = Math.min(1, maxDim / Math.max(bitmap.width, bitmap.height));
      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.round(bitmap.width * scale));
      canvas.height = Math.max(1, Math.round(bitmap.height * scale));
      canvas.getContext("2d").drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      canvas.toBlob(result => resolve(result), "image/jpeg", quality);
    });
    for (const [maxDim, quality] of [[1920, 0.85], [1920, 0.7], [1920, 0.55], [1280, 0.7]]) {
      const blob = await encode(maxDim, quality);
      if (blob && blob.size <= limit) {
        const base = (file.name || "pasted-screenshot").replace(/\.\w+$/, "");
        return { blob, name: `${base}.jpg`, type: "image/jpeg" };
      }
    }
  } catch {
    // Fall through to the original file; the server validates size.
  } finally {
    bitmap?.close();
  }
  return { blob: file, name: file.name || "pasted-screenshot.png", type: file.type };
}

function attachImage(file) {
  if (!validateImageFile(file)) return;
  const task = currentTask();
  if (!task) return;
  clearUndo();
  const taskId = task.id;
  if (task.keydoCreatePromise) {
    showToast("Wait for task creation before attaching an image");
    return;
  }
  const reader = new FileReader();
  reader.addEventListener("load", async () => {
    if (!state.liveTodoist) {
      setTaskAttachment(tasks, taskId, { name: file.name || "pasted-screenshot.png", type: file.type, data: reader.result });
      render();
      showToast("Screenshot attached locally · demo mode");
      return;
    }
    const releaseAction = taskActionGate.acquire([task.id]);
    if (!releaseAction) {
      showToast("Wait for the current task change to finish");
      return;
    }
    const knownCommentIds = new Set(taskImages(tasks.find(item => item.id === taskId)).map(image => image.commentId).filter(Boolean));
    const localAttachment = { name: file.name || "pasted-screenshot.png", type: file.type, data: reader.result };
    setTaskAttachment(tasks, taskId, localAttachment);
    render();
    showToast("Screenshot attached · uploading to Todoist…");
    try {
      await uploadTaskAttachment(taskId, file, reader.result, { handle404: true });
      render();
      showToast("Screenshot saved to Todoist");
    } catch (error) {
      releaseAction();
      await refreshOrMarkUncertain({ full: true });
      const currentTask = tasks.find(item => item.id === taskId);
      const saved = taskImages(currentTask).some(image => image.commentId && !knownCommentIds.has(image.commentId));
      if (currentTask && !saved) setTaskAttachment(tasks, taskId, localAttachment);
      render();
      showToast(saved
        ? "Screenshot saved to Todoist"
        : error instanceof Error ? error.message : "Upload failed · kept locally");
    } finally {
      releaseAction();
    }
  });
  reader.addEventListener("error", () => showToast("Screenshot could not be read"));
  reader.readAsDataURL(file);
}

taskList.addEventListener("click", event => {
  const createFromSearch = event.target.closest("[data-create-search]");
  if (createFromSearch) { openQuickCapture(state.query.trim()); return; }
  if (state.moveFromId) {
    const row = event.target.closest("[data-task-id]");
    if (!row) return;
    const targetId = row.dataset.taskId;
    if (!moveModeTargets().some(task => task.id === targetId)) {
      showToast("Choose a valid parent for this task");
      return;
    }
    state.moveTargetId = targetId;
    state.selectedId = targetId;
    resetSelectionRange(targetId);
    render();
    focusSelectedTask();
    return;
  }
  const complete = event.target.closest("[data-complete]");
  const select = event.target.closest("[data-select]");
  const collapse = event.target.closest("[data-collapse]");
  const row = event.target.closest("[data-task-id]");
  if (collapse) { setTaskCollapsed(collapse.dataset.collapse, !state.collapsed.has(collapse.dataset.collapse)); return; }
  if (complete) { toggleComplete(complete.dataset.complete); return; }
  if (select) { toggleSelection(select.dataset.select); return; }
  if (row) selectTask(row.dataset.taskId);
});

document.querySelectorAll("[data-view]").forEach(button => button.addEventListener("click", () => {
  setView(button.dataset.view);
}));
document.getElementById("view-jump").addEventListener("click", () => openCommands("goto"));

searchInput.addEventListener("focus", () => {
  if (!state.detailEditing) return;
  state.detailEditing = false;
  state.detailReturnId = null;
  render();
});
searchInput.addEventListener("input", event => { state.query = event.target.value; resetSelectionRange(state.selectedId); render(); });
function clearSearch() {
  state.query = "";
  searchInput.value = "";
  searchInput.blur();
  resetSelectionRange(state.selectedId);
  render();
  focusSelectedTask(false);
}
searchInput.addEventListener("keydown", event => {
  if (event.key !== "ArrowDown" && event.key !== "ArrowUp" && event.key !== "Enter") return;
  const results = visibleTasks();
  if (!results.length) return;
  event.preventDefault();
  document.body.classList.add("keyboard-navigation");
  state.selectedId = event.key === "ArrowUp" ? results[results.length - 1].id : results[0].id;
  resetSelectionRange(state.selectedId);
  render();
  focusSelectedTask();
});
document.addEventListener("pointermove", () => document.body.classList.remove("keyboard-navigation"), { passive: true });
function clearBulkSelection() {
  state.selected.clear();
  state.bulkSelecting = false;
  resetSelectionRange(state.selectedId);
}

document.getElementById("bulk-button").addEventListener("click", () => {
  const cancelling = state.bulkSelecting || state.selected.size > 0;
  if (cancelling) clearBulkSelection();
  else state.bulkSelecting = true;
  render();
  if (cancelling) focusSelectedTask(false);
});
document.getElementById("bulk-clear").addEventListener("click", () => { clearBulkSelection(); render(); focusSelectedTask(false); });
document.getElementById("bulk-clear-dates").addEventListener("click", () => runBulk("clear"));
document.getElementById("bulk-complete").addEventListener("click", () => runBulk("complete"));
document.getElementById("bulk-today").addEventListener("click", () => runBulk("today"));
document.getElementById("close-detail").addEventListener("click", leaveDetail);
document.getElementById("complete-detail").addEventListener("click", () => completeFromDetail());
document.getElementById("toggle-notes-width").addEventListener("click", () => {
  state.notesPreviewOverride = document.getElementById("notes-preview").hidden;
  updateNotesPresentation();
});
document.getElementById("open-todoist").addEventListener("click", () => runCommand("task:open"));
document.getElementById("description-editor").addEventListener("input", event => { const task = currentTask(); if (!task) return; task.description = event.target.value; document.getElementById("description-preview").innerHTML = renderMarkdown(event.target.value); updateNotesPresentation(); queueTaskUpdate(task, { description: task.description }); });
document.getElementById("detail-title-input").addEventListener("input", event => { const task = currentTask(); if (!task) return; task.title = event.target.value; document.getElementById("detail-title").textContent = event.target.value; const rowTitle = queryTaskRow(task.id)?.querySelector(".task-title"); if (rowTitle) { rowTitle.textContent = task.title; rowTitle.title = task.title; } queueTaskUpdate(task, { content: task.title }); });
document.getElementById("subtask-list").addEventListener("click", event => {
  const check = event.target.closest("[data-complete-subtask]");
  if (check) { void toggleComplete(check.dataset.completeSubtask); return; }
  const subtask = event.target.closest("[data-subtask]");
  if (subtask) openSubtask(subtask.dataset.subtask);
});
document.getElementById("subtask-create-form").addEventListener("submit", event => {
  event.preventDefault();
  createDetailSubtask();
});
document.getElementById("subtask-create-input").addEventListener("keydown", event => {
  if (event.key !== "ArrowUp") return;
  const subtasks = document.querySelectorAll("#subtask-list [data-subtask]");
  const last = subtasks[subtasks.length - 1];
  if (!last) return;
  event.preventDefault();
  document.body.classList.add("keyboard-navigation");
  last.focus();
});
document.getElementById("preview-media").addEventListener("click", event => {
  const task = currentTask();
  const view = event.target.closest("[data-view-attachment]");
  const remove = event.target.closest("[data-remove-attachment]");
  if (view) {
    const image = taskImages(task).find(item => (item.commentId || "local") === view.dataset.viewAttachment);
    const src = attachmentSrcFor(image);
    if (src) window.open(src, "_blank", "noopener");
  }
  if (remove && task) removeAttachment(remove.dataset.removeAttachment);
});
document.getElementById("capture-button").addEventListener("click", () => openQuickCapture());
document.getElementById("capture-cancel").addEventListener("click", closeQuickCapture);
document.getElementById("capture-save").addEventListener("click", createSmartTask);
document.getElementById("capture-exact").addEventListener("click", createQuickTask);
document.getElementById("capture-remove-image").addEventListener("click", () => { state.captureAttachment = null; renderCaptureAttachment(); captureInput.focus(); });
captureInput.addEventListener("input", updateCapturePreview);
captureInput.addEventListener("keydown", event => { if (event.key === "Enter") { event.preventDefault(); createSmartTask(); } });
commandSearch.addEventListener("input", renderCommands);
commandList.addEventListener("click", event => { const command = event.target.closest("[data-command]"); if (command) runCommand(command.dataset.command); });
commandBackdrop.addEventListener("click", event => { if (event.target === commandBackdrop) closeModals(); });
helpBackdrop.addEventListener("click", event => { if (event.target === helpBackdrop) closeHelp(); });
document.getElementById("help-button").addEventListener("click", openHelp);
document.getElementById("commands-button").addEventListener("click", () => openCommands());
window.addEventListener("resize", fitNotesEditor);
window.addEventListener("beforeunload", event => {
  if (!state.liveTodoist) return;
  const hasUnsaved = tasks.some(task => !task.keydoDeleted && (Object.keys(task.keydoPendingUpdates || {}).length > 0 || Object.keys(task.keydoSendingUpdates || {}).length > 0));
  if (!hasUnsaved) return;
  event.preventDefault();
  event.returnValue = "";
});
dueBackdrop.addEventListener("click", event => {
  const day = event.target.closest("[data-cal-date]");
  if (day) { dueSpecificInput.value = day.dataset.calDate; void applyDueChoice("date"); return; }
  const choice = event.target.closest("[data-due-choice]");
  if (choice) void applyDueChoice(choice.dataset.dueChoice);
  else if (event.target === dueBackdrop) closeDueChooser();
});
document.getElementById("due-cancel").addEventListener("click", closeDueChooser);
deleteCancel.addEventListener("click", closeDeleteConfirmation);
deleteConfirm.addEventListener("click", () => { void deleteSelectedTask(); });
deleteBackdrop.addEventListener("click", event => { if (event.target === deleteBackdrop) closeDeleteConfirmation(); });
sortBackdrop.addEventListener("click", event => {
  const choice = event.target.closest("[data-sort-choice]");
  if (choice) applySortChoice(choice.dataset.sortChoice);
  else if (event.target === sortBackdrop) closeSortChooser();
});
document.getElementById("sort-cancel").addEventListener("click", closeSortChooser);
document.getElementById("view-sort").addEventListener("click", openSortChooser);
dueSpecificForm.addEventListener("submit", event => { event.preventDefault(); void applyDueChoice("date"); });

commandSearch.addEventListener("keydown", event => {
  const matches = commandMatches();
  if (event.key === "ArrowDown") { event.preventDefault(); state.commandIndex = Math.min(state.commandIndex + 1, matches.length - 1); renderCommands(); }
  if (event.key === "ArrowUp") { event.preventDefault(); state.commandIndex = Math.max(state.commandIndex - 1, 0); renderCommands(); }
  if (event.key === "PageDown") { event.preventDefault(); state.commandIndex = Math.min(state.commandIndex + 8, matches.length - 1); renderCommands(); }
  if (event.key === "PageUp") { event.preventDefault(); state.commandIndex = Math.max(state.commandIndex - 8, 0); renderCommands(); }
  if (event.key === "Enter" && matches[state.commandIndex]) {
    event.preventDefault();
    runCommand(matches[state.commandIndex].action);
  }
});

function stepFocus(elements, delta) {
  if (!elements.length) return;
  const index = Math.max(0, elements.indexOf(document.activeElement));
  elements[(index + delta + elements.length) % elements.length].focus();
}

document.addEventListener("keydown", event => {
  if (event.defaultPrevented) return;
  if (state.booting) {
    event.preventDefault();
    return;
  }
  const target = event.target;
  const typing = target.matches("input, textarea");
  if (["ArrowUp", "ArrowDown", "PageUp", "PageDown"].includes(event.key) && !typing) document.body.classList.add("keyboard-navigation");
  if (deleteBackdrop.classList.contains("visible")) {
    if (event.key === "Escape") { event.preventDefault(); closeDeleteConfirmation(); return; }
    if (event.key === "Enter") {
      event.preventDefault();
      if (document.activeElement === deleteConfirm) void deleteSelectedTask();
      else closeDeleteConfirmation();
      return;
    }
    if (event.key === "Tab") {
      event.preventDefault();
      if (document.activeElement === deleteCancel) deleteConfirm.focus();
      else deleteCancel.focus();
      return;
    }
    return;
  }
  if (dueBackdrop.classList.contains("visible")) {
    if (event.key === "Escape") { event.preventDefault(); closeDueChooser(); return; }
    if (event.key === "Tab") {
      event.preventDefault();
      const controls = [...dueBackdrop.querySelectorAll("button, input")].filter(element => element.getClientRects().length);
      const index = controls.indexOf(document.activeElement);
      controls[(index + (event.shiftKey ? -1 : 1) + controls.length) % controls.length].focus();
      return;
    }
    if (target === dueSpecificInput && !event.altKey && !event.ctrlKey && !event.metaKey) {
      // In the date field the arrows walk the calendar: a day, a week, or a month at a time.
      const days = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 }[event.key];
      const months = { PageUp: -1, PageDown: 1 }[event.key];
      if (days || months) { event.preventDefault(); moveDueCalendar(days ?? 0, months ?? 0); return; }
    }
    if (!typing && !event.altKey && !event.ctrlKey && !event.metaKey) {
      const choices = [...dueBackdrop.querySelectorAll("[data-due-choice]")];
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        event.preventDefault();
        stepFocus(choices, event.key === "ArrowDown" ? 1 : -1);
      } else {
        const choice = event.key === "ArrowRight" && document.activeElement?.dataset?.dueChoice === "specific"
          ? "specific"
          : { t: "today", y: "tomorrow", w: "nextweek", d: "specific", c: "clear" }[event.key.toLowerCase()];
        if (choice) { event.preventDefault(); void applyDueChoice(choice); }
      }
    }
    return;
  }
  if (sortBackdrop.classList.contains("visible")) {
    if (event.key === "Escape") { event.preventDefault(); closeSortChooser(); return; }
    if (event.key === "Tab") { event.preventDefault(); return; }
    if (!event.altKey && !event.ctrlKey && !event.metaKey) {
      const choices = [...sortBackdrop.querySelectorAll("[data-sort-choice]")];
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        event.preventDefault();
        stepFocus(choices, event.key === "ArrowDown" ? 1 : -1);
      } else if (event.key === "Enter") {
        event.preventDefault();
        const choice = document.activeElement?.closest?.("[data-sort-choice]");
        if (choice) applySortChoice(choice.dataset.sortChoice);
      } else {
        const choice = { d: "due", p: "priority", t: "title", j: "project", a: "added", m: "default", r: "reverse" }[event.key.toLowerCase()];
        if (choice) { event.preventDefault(); applySortChoice(choice); }
      }
    }
    return;
  }
  if (state.captureOpen || commandBackdrop.classList.contains("visible") || helpBackdrop.classList.contains("visible")) {
    if (event.key === "Escape") {
      event.preventDefault();
      if (helpBackdrop.classList.contains("visible")) closeHelp();
      else if (commandBackdrop.classList.contains("visible")) {
        closeModals();
      } else closeQuickCapture();
    } else if (helpBackdrop.classList.contains("visible") && event.key === "?") {
      event.preventDefault();
      closeHelp();
    } else if (helpBackdrop.classList.contains("visible") && (event.key === "ArrowLeft" || event.key === "ArrowRight")) {
      event.preventDefault();
      helpContext = event.key === "ArrowLeft" ? "list" : "detail";
      renderKeyMap();
    } else if (event.key === "Tab" && helpBackdrop.classList.contains("visible")) {
      event.preventDefault();
      helpDialog.focus({ preventScroll: true });
    } else if (event.key === "Tab" && commandBackdrop.classList.contains("visible")) {
      event.preventDefault();
      commandSearch.focus();
    }
    return;
  }
  if (state.moveFromId && event.key === "Escape") { event.preventDefault(); exitMoveMode(); focusSelectedTask(false); return; }
  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k") { event.preventDefault(); openCommands(); return; }
  if (event.key === "Escape") {
    if (state.detailEditing && typing) {
      event.preventDefault();
      detailPane.focus({ preventScroll: true });
      return;
    }
    if (state.detailEditing) { event.preventDefault(); leaveDetail(); return; }
    if (target === searchInput) {
      event.preventDefault();
      if (state.query) clearSearch();
      else { target.blur(); focusSelectedTask(false); }
      return;
    }
    if (typing) { event.preventDefault(); target.blur(); return; }
    if (state.selected.size || state.bulkSelecting) { event.preventDefault(); clearBulkSelection(); render(); focusSelectedTask(false); return; }
    if (state.query) { event.preventDefault(); clearSearch(); return; }
    const row = queryTaskRow(state.selectedId);
    if (row) row.focus({ preventScroll: true });
    return;
  }
  if (event.altKey && !event.ctrlKey && !event.metaKey && state.detailEditing) {
    const altKey = event.key.toLowerCase();
    if (altKey === "d") { event.preventDefault(); openDueChooser(); return; }
    if (altKey === "t") { event.preventDefault(); focusDetailTitle(); return; }
    if (altKey === "n") { event.preventDefault(); focusDetailNotes(); return; }
    if (altKey === "s") { event.preventDefault(); if (event.shiftKey) focusFirstSubtask(); else focusSubtaskComposer(); return; }
    if (altKey === "c") { event.preventDefault(); completeFromDetail(); return; }
  }
  if (typing) {
    if (event.ctrlKey && event.key === "Enter") { event.preventDefault(); saveDescription(); }
    else if (state.detailEditing && event.key === "Tab" && event.shiftKey && !event.ctrlKey && !event.metaKey && !event.altKey && target.id === "detail-title-input") {
      event.preventDefault();
      detailPane.focus({ preventScroll: true });
    }
    return;
  }
  if (event.ctrlKey || event.metaKey) {
    // The browser keeps its own shortcuts (copy, reload, zoom). Undo is the one Keydo takes.
    if (event.key.toLowerCase() === "z" && !event.shiftKey && !event.altKey) { event.preventDefault(); void undoLast(); }
    return;
  }
  if (state.moveFromId) {
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      const targets = moveModeTargets();
      const current = Math.max(0, targets.findIndex(task => task.id === state.moveTargetId));
      const next = Math.max(0, Math.min(targets.length - 1, current + (event.key === "ArrowDown" ? 1 : -1)));
      state.moveTargetId = targets[next]?.id ?? null;
      state.selectedId = state.moveTargetId;
      render();
      focusSelectedTask();
      return;
    }
    if (event.key === "Enter") { event.preventDefault(); confirmMoveMode(); return; }
    return;
  }
  if (event.altKey && event.key === "ArrowDown") { event.preventDefault(); moveHierarchy("down"); return; }
  if (event.altKey && event.key === "ArrowUp") { event.preventDefault(); moveHierarchy("up"); return; }
  if (event.altKey && event.key === "ArrowRight") { event.preventDefault(); moveHierarchy("right"); return; }
  if (event.altKey && event.key === "ArrowLeft") { event.preventDefault(); moveHierarchy("left"); return; }
  if (event.altKey) return;
  if (event.key === "?") { event.preventDefault(); openHelp(); return; }
  if (event.key.toLowerCase() === "g") { event.preventDefault(); openCommands("goto"); return; }
  if (event.key.toLowerCase() === "z") { event.preventDefault(); void undoLast(); return; }
  if (event.key.toLowerCase() === "b" && !state.detailEditing) { event.preventDefault(); openSortChooser(); return; }
  if (event.key.toLowerCase() === "r" && !state.detailEditing) { event.preventDefault(); openProjectForReorder(); return; }
  if (event.key === "/") {
    event.preventDefault();
    if (state.detailEditing) { state.detailEditing = false; state.detailReturnId = null; render(); }
    searchInput.focus();
    searchInput.select();
    return;
  }
  if (event.key.toLowerCase() === "n" && state.detailEditing) { event.preventDefault(); focusDetailNotes(); return; }
  if (event.key.toLowerCase() === "n") { event.preventDefault(); openQuickCapture(); return; }
  if (event.key.toLowerCase() === "t" && state.detailEditing) {
    if (!event.shiftKey) { event.preventDefault(); focusDetailTitle(); }
    return;
  }
  if (event.key.toLowerCase() === "t") { event.preventDefault(); runCommand(event.shiftKey ? "task:tomorrow" : "task:today"); return; }
  if (event.key.toLowerCase() === "c" && state.detailEditing) { event.preventDefault(); completeFromDetail(); return; }
  if (event.key.toLowerCase() === "c") { event.preventDefault(); runCommand("task:clear"); return; }
  if (event.key.toLowerCase() === "d") { event.preventDefault(); openDueChooser(); return; }
  if (event.key.toLowerCase() === "s") {
    event.preventDefault();
    if (event.shiftKey) { if (currentTask()) { if (!state.detailEditing) enterDetail(); focusFirstSubtask(); } }
    else focusSubtaskComposer();
    return;
  }
  if (event.key.toLowerCase() === "e") { event.preventDefault(); enterDetail(); return; }
  if (event.key.toLowerCase() === "o") { event.preventDefault(); runCommand("task:open"); return; }
  if (event.key === "M" && !state.detailEditing) { event.preventDefault(); enterMoveMode(); return; }
  if (event.key.toLowerCase() === "m") { event.preventDefault(); openCommands("moveto"); return; }
  if (event.key.toLowerCase() === "a") { event.preventDefault(); runCommand("task:attach"); return; }
  if (event.key === "+" || event.key === "=") { event.preventDefault(); changePriority(1); return; }
  if (event.key === "-" || event.key === "_") { event.preventDefault(); changePriority(-1); return; }
  if (state.detailEditing && (event.key === "ArrowDown" || event.key === "ArrowUp") && target.closest("#subtask-list")) {
    event.preventDefault();
    const items = [...document.querySelectorAll("#subtask-list [data-subtask]")];
    const current = items.indexOf(document.activeElement);
    if (event.key === "ArrowDown" && current === items.length - 1) {
      document.getElementById("subtask-create-input").focus();
      return;
    }
    const nextIndex = Math.max(0, Math.min(items.length - 1, current + (event.key === "ArrowDown" ? 1 : -1)));
    const next = items[nextIndex];
    if (next) next.focus();
    return;
  }
  if (state.detailEditing && event.key === "Enter") {
    const subtask = target.closest("#subtask-list [data-subtask]");
    if (subtask) {
      event.preventDefault();
      openSubtask(subtask.dataset.subtask);
      return;
    }
  }
  if (state.detailEditing && event.key === "ArrowLeft" && !event.altKey && parentOfCurrentTask()) {
    // From a subtask, back up to the task it belongs to, however it was reached.
    event.preventDefault();
    const parent = parentOfCurrentTask();
    state.detailReturnId = tasks.some(task => task.id === parent.parentId) ? parent.parentId : null;
    state.selectedId = parent.id;
    render();
    detailPane.focus({ preventScroll: true });
    return;
  }
  if (state.detailEditing && event.key === "Tab" && event.shiftKey && !event.altKey) {
    event.preventDefault();
    leaveDetail();
    return;
  }
  if (state.detailEditing) return;
  if (event.key === "Tab" && !event.shiftKey && !event.altKey) {
    if (state.view !== "completed" && !state.selected.size && currentTask()) {
      event.preventDefault();
      enterDetail();
    }
    return;
  }
  if (VIEW_KEYS[event.key] && !event.altKey) { event.preventDefault(); setView(VIEW_KEYS[event.key]); return; }
  if (event.key === "PageDown") { event.preventDefault(); moveSelectionByPage(1); return; }
  if (event.key === "PageUp") { event.preventDefault(); moveSelectionByPage(-1); return; }
  if (event.key === "Delete") { event.preventDefault(); openDeleteConfirmation(); return; }
  if (event.key === "ArrowDown") { event.preventDefault(); moveSelection(1, event.shiftKey); return; }
  if (event.key === "ArrowUp") { event.preventDefault(); moveSelection(-1, event.shiftKey); return; }
  if (event.key === "ArrowRight") { event.preventDefault(); toggleCollapse("right"); return; }
  if (event.key === "ArrowLeft") { event.preventDefault(); toggleCollapse("left"); return; }
  if (event.key === " ") {
    if (target.closest("button")) return;
    event.preventDefault();
    if (event.shiftKey) toggleSelection(state.selectedId);
    // With tasks selected, Space completes the selection, as the bar's Complete button does.
    else if (state.selected.size && state.view !== "completed") runBulk("complete");
    else toggleComplete(state.selectedId);
    return;
  }
  if (event.key === "Enter") {
    if (target.closest("button")) return;
    event.preventDefault();
    if (state.selected.size) openCommands("all", "selected");
    else if (state.view === "completed") showToast("Press Space to reopen a completed task");
    else enterDetail();
  }
});

document.addEventListener("paste", event => {
  if (state.booting) return;
  const item = [...(event.clipboardData?.items || [])].find(entry => entry.type.startsWith("image/"));
  if (!item) return;
  const file = item.getAsFile();
  if (!file) return;
  event.preventDefault();
  if (state.captureOpen) capturePasteImage(file);
  else if (!document.querySelector(".modal-backdrop.visible")) attachImage(file);
});

document.getElementById("nav-projects").addEventListener("click", event => {
  const button = event.target.closest("[data-project]");
  if (button) setView("project", button.dataset.project, button.dataset.projectId ?? null);
});
document.getElementById("keys-button").addEventListener("click", openHelp);
document.getElementById("theme-button").addEventListener("click", () => { toggleTheme(); focusCurrentTaskContext(); });
document.getElementById("sound-button").addEventListener("click", () => { toggleSound(); focusCurrentTaskContext(); });
document.getElementById("toast-undo").addEventListener("click", () => { void undoLast(); focusCurrentTaskContext(); });
document.getElementById("detail-due").addEventListener("click", openDueChooser);
document.getElementById("detail-priority").addEventListener("click", () => {
  const task = currentTask();
  if (task) void changePriority(task.priority === 4 ? -3 : 1);
});
document.getElementById("detail-project").addEventListener("click", () => openCommands("moveto"));
helpDialog.addEventListener("click", event => {
  const button = event.target.closest("[data-help-context]");
  if (!button) return;
  helpContext = button.dataset.helpContext;
  renderKeyMap();
  helpDialog.focus({ preventScroll: true });
});
dueSpecificInput.addEventListener("input", renderDueCalendar);
// Reading a task and working on it share one pane: a click on its title or notes starts the work.
detailPane.addEventListener("click", event => {
  if (state.detailEditing || !currentTask() || event.target.closest("button, a, input, textarea")) return;
  const inNotes = Boolean(event.target.closest("#detail-notes-read"));
  if (!inNotes && !event.target.closest("#detail-title")) return;
  enterDetail();
  if (inNotes) focusDetailNotes();
  else focusDetailTitle();
});
detailPane.addEventListener("focusin", event => {
  if (state.detailEditing || !currentTask() || !event.target.matches("#subtask-create-input")) return;
  state.detailReturnId = null;
  state.detailEditing = true;
  render();
});
// The on-screen keycaps press with the real keys. Plain typing is left alone.
document.addEventListener("keydown", event => {
  if (state.booting || event.isComposing) return;
  const modified = event.ctrlKey || event.metaKey || event.altKey;
  if (event.target.matches?.("input, textarea") && event.key.length === 1 && !modified) return;
  if (event.ctrlKey || event.metaKey) pressKeycap("Ctrl");
  if (event.shiftKey) pressKeycap("Shift");
  if (event.altKey) pressKeycap("Alt");
  pressKeycap(keycapId(event));
}, true);
for (const type of ["keydown", "keyup", "click", "focusin", "focusout", "input"]) document.addEventListener(type, queueChromeSync);
window.matchMedia("(prefers-color-scheme: dark)").addEventListener("change", event => {
  if (!readStored(THEME_STORAGE_KEY)) applyTheme(event.matches ? "dark" : "light");
});
applyTheme(document.documentElement.dataset.theme === "dark" ? "dark" : "light");

loadRuntimeState();
render();
