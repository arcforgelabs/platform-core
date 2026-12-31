const rpcPrefix = "robo-local-browser.handoff.";
const eventName = "plugin.arcforgelabs-robo-local-browser.handoff";
const handoffView = "browser-handoff";
const actions = new Map([
  ["sign-in", ["Needs your input", "Complete sign-in"]],
  ["verification", ["Needs your input", "Complete verification"]],
  ["other", ["Ready for you", "Take control"]],
]);

function tabFor(request) {
  return window.__OPENCLAW_NATIVE_BROWSER__?.tabs?.find(tab => tab.id === request.tabId);
}

function element(tag, className, text) {
  const node = document.createElement(tag);
  node.className = className;
  if (text) node.textContent = text;
  return node;
}

function button(label, style) {
  const node = element("button", "oc-handoff-button " + style, label);
  node.type = "button";
  return node;
}

async function openTab(request, native, sameSession, current) {
  if (!current()) return;
  if (!tabFor(request)) throw new Error("This browser tab has closed.");
  window.dispatchEvent(new CustomEvent("openclaw:browser-toggle", {
    detail: { open: true, expanded: false, sessionKey: request.sessionKey },
  }));
  const until = performance.now() + 2500;
  let selectedPanel;
  while (current() && performance.now() < until) {
    if (!tabFor(request)) throw new Error("This browser tab has closed.");
    const panel = [...document.querySelectorAll("openclaw-browser-panel")].find(panel =>
      panel.browserPanelIsOpen?.() && sameSession(panel.sessionKey, request.sessionKey) &&
      panel.hostedTabs?.some(tab => tab.id === request.tabId));
    if (panel && panel !== selectedPanel) {
      selectedPanel = panel;
      if (panel.activeHostedTabId !== request.tabId) panel.selectHostedTab(request.tabId);
    }
    if (panel && await isPresented(request, native)) return;
    await new Promise(resolve => setTimeout(resolve, 75));
  }
  throw new Error("Open the original browser tab in this chat, then try again.");
}

async function isPresented(request, native) {
  const reply = await native.dispatch({ type: "agent-target", sessionKey: request.sessionKey });
  return reply?.ok && reply.tabId === request.tabId && Boolean(tabFor(request));
}

function renderSummary(reopen = false) {
  const row = reopen ? button("", "oc-handoff-reopen") :
    element("div", "oc-handoff-button oc-handoff-reopen oc-handoff-static");
  const thumb = element("span", "oc-handoff-thumbnail");
  thumb.setAttribute("aria-hidden", "true");
  const thumbIcon = element("span", "oc-handoff-icon");
  thumb.append(thumbIcon);
  const label = element("span", "oc-handoff-label");
  const browser = element("span", "oc-handoff-browser", "WebKit");
  label.append(element("strong", "oc-handoff-title", "Browser control returned"), browser);
  row.append(thumb, label);
  return { row, thumb, thumbIcon, browser };
}

function renderCard(request, { host, native, sameSession, current, refresh }) {
  const [title, openLabel] = actions.get(request.reason);
  const card = element("section", "oc-handoff");
  card.setAttribute("aria-label", "Browser handoff");
  const header = element("div", "oc-handoff-header");
  const icon = element("span", "oc-handoff-icon");
  icon.setAttribute("aria-hidden", "true");
  const label = element("div", "oc-handoff-label");
  const heading = element("strong", "oc-handoff-title", title);
  heading.setAttribute("role", "status");
  label.append(heading, element("div", "oc-handoff-browser", "WebKit"));
  header.append(icon, label);

  const preview = element("div", "oc-handoff-preview");
  const placeholder = element("div", "oc-handoff-placeholder", "Loading preview…");
  const screenshot = element("img", "oc-handoff-frame");
  screenshot.alt = "Browser screenshot";
  screenshot.draggable = false;
  screenshot.hidden = true;
  const open = element("button", "oc-handoff-open");
  open.type = "button";
  open.append(element("span", "oc-handoff-pill", openLabel));
  preview.append(placeholder, screenshot, open);

  const controls = element("div", "oc-handoff-controls");
  const complete = button("Return control", "oc-handoff-pill");
  const show = button("Show tab", "");
  const skip = button("Skip", "oc-handoff-skip");
  header.append(skip);
  const manual = element("div", "oc-handoff-manual");
  manual.hidden = true;
  manual.append(element("p", "oc-handoff-instructions",
    "Finish in WebKit, then return control here."), controls);
  const status = element("div", "oc-handoff-error");
  status.setAttribute("role", "alert");
  controls.append(complete, show);
  preview.append(manual);

  const pending = element("div", "oc-handoff-fold oc-handoff-pending");
  const pendingContent = element("div", "oc-handoff-clip");
  pendingContent.append(header, preview);
  pending.append(pendingContent);

  const summary = element("div", "oc-handoff-fold oc-handoff-completed");
  summary.inert = true;
  const summaryContent = element("div", "oc-handoff-clip");
  const { row: reopen, thumb, thumbIcon, browser } = renderSummary(true);
  const thumbnail = document.createElement("canvas");
  thumbnail.width = 60;
  thumbnail.height = 40;
  thumbnail.hidden = true;
  thumb.append(thumbnail);
  const arrow = element("span", "oc-handoff-arrow");
  arrow.setAttribute("aria-hidden", "true");
  reopen.append(arrow);
  summaryContent.append(reopen);
  summary.append(summaryContent);
  card.append(pending, summary, status);

  let captureStarted = false;
  let captureCleared = false;
  let completed = false;
  let busy = false;
  let restoreAfterReturn = false;
  const mounted = () => current() && card.isConnected &&
    (completed || !(Date.now() >= request.deadline));

  function clearPreview() {
    captureCleared = true;
    screenshot.hidden = true;
    screenshot.removeAttribute("src");
  }

  function updateAvailability() {
    if (!completed) return;
    const available = Boolean(tabFor(request));
    reopen.disabled = busy || !available;
    const detail = available ? "WebKit" : "WebKit · Tab closed";
    if (browser.textContent !== detail) browser.textContent = detail;
    reopen.setAttribute("aria-label", available
      ? "Browser control returned. Reopen original WebKit tab."
      : "Browser control returned. Original WebKit tab closed.");
    arrow.hidden = !available;
    if (restoreAfterReturn && !busy) {
      restoreAfterReturn = false;
      requestAnimationFrame(() => {
        const active = document.activeElement;
        if (mounted() && !reopen.disabled && (active === document.body || pending.contains(active))) {
          reopen.focus({ preventScroll: true });
        }
      });
    }
  }

  function showCompleted() {
    if (completed) return;
    restoreAfterReturn ||= pending.contains(document.activeElement);
    completed = true;
    clearPreview();
    pending.inert = true;
    summary.inert = false;
    status.textContent = "";
    card.dataset.state = "completed";
    card.setAttribute("aria-label", "Completed browser handoff");
    updateAvailability();
  }

  async function capturePreview() {
    if (captureStarted || captureCleared) return;
    captureStarted = true;
    const tab = tabFor(request);
    const active = () => current() && !captureCleared && tabFor(request)?.url === tab?.url;
    try {
      if (!tab || tab.loading || !(await isPresented(request, native)) || !active()) return;
      const frame = await native.dispatch({ type: "snapshot", tabId: request.tabId });
      if (!active() || !frame?.ok || !/^data:image\/png;base64,/.test(frame.dataUrl)) return;
      screenshot.src = frame.dataUrl;
      await screenshot.decode();
      if (!active()) return;
      screenshot.hidden = false;
      placeholder.hidden = true;
      const context = thumbnail.getContext("2d");
      if (context) {
        const scale = Math.min(thumbnail.width / screenshot.naturalWidth, thumbnail.height / screenshot.naturalHeight);
        const width = screenshot.naturalWidth * scale;
        const height = screenshot.naturalHeight * scale;
        context.drawImage(screenshot, (thumbnail.width - width) / 2, (thumbnail.height - height) / 2, width, height);
        thumbnail.hidden = false;
        thumbIcon.hidden = true;
      }
    } catch {
      // The action stays available when the desktop cannot supply a frame.
    } finally {
      if (screenshot.hidden) {
        screenshot.removeAttribute("src");
        placeholder.textContent = "Preview unavailable";
      }
    }
  }

  async function perform(work) {
    if (!mounted() || busy) return;
    busy = true;
    open.disabled = complete.disabled = show.disabled = skip.disabled = true;
    updateAvailability();
    status.textContent = "";
    try {
      await work();
    } catch (error) {
      if (current()) status.textContent = error?.message || "The browser handoff is unavailable.";
    } finally {
      busy = false;
      open.disabled = complete.disabled = show.disabled = skip.disabled = false;
      updateAvailability();
    }
  }

  open.addEventListener("click", () => {
    const restoreFocus = document.activeElement === open;
    void perform(async () => {
      clearPreview();
      placeholder.hidden = false;
      placeholder.textContent = "Opening browser…";
      try {
        await openTab(request, native, sameSession, mounted);
      } finally {
        placeholder.textContent = "Preview unavailable";
      }
      if (!mounted() || completed) return;
      placeholder.hidden = true;
      open.hidden = true;
      manual.hidden = false;
      if (restoreFocus && document.activeElement === document.body) {
        requestAnimationFrame(() => { if (current()) complete.focus(); });
      }
    });
  });
  show.addEventListener("click", () =>
    void perform(() => openTab(request, native, sameSession, mounted)));
  reopen.addEventListener("click", () =>
    void perform(() => openTab(request, native, sameSession, mounted)));

  async function resolve(outcome) {
    if (outcome === "completed" && !(await isPresented(request, native))) {
      throw new Error("Show the original tab before returning control.");
    }
    if (!mounted()) return;
    try {
      await host.request(rpcPrefix + "resolve", { runId: request.runId, id: request.id, outcome });
    } finally {
      refresh();
    }
  }

  complete.addEventListener("click", () => {
    restoreAfterReturn = document.activeElement === complete;
    void perform(() => resolve("completed"));
  });
  skip.addEventListener("click", () => void perform(() => resolve("skipped")));
  return { card, capturePreview, clearPreview, showCompleted, updateAvailability };
}

export function activateHandoffs(host, native) {
  if (!host?.onEvent) return;
  const hasNativeBrowser = typeof native?.dispatch === "function";
  const cards = new Map();
  const slots = new Map();
  const sameSession = (a, b) => typeof a === "string" && typeof b === "string" &&
    host.sessions.normalizeKey(a) === host.sessions.normalizeKey(b);
  const observer = new MutationObserver(mount);
  let watching = false;
  let connected = false;
  let generation = 0;
  let disposed = false;

  function visible(node) {
    return node.isConnected && node.getClientRects().length > 0 && !node.closest("[inert]");
  }

  function liveTurn(request) {
    for (const pane of document.querySelectorAll("[data-chat-session-key]")) {
      if (!sameSession(pane.dataset.chatSessionKey, request.sessionKey) || !visible(pane)) continue;
      const groups = [...pane.querySelectorAll(
        ".chat-group.assistant[data-chat-row-key], .chat-group.tool[data-chat-row-key]",
      )].filter(group => group.dataset.chatRowKey.includes(request.runId) && visible(group));
      const call = groups.find(group => group.dataset.chatRowKey.includes(`:${request.toolCallId}:`) ||
        [...group.querySelectorAll("[data-message-id]")].some(message =>
          message.dataset.messageId.includes(`:${request.toolCallId}:`) &&
          message.dataset.messageId.includes(request.runId)));
      // The host can fold all tool activity into one assistant turn frame.
      const group = call ?? groups.find(group =>
        group.dataset.chatRowKey.startsWith(`agent-run:[${JSON.stringify(request.runId)},`));
      const body = group?.querySelector(":scope > .chat-group-messages");
      if (body) return body;
    }
  }

  function mount() {
    for (const entry of cards.values()) {
      const { request, card } = entry;
      // The live turn owns the waiting card. The tool result supplies its durable transcript slot.
      const inline = [...slots].find(([slot, receipt]) =>
        receipt.id === request.id && receipt.toolCallId === request.toolCallId &&
        sameSession(receipt.sessionKey, request.sessionKey) &&
        visible(slot.closest(".chat-bubble") ?? slot.parentElement ?? slot))?.[0];
      const target = inline ?? liveTurn(request);
      if (target && card.parentNode !== target) {
        if (inline) inline.replaceChildren(card);
        else target.append(card);
        entry.updateAvailability();
        void entry.capturePreview();
      } else if (!target) {
        card.remove();
      }
    }
    for (const [slot, { fallback }] of slots) {
      if (!slot.firstElementChild) slot.append(fallback);
    }
    if (!cards.size && watching) {
      observer.disconnect();
      watching = false;
    } else if (cards.size && !watching) {
      observer.observe(document.body, {
        childList: true,
        subtree: true,
        attributeFilter: ["data-chat-row-key", "data-chat-session-key", "inert"],
      });
      watching = true;
    }
  }

  function update(requests) {
    const notices = new Map(requests
      .filter(request => request && typeof request.id === "string" &&
        typeof request.runId === "string" && request.runId && actions.has(request.reason))
      .map(request => [request.id, request]));
    for (const [id, { card, clearPreview }] of cards) {
      if (!notices.has(id)) {
        clearPreview();
        card.remove();
        cards.delete(id);
      }
    }
    for (const [id, request] of notices) {
      let entry = cards.get(id);
      if (!entry) {
        const current = () => !disposed && cards.get(id) === entry;
        entry = { request, ...renderCard(request, { host, native, sameSession, current, refresh }) };
        cards.set(id, entry);
      }
      if (request.state === "completed") entry.showCompleted();
    }
    mount();
  }

  function refresh(retry = true) {
    const sequence = ++generation;
    if (!connected || disposed) return;
    void host.request(rpcPrefix + "list").then(requests => {
      if (sequence === generation && !disposed && Array.isArray(requests)) update(requests);
    }).catch(() => {
      if (retry && sequence === generation && !disposed) {
        setTimeout(() => { if (sequence === generation && !disposed) refresh(false); }, 500);
      }
    });
  }

  const stopEvent = host.onEvent(eventName, (event) => {
    const entry = cards.get(event?.id);
    if (entry && event?.outcome === "completed") {
      entry.showCompleted();
    } else if (entry && ["skipped", "cancelled", "expired"].includes(event?.outcome)) {
      entry.clearPreview();
      entry.card.remove();
      cards.delete(event.id);
      mount();
    }
    refresh();
  });
  const stopInline = host.ui?.registerInlineView?.({
    id: handoffView,
    version: 1,
    mount(container, { props }) {
      const slot = element("div", "oc-handoff-slot");
      const fallback = element("section", "oc-handoff");
      fallback.dataset.state = "completed";
      fallback.setAttribute("aria-label", "Completed browser handoff");
      fallback.append(renderSummary().row);
      container.append(slot);
      slots.set(slot, {
        id: props.payload?.id, sessionKey: props.sessionKey, toolCallId: props.toolCallId, fallback,
      });
      mount();
      return () => {
        slots.delete(slot);
        slot.remove();
        mount();
      };
    },
  });
  const sync = () => {
    const available = hasNativeBrowser && host.connection.connected && host.connection.canWrite;
    if (connected !== available) {
      connected = available;
      refresh();
      if (!connected) update([]);
    } else if (watching) {
      mount();
    }
  };
  const stopHost = host.subscribe(sync);
  const syncTabs = () => {
    for (const entry of cards.values()) entry.updateAvailability();
  };
  window.addEventListener("openclaw:native-browser-state", syncTabs);
  sync();
  return () => {
    disposed = true;
    stopEvent();
    stopHost();
    stopInline?.();
    window.removeEventListener("openclaw:native-browser-state", syncTabs);
    update([]);
  };
}
