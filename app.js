/* 工程管理MVP: localStorageベース（iPhoneで動くPWA） */
const LS_KEY = "schedule_mvp_v1";

function todayISO() {
  const d = new Date();
  const tz = new Date(d.getTime() - d.getTimezoneOffset()*60000);
  return tz.toISOString().slice(0,10);
}

function loadTasks() {
  try {
    const raw = localStorage.getItem(LS_KEY);
    if (!raw) return [];
    const data = JSON.parse(raw);
    return Array.isArray(data) ? data : [];
  } catch {
    return [];
  }
}

function saveTasks(tasks) {
  localStorage.setItem(LS_KEY, JSON.stringify(tasks, null, 2));
}

function normalizePred(predStr) {
  return (predStr || "")
    .split(",")
    .map(s => s.trim())
    .filter(Boolean);
}

function validate(tasks) {
  const errs = [];
  const ids = new Set();
  for (const t of tasks) {
    if (!t.id) errs.push("task_id が空の行があります");
    if (ids.has(t.id)) errs.push(`task_id 重複: ${t.id}`);
    ids.add(t.id);
    if (!t.start || !t.end) errs.push(`日付が不足: ${t.id}`);
    if (t.start && t.end && t.start > t.end) errs.push(`開始>終了: ${t.id}`);
  }
  // predecessors existence
  for (const t of tasks) {
    for (const p of (t.pred || [])) {
      if (!ids.has(p)) errs.push(`前提が存在しない: ${t.id} -> ${p}`);
    }
  }
  // cycle check (simple DFS)
  const g = new Map(tasks.map(t => [t.id, t.pred || []]));
  const state = new Map(); // 0 unvisited, 1 visiting, 2 done
  function dfs(v, stack) {
    const s = state.get(v) || 0;
    if (s === 1) { errs.push(`依存が循環: ${stack.join(" -> ")} -> ${v}`); return; }
    if (s === 2) return;
    state.set(v, 1);
    const next = g.get(v) || [];
    for (const u of next) dfs(u, [...stack, v]);
    state.set(v, 2);
  }
  for (const t of tasks) dfs(t.id, []);
  return errs;
}

function renderTable(tasks) {
  const tbody = document.querySelector("#tbl tbody");
  tbody.innerHTML = "";
  const sorted = [...tasks].sort((a,b) => (a.start||"").localeCompare(b.start||"") || a.id.localeCompare(b.id));
  for (const t of sorted) {
    const tr = document.createElement("tr");
    tr.innerHTML = `
      <td><strong>${escapeHtml(t.id)}</strong></td>
      <td>${escapeHtml(t.name)}</td>
      <td>${escapeHtml(t.start)}</td>
      <td>${escapeHtml(t.end)}</td>
      <td><span class="mini">${escapeHtml((t.pred||[]).join(","))}</span></td>
      <td>${escapeHtml(t.status || "未着手")}</td>
      <td>
        <div class="row-actions">
          <button data-act="edit" data-id="${escapeAttr(t.id)}">編集</button>
          <button data-act="del" data-id="${escapeAttr(t.id)}">削除</button>
        </div>
      </td>
    `;
    tbody.appendChild(tr);
  }
}

function renderErrors(errs) {
  const el = document.getElementById("errors");
  el.textContent = errs.length ? ("エラー/注意:\n- " + errs.join("\n- ")) : "";
}

function parseISO(s) {
  const [y,m,d] = s.split("-").map(x => parseInt(x,10));
  return new Date(y, m-1, d);
}

function daysBetween(a,b) {
  const ms = 24*60*60*1000;
  return Math.round((b - a)/ms);
}

function renderGantt(tasks) {
  const el = document.getElementById("gantt");
  el.innerHTML = "";
  if (!tasks.length) return;

  const starts = tasks.filter(t=>t.start).map(t=>parseISO(t.start));
  const ends = tasks.filter(t=>t.end).map(t=>parseISO(t.end));
  const minS = new Date(Math.min(...starts.map(d=>d.getTime())));
  const maxE = new Date(Math.max(...ends.map(d=>d.getTime())));
  const span = Math.max(1, daysBetween(minS, maxE) + 1);

  // ticks: weekly
  const ms = 24*60*60*1000;
  const ticks = [];
  for (let i=0;i<span;i+=7) ticks.push(i);

  const sorted = [...tasks].sort((a,b) => (a.start||"").localeCompare(b.start||"") || a.id.localeCompare(b.id));

  for (const t of sorted) {
    const row = document.createElement("div");
    row.className = "gantt-row";
    const label = document.createElement("div");
    label.className = "gantt-label";
    label.textContent = `${t.id} ${t.name}`;
    const track = document.createElement("div");
    track.className = "track";

    // ticks
    for (const i of ticks) {
      const tick = document.createElement("div");
      tick.className = "tick";
      tick.style.left = `${(i/span)*100}%`;
      const d = new Date(minS.getTime() + i*ms);
      tick.textContent = `${d.getMonth()+1}/${d.getDate()}`;
      track.appendChild(tick);
    }

    if (t.start && t.end) {
      const s = parseISO(t.start);
      const e = parseISO(t.end);
      const left = daysBetween(minS, s);
      const width = daysBetween(s, e) + 1;
      const bar = document.createElement("div");
      bar.className = "bar";
      bar.style.left = `${(left/span)*100}%`;
      bar.style.width = `${(width/span)*100}%`;
      track.appendChild(bar);
    }

    row.appendChild(label);
    row.appendChild(track);
    el.appendChild(row);
  }
}

function escapeHtml(s) {
  return String(s ?? "").replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
}
function escapeAttr(s) { return escapeHtml(s); }

// Dialog
let editingId = null;

function openDialog(task) {
  const dlg = document.getElementById("dlg");
  document.getElementById("dlgTitle").textContent = task ? "工程編集" : "工程追加";
  document.getElementById("f_id").value = task?.id || "";
  document.getElementById("f_id").disabled = !!task; // id fixed on edit
  document.getElementById("f_name").value = task?.name || "";
  document.getElementById("f_start").value = task?.start || todayISO();
  document.getElementById("f_end").value = task?.end || todayISO();
  document.getElementById("f_pred").value = (task?.pred || []).join(",");
  document.getElementById("f_status").value = task?.status || "未着手";
  editingId = task?.id || null;
  dlg.showModal();
}

function closeDialog() {
  const dlg = document.getElementById("dlg");
  dlg.close();
}

function upsertTask(tasks, t) {
  const idx = tasks.findIndex(x => x.id === t.id);
  if (idx >= 0) tasks[idx] = t;
  else tasks.push(t);
}

function deleteTask(tasks, id) {
  const idx = tasks.findIndex(x => x.id === id);
  if (idx >= 0) tasks.splice(idx, 1);
}

function refresh() {
  const tasks = loadTasks();
  renderTable(tasks);
  const errs = validate(tasks);
  renderErrors(errs);
  renderGantt(tasks);
}

document.getElementById("btnAdd").addEventListener("click", () => openDialog(null));

document.getElementById("tbl").addEventListener("click", (e) => {
  const btn = e.target.closest("button");
  if (!btn) return;
  const act = btn.dataset.act;
  const id = btn.dataset.id;
  const tasks = loadTasks();
  const t = tasks.find(x => x.id === id);
  if (act === "edit" && t) openDialog(t);
  if (act === "del") {
    if (confirm(`${id} を削除しますか？`)) {
      deleteTask(tasks, id);
      saveTasks(tasks);
      refresh();
    }
  }
});

document.getElementById("frm").addEventListener("submit", (e) => {
  e.preventDefault();
  const tasks = loadTasks();
  const id = document.getElementById("f_id").value.trim();
  const name = document.getElementById("f_name").value.trim();
  const start = document.getElementById("f_start").value;
  const end = document.getElementById("f_end").value;
  const pred = normalizePred(document.getElementById("f_pred").value);
  const status = document.getElementById("f_status").value;

  if (!id || !name || !start || !end) return;

  // if adding and duplicate id exists
  if (!editingId && tasks.some(x => x.id === id)) {
    alert("task_id が重複しています");
    return;
  }

  upsertTask(tasks, { id, name, start, end, pred, status });
  saveTasks(tasks);
  closeDialog();
  refresh();
});

document.getElementById("btnExport").addEventListener("click", () => {
  const tasks = loadTasks();
  const blob = new Blob([JSON.stringify({ exported_at: new Date().toISOString(), tasks }, null, 2)], {type:"application/json"});
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = "schedule_export.json";
  a.click();
  URL.revokeObjectURL(a.href);
});

document.getElementById("fileImport").addEventListener("change", async (e) => {
  const f = e.target.files?.[0];
  if (!f) return;
  const text = await f.text();
  try {
    const data = JSON.parse(text);
    const tasks = Array.isArray(data) ? data : (data.tasks || []);
    if (!Array.isArray(tasks)) throw new Error("tasks not array");
    // sanitize
    const cleaned = tasks.map(t => ({
      id: String(t.id || "").trim(),
      name: String(t.name || "").trim(),
      start: String(t.start || "").slice(0,10),
      end: String(t.end || "").slice(0,10),
      pred: Array.isArray(t.pred) ? t.pred.map(x=>String(x).trim()).filter(Boolean) : normalizePred(String(t.pred||"")),
      status: String(t.status || "未着手")
    })).filter(t => t.id && t.name && t.start && t.end);
    saveTasks(cleaned);
    refresh();
  } catch (err) {
    alert("インポートに失敗: " + err);
  } finally {
    e.target.value = "";
  }
});

refresh();
