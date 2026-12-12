const configForm = document.querySelector("#config-form");
const turnForm = document.querySelector("#turn-form");
const connectButton = document.querySelector("#connect-current");
const confirmContextButton = document.querySelector("#confirm-context");
const feedback = document.querySelector("#feedback");
const tabSelect = document.querySelector("#gemini-tab");
const tabDetail = document.querySelector("#tab-detail");
const contextSummary = document.querySelector("#context-summary");
const runState = document.querySelector("#run-state");
const emptyState = document.querySelector("#empty-state");
const resultPanel = document.querySelector("#result-panel");
const resultOutput = document.querySelector("#result-output");
const statusButton = document.querySelector("#refresh-status");
const sendButton = document.querySelector("#send-turn");
const runActions = ["#reconcile", "#pause", "#resume"].map((selector) => document.querySelector(selector));
let busy = false;
let lastRunStatus;
let autoHandleAvailable = false;
let contextCandidateAvailable = false;

const safeFields = ["repository", "journalDir", "runId", "pageId", "conversationUrl"];

function readFormConfig() {
  const selectedTab = tabSelect.selectedOptions[0];
  return {
    repository: document.querySelector("#repository").value.trim(),
    journalDir: document.querySelector("#journal-dir").value.trim(),
    runId: document.querySelector("#run-id").value.trim(),
    relayHandle: document.querySelector("#relay-handle").value.trim(),
    pageId: selectedTab?.dataset.pageId ?? "",
    conversationUrl: selectedTab?.dataset.url ?? "",
  };
}

function rememberSafeFields(config) {
  const saved = Object.fromEntries(safeFields.map((field) => [field, config[field] ?? ""]));
  localStorage.setItem("gemini-orca-ui", JSON.stringify(saved));
}

function restoreSafeFields() {
  try {
    const saved = JSON.parse(localStorage.getItem("gemini-orca-ui") ?? "{}");
    if (!saved || typeof saved !== "object" || Array.isArray(saved)) return;
    document.querySelector("#repository").value = typeof saved.repository === "string" ? saved.repository : "";
    document.querySelector("#journal-dir").value = typeof saved.journalDir === "string" ? saved.journalDir : "";
    document.querySelector("#run-id").value = typeof saved.runId === "string" ? saved.runId : "";
    if (
      typeof saved.pageId === "string"
      && saved.pageId.length > 0
      && typeof saved.conversationUrl === "string"
      && saved.conversationUrl.length > 0
    ) {
      const option = new Option(saved.conversationUrl, "saved");
      option.dataset.pageId = saved.pageId;
      option.dataset.url = saved.conversationUrl;
      tabSelect.add(option);
      tabSelect.value = "saved";
      tabDetail.textContent = `Tab tersimpan: ${saved.pageId}`;
    }
  } catch {
    localStorage.removeItem("gemini-orca-ui");
  }
}

async function api(path, body = {}) {
  const response = await fetch(path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  let payload;
  try {
    payload = await response.json();
  } catch {
    throw new Error(`Server mengirim respons yang tidak dapat dibaca (${response.status})`);
  }
  if (!response.ok || payload.ok !== true) {
    throw new Error(typeof payload.error === "string" ? payload.error : `Permintaan gagal (${response.status})`);
  }
  return payload.result;
}

function showFeedback(message, kind = "info") {
  feedback.textContent = message;
  feedback.dataset.kind = kind;
}

function setBusy(value, message = "") {
  busy = value;
  connectButton.disabled = value;
  confirmContextButton.disabled = value || !contextCandidateAvailable;
  for (const control of configForm.querySelectorAll("input,select")) {
    control.disabled = value;
  }
  for (const control of turnForm.querySelectorAll("textarea,input")) {
    control.disabled = value;
  }
  for (const control of configForm.querySelectorAll("button")) {
    const availableBeforeRun = control.id === "refresh-tabs" || control.id === "load-status";
    control.disabled = value || (!lastRunStatus && !availableBeforeRun);
  }
  for (const control of turnForm.querySelectorAll("button")) {
    control.disabled = value || !lastRunStatus;
  }
  statusButton.disabled = value || !lastRunStatus;
  runActions.forEach((button) => { button.disabled = value || !lastRunStatus; });
  if (value) showFeedback(message);
}

function showResult(value) {
  resultPanel.hidden = false;
  resultOutput.textContent = JSON.stringify(value, null, 2);
}

function showError(error) {
  const message = error instanceof Error ? error.message : String(error);
  showFeedback(message, "error");
  showResult({ error: message });
}

function renderStatus(status) {
  lastRunStatus = status;
  emptyState.hidden = true;
  runState.hidden = false;
  statusButton.disabled = busy;
  runActions.forEach((button) => { button.disabled = busy; });

  document.querySelector("#state-name").textContent = stateName(status.state);
  const stateLabel = document.querySelector("#state-label");
  stateLabel.textContent = status.state;
  stateLabel.dataset.state = status.state;
  document.querySelector("#detail-run").textContent = status.runId;
  document.querySelector("#detail-turn").textContent = String(status.turn);
  document.querySelector("#detail-launches").textContent = String(status.launches);
  document.querySelector("#detail-wakeups").textContent = String(status.wakeups);
  updateTurnAvailability();
}

function updateTurnAvailability() {
  const hasBinding = Boolean(
    readFormConfig().pageId
    && (document.querySelector("#relay-handle").value.trim() || autoHandleAvailable),
  );
  sendButton.disabled = busy || !lastRunStatus || lastRunStatus.state === "paused" || !hasBinding;
}

function populateGeminiTabs(tabs, selectedPageId = "") {
  const active = tabs.filter((tab) => tab.active);
  tabSelect.replaceChildren(new Option("Pilih tab Gemini", ""));
  for (const tab of active) {
    const option = new Option(tab.url, tab.pageId);
    option.dataset.pageId = tab.pageId;
    option.dataset.url = tab.url;
    tabSelect.add(option);
  }
  if (selectedPageId && active.some((tab) => tab.pageId === selectedPageId)) {
    tabSelect.value = selectedPageId;
  } else if (active.length === 1) {
    tabSelect.value = active[0].pageId;
  }
  tabDetail.textContent = active.length === 0
    ? "Tidak ada tab Gemini aktif. Buka Gemini di Orca, lalu cari lagi."
    : `${active.length} tab Gemini aktif ditemukan.`;
  updateTurnAvailability();
  return active;
}

function stateName(state) {
  const names = {
    "awaiting-gemini": "Menunggu Gemini",
    validating: "Memvalidasi respons",
    dispatching: "Mengirim task",
    "waiting-for-workers": "Menunggu worker",
    auditing: "Memeriksa hasil",
    "awaiting-user": "Menunggu keputusan pengguna",
    paused: "Dijeda",
    completed: "Selesai",
    failed: "Gagal",
  };
  return names[state] ?? state;
}

async function runControl(command) {
  const config = readFormConfig();
  rememberSafeFields(config);
  setBusy(true, command === "status" ? "Membaca status Run..." : "Menjalankan perintah...");
  try {
    const result = await api("/api/control", { ...config, command });
    const status = command === "reconcile" ? undefined : result.status;
    if (status) renderStatus(status);
    if (command === "reconcile") {
      const fresh = await api("/api/control", { ...config, command: "status" });
      renderStatus(fresh.status);
    }
    showResult(result);
    showFeedback(command === "reconcile" && result.ok === false
      ? `Sinkronisasi gagal: ${result.reason ?? "alasan tidak tersedia"}`
      : "Perintah selesai.");
  } catch (error) {
    showError(error);
  } finally {
    setBusy(false);
    if (lastRunStatus) renderStatus(lastRunStatus);
  }
}

connectButton.addEventListener("click", async () => {
  lastRunStatus = undefined;
  contextCandidateAvailable = false;
  autoHandleAvailable = false;
  confirmContextButton.hidden = true;
  runState.hidden = true;
  emptyState.hidden = false;
  resultPanel.hidden = true;
  updateTurnAvailability();
  setBusy(true, "Mendeteksi worktree, Run, dan tab Gemini di Orca...");
  try {
    const context = await api("/api/context");
    const activeTabs = populateGeminiTabs(context.tabs ?? []);
    document.querySelector("#repository").value = context.repository ?? "";
    document.querySelector("#journal-dir").value = context.journalDir ?? "";
    document.querySelector("#run-id").value = context.currentRun?.runId ?? "";
    autoHandleAvailable = context.hasCoordinatorHandle === true;
    document.querySelector("#relay-handle").placeholder = autoHandleAvailable
      ? "Handle tersedia dari environment Orca"
      : "orca_session_id:...";
    const descriptions = [
      context.repository
        ? `Project: ${context.repository}`
        : (context.repositoryMessage ?? `Worktree: ${context.worktreePath}`),
      context.currentRun
        ? `Run: ${context.currentRun.runId}${context.currentRun.objective ? `, ${context.currentRun.objective}` : ""}`
        : (context.runMessage ?? "Tidak ada Run terikat."),
      activeTabs.length === 1
        ? `Gemini: ${activeTabs[0].url}`
        : (activeTabs.length > 1
          ? `${activeTabs.length} tab Gemini aktif, pilih satu di pengaturan.`
          : (context.tabsMessage ?? "Tab Gemini aktif belum ditemukan.")),
      autoHandleAvailable
        ? "Handle koordinator tersedia dari environment."
        : "Handle koordinator perlu dimasukkan secara manual.",
    ];
    contextSummary.textContent = descriptions.join("\n");
    rememberSafeFields(readFormConfig());
    if (!context.repository || !context.currentRun) {
      showFeedback("Konteks terdeteksi sebagian. Lengkapi Run atau repository di pengaturan manual.", "error");
      return;
    }

    contextCandidateAvailable = true;
    confirmContextButton.hidden = false;
    showFeedback("Periksa project dan objective Run, lalu muat status untuk menghubungkan.");
  } catch (error) {
    showError(error);
  } finally {
    setBusy(false);
    if (lastRunStatus) renderStatus(lastRunStatus);
  }
});

confirmContextButton.addEventListener("click", () => {
  void runControl("status");
});

document.querySelector("#refresh-tabs").addEventListener("click", async (event) => {
  const button = event.currentTarget;
  button.disabled = true;
  showFeedback("Mencari tab Gemini yang aktif...");
  try {
    const tabs = await api("/api/tabs");
    const active = populateGeminiTabs(tabs);
    if (active.length === 0) {
      showFeedback("Tidak ditemukan tab Gemini aktif.");
    } else {
      showFeedback("Pilih tab Gemini yang akan digunakan.");
    }
  } catch (error) {
    showError(error);
  } finally {
    button.disabled = false;
  }
});

tabSelect.addEventListener("change", () => {
  const option = tabSelect.selectedOptions[0];
  tabDetail.textContent = option?.dataset.pageId
    ? `Tab ${option.dataset.pageId}: ${option.dataset.url}`
    : "Belum ada tab yang dipilih.";
  updateTurnAvailability();
});

document.querySelector("#relay-handle").addEventListener("input", updateTurnAvailability);

configForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  const config = readFormConfig();
  rememberSafeFields(config);
  setBusy(true, "Membaca status Run...");
  try {
    const result = await api("/api/control", { ...config, command: "status" });
    renderStatus(result.status);
    showResult(result);
    showFeedback("Run terhubung.");
  } catch (error) {
    showError(error);
  } finally {
    setBusy(false);
    if (lastRunStatus) renderStatus(lastRunStatus);
  }
});

turnForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  const config = readFormConfig();
  config.prompt = document.querySelector("#prompt").value;
  config.allowWorkerStart = document.querySelector("#allow-worker-start").checked;
  if (!config.pageId) {
    showFeedback("Pilih tab Gemini sebelum mengirim instruksi.", "error");
    return;
  }
  rememberSafeFields(config);
  setBusy(true, "Mengirim instruksi ke Gemini dan menunggu respons...");
  sendButton.textContent = "Menunggu Gemini...";
  try {
    const result = await api("/api/turn", config);
    showResult(result);
    try {
      const current = await api("/api/control", {
        ...readFormConfig(),
        command: "status",
      });
      renderStatus(current.status);
      showFeedback("Turn selesai. Status Run sudah diperbarui.");
    } catch (error) {
      showFeedback(
        `Turn selesai, tetapi status Run tidak dapat diperbarui: ${error instanceof Error ? error.message : String(error)}`,
        "error",
      );
    }
  } catch (error) {
    showError(error);
  } finally {
    setBusy(false);
    sendButton.textContent = "Kirim instruksi";
    if (lastRunStatus) renderStatus(lastRunStatus);
  }
});

statusButton.addEventListener("click", () => runControl("status"));
document.querySelector("#reconcile").addEventListener("click", () => runControl("reconcile"));
document.querySelector("#pause").addEventListener("click", () => runControl("pause"));
document.querySelector("#resume").addEventListener("click", () => runControl("resume"));

restoreSafeFields();
