import { activateHandoffs } from "./handoff.js";

const fields = [
  ["text", "Text", "text"],
  ["color", "Text color", "color"],
  ["background", "Background color", "color"],
  ["fontSize", "Font size", "number", 6, 120],
  ["padding", "Padding", "number", 0, 128],
  ["margin", "Margin", "number", 0, 128],
];

function describeEdits(marker) {
  return fields.flatMap(([key, label, type]) => {
    if (!Object.hasOwn(marker.edits ?? {}, key)) return [];
    const value = marker.edits[key];
    return [`${label}: ${type === "number" ? `${value} px` : value}`];
  });
}

function markerLabel(marker) {
  return marker.name || (marker.target ? "Selected element" : "Page area");
}

function colorValue(value) {
  const text = String(value ?? "").trim();
  const hex = /^#([\da-f]{6})$/i.exec(text);
  const rgb = /^rgba?\(\s*(\d{1,3})\s*[, ]\s*(\d{1,3})\s*[, ]\s*(\d{1,3})(?:\s*[,/]\s*(0|1|0?\.\d+|1\.0+))?\s*\)$/i.exec(text);
  if (!hex && !rgb) return null;
  const channels = hex ? hex[1].match(/../g).map(channel => parseInt(channel, 16)) : rgb.slice(1, 4).map(Number);
  if (channels.some(channel => channel > 255)) return null;
  const alpha = Number(rgb?.[4] ?? 1);
  return {
    hex: `#${channels.map(channel => channel.toString(16).padStart(2, "0")).join("")}`,
    display: alpha === 1 ? `rgb(${channels.join(", ")})` : `rgba(${channels.join(", ")}, ${alpha})`,
    opaque: alpha === 1,
  };
}

export function annotationAction(url, failed = false) {
  if (failed) return "Annotate";
  let page;
  try {
    page = new URL(url);
  } catch {
    return "Annotate";
  }
  if (!["http:", "https:"].includes(page.protocol)) return "Annotate";
  const host = page.hostname.replace(/\.$/, "");
  const localPreview = host === "localhost" || host.endsWith(".localhost") ||
    /^127(?:\.\d{1,3}){3}$/.test(host) ||
    host === "[::1]" || host === "0.0.0.0";
  return localPreview ? "Ask for changes" : "Ask Agent";
}

export function badgePosition(rect, width, height, used) {
  const step = 25;
  const clamp = (value, size) => Math.max(1, Math.min(value, size - step));
  const anchorX = clamp((rect.x + rect.width) * width - 14, width);
  const anchorY = clamp(rect.y * height - 8, height);
  for (let radius = 0; radius <= used.length; radius++) {
    for (let dx = -radius; dx <= radius; dx++) {
      const dy = radius - Math.abs(dx);
      const left = clamp(anchorX + dx * step, width);
      for (const y of dy ? [anchorY - dy * step, anchorY + dy * step] : [anchorY]) {
        const top = clamp(y, height);
        if (used.every(badge => Math.abs(badge.x - left) >= step || Math.abs(badge.y - top) >= step)) {
          return { x: left, y: top };
        }
      }
    }
  }
  return { x: anchorX, y: anchorY };
}

export function annotationMessage(markers) {
  const lines = [
    markers.length === 1 ? "1 marked area on the attached page." : `${markers.length} marked areas on the attached page.`,
  ];
  for (const marker of markers) {
    const note = marker.note.trim();
    const edits = describeEdits(marker);
    const changes = edits.length ? `Proposed edits: ${edits.join(", ")}` : "";
    if (note || changes) lines.push(`Marker ${marker.number} · ${[note, changes].filter(Boolean).join(" · ")}`);
  }
  return lines.join("\n");
}

function activate({ request, observe }) {
  const panels = new Map();
  const limit = 6;
  let active;
  let recentToolbar;
  let hint;
  let hintOwner;
  const toolbarId = crypto.randomUUID();
  let toolbarCount = 0;
  const browserPanelSelector = "openclaw-browser-panel";

  function element(tag, className, label) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (label !== undefined) node.textContent = label;
    return node;
  }

  function button(label, action, className = "") {
    const control = element("button", className, label);
    control.type = "button";
    control.onclick = action;
    return control;
  }

  function labelToolbar(control) {
    const name = element("span", "oc-ask-button-label");
    const description = element("span");
    description.hidden = true;
    description.id = `oc-ask-hint-${toolbarId}-${++toolbarCount}`;
    const namespace = "http://www.w3.org/2000/svg";
    const icon = document.createElementNS(namespace, "svg");
    icon.setAttribute("viewBox", "0 0 20 20");
    icon.setAttribute("aria-hidden", "true");
    const outline = document.createElementNS(namespace, "path");
    outline.setAttribute("d", "M7 3H4a1 1 0 0 0-1 1v3m10-4h3a1 1 0 0 1 1 1v3M3 13v3a1 1 0 0 0 1 1h3");
    const pointer = document.createElementNS(namespace, "path");
    pointer.setAttribute("d", "m9 8 8 4-4 1-1 4Z");
    icon.append(outline, pointer);
    control.replaceChildren(icon, name, description);
    control.setAttribute("aria-describedby", description.id);
    return { name, description };
  }

  function toolbarInstruction(action) {
    if (action === "Ask for changes") return "Point at an item to suggest a change";
    if (action === "Ask Agent") return "Point at an item to ask about it";
    return "Point at an item or mark an area";
  }

  function hideHint(control) {
    if (hintOwner !== control) return;
    hint.hidden = true;
    hintOwner = undefined;
  }

  function showHint(control, label, keys) {
    if (control.disabled) return;
    if (!hint) {
      hint = element("div", "oc-ask-hint");
      hint.setAttribute("role", "tooltip");
      hint.setAttribute("aria-hidden", "true");
      document.body.append(hint);
    }
    hintOwner = control;
    hint.replaceChildren(element("span", "", label));
    if (keys) hint.append(element("kbd", "", keys));
    hint.hidden = false;
    const rect = control.getBoundingClientRect();
    hint.style.left = `${Math.max(8, Math.min(rect.left, window.innerWidth - hint.offsetWidth - 8))}px`;
    const below = rect.bottom + 6;
    hint.style.top = `${below + hint.offsetHeight + 8 <= window.innerHeight
      ? below : Math.max(8, rect.top - hint.offsetHeight - 6)}px`;
  }

  function bindHint(control, label, keys) {
    const show = () => showHint(control, label(), keys);
    control.onpointerenter = control.onfocus = show;
    control.onpointerleave = () => { if (!control.matches(":focus-visible")) hideHint(control); };
    control.onblur = () => { if (!control.matches(":hover")) hideHint(control); };
  }

  function iconButton(label, shape, action, className = "") {
    const control = button("", action, `oc-ask-icon ${className}`);
    control.setAttribute("aria-label", label);
    const ns = "http://www.w3.org/2000/svg";
    const icon = document.createElementNS(ns, "svg");
    icon.setAttribute("viewBox", "0 0 20 20");
    icon.setAttribute("aria-hidden", "true");
    const path = document.createElementNS(ns, "path");
    path.setAttribute("d", shape);
    icon.append(path);
    control.append(icon);
    bindHint(control, () => control.getAttribute("aria-label"));
    return control;
  }

  function selectionPointer() {
    const pointer = element("span", "oc-ask-pointer");
    const namespace = "http://www.w3.org/2000/svg";
    const icon = document.createElementNS(namespace, "svg");
    icon.setAttribute("viewBox", "0 0 24 24");
    const tip = document.createElementNS(namespace, "path");
    tip.setAttribute("d", "M3 20.5 4.4 9.2a8.1 8.1 0 1 1 7.8 9.2L3 20.5Z");
    const center = document.createElementNS(namespace, "circle");
    center.setAttribute("cx", "12.4");
    center.setAttribute("cy", "10.3");
    center.setAttribute("r", "2.2");
    icon.append(tip, center);
    pointer.append(icon);
    pointer.hidden = true;
    pointer.setAttribute("aria-hidden", "true");
    return pointer;
  }

  function tabFor(panel) {
    return window.__OPENCLAW_NATIVE_BROWSER__?.tabs?.find(tab => tab.id === panel.activeHostedTabId);
  }

  function canAnnotate(tab) {
    return Boolean(tab?.url && tab.url !== "about:blank" && !tab.loading);
  }

  function current(draft) {
    const { panel, tab, sessionKey, path } = draft;
    const selected = tabFor(panel);
    return active === draft && panel.isConnected && panel.browserPanelIsOpen() &&
      panel.sessionKey === sessionKey && location.pathname === path &&
      selected?.id === tab.id && selected.url === tab.url && selected.failed === tab.failed && !selected.loading;
  }

  function close(draft, restore = false) {
    if (active !== draft) return;
    const live = restore && current(draft);
    active = undefined;
    draft.observer?.disconnect();
    draft.listeners?.abort();
    draft.resize?.disconnect();
    clearTimeout(draft.timeout);
    clearTimeout(draft.hoverTimer);
    if (hintOwner && draft.layer?.contains(hintOwner)) hideHint(hintOwner);
    draft.layer?.remove();
    draft.control.setAttribute("aria-pressed", "false");
    if (live) draft.panel.selectHostedTab(draft.tab.id);
  }

  // Open the stock Inspect element mode. It captures the viewport and hands presentation
  // back to the panel while we collect marks. The regular browser menu stays available.
  function start(panel, control) {
    hideHint(control);
    if (active?.panel === panel) {
      close(active, true);
      return;
    }
    const tab = tabFor(panel);
    const root = panel.shadowRoot ?? panel;
    const trigger = root?.querySelector('.bp-toolbar-menu-anchor [aria-haspopup="menu"]');
    if (!panel.browserPanelIsOpen() || !canAnnotate(tab) || !trigger) return;
    if (active) close(active, true);
    if (root.querySelector(".bp-overlay--inspect")) panel.selectHostedTab(tab.id);

    const draft = { panel, tab, control, path: location.pathname, sessionKey: panel.sessionKey,
      markers: [], nextNumber: 1, focusAtStart: root.activeElement ?? document.activeElement,
      listeners: new AbortController() };
    active = draft;
    control.setAttribute("aria-pressed", "true");
    const sync = () => {
      if (!current(draft)) return close(draft);
      if (!draft.menuRequested) {
        // The lazy menu can retain its items while closed or leaving. Its click
        // handler discards selections until the overlay has actually opened.
        if (trigger.getAttribute("aria-expanded") !== "true") return;
        const menuId = trigger.getAttribute("aria-controls");
        const menu = menuId && (root.querySelector(`#${CSS.escape(menuId)}`) ?? document.getElementById(menuId));
        const item = menu?.querySelector('[role="menuitem"][data-value="inspect"]');
        if (menu?.inert || !item || item.disabled || item.getAttribute("aria-disabled") === "true") return;
        draft.menuRequested = true;
        item.click();
      }
      const overlay = root.querySelector(".bp-overlay--inspect");
      const image = overlay?.parentElement.querySelector(".bp-shot");
      if (draft.layer && (!draft.layer.isConnected || image !== draft.image ||
          image.getAttribute("src") !== draft.snapshot.dataUrl)) return close(draft);
      if (draft.layer || !image?.naturalWidth || image.getAttribute("src") !== draft.snapshot?.dataUrl) return;
      clearTimeout(draft.timeout);
      mountEditor(draft, overlay, image);
    };

    draft.observer = new MutationObserver(sync);
    draft.observer.observe(root, { childList: true, subtree: true, attributes: true,
      attributeFilter: ["class", "aria-expanded", "inert", "disabled", "aria-disabled"] });
    root.addEventListener("load", sync, { capture: true, signal: draft.listeners.signal });
    draft.timeout = setTimeout(() => {
      if (active !== draft) return;
      close(draft, true);
      control.title = "Could not open the picker. Try again when the page has loaded.";
    }, 5000);
    if (trigger.getAttribute("aria-expanded") !== "true") trigger.click();
    sync();
    requestAnimationFrame(sync);
  }

  function format(value, limit = 140) {
    return String(value ?? "").replace(/\s+/g, " ").trim().slice(0, limit);
  }

  function point(layer, event) {
    const rect = layer.getBoundingClientRect();
    const clamp = value => Math.min(1, Math.max(0, value));
    return { x: clamp((event.clientX - rect.left) / rect.width),
      y: clamp((event.clientY - rect.top) / rect.height) };
  }

  function region(a, b) {
    return { x: Math.min(a.x, b.x), y: Math.min(a.y, b.y),
      width: Math.abs(a.x - b.x), height: Math.abs(a.y - b.y) };
  }

  function drawBox(box, rect) {
    for (const name of ["x", "y", "width", "height"]) {
      box.style.setProperty(`--mark-${name}`, `${rect[name] * 100}%`);
    }
  }

  async function pickElement(draft, at) {
    const { cssWidth: width, cssHeight: height } = draft.snapshot;
    const hit = { x: Math.min(width - 1, at.x * width), y: Math.min(height - 1, at.y * height) };
    const result = await request({ type: "inspect", tabId: draft.tab.id, ...hit });
    const node = result?.ok && result.node;
    if (!node?.rect) return null;
    const { x, y, width: w, height: h } = node.rect;
    const clamp = n => Math.min(1, Math.max(0, n));
    const rect = region({ x: clamp(x / width), y: clamp(y / height) },
      { x: clamp((x + w) / width), y: clamp((y + h) / height) });
    if (!(rect.width > 0 && rect.height > 0)) return null;
    const tag = format(node.tag, 32);
    const id = format(node.id, 60);
    return { rect, target: `${tag}${id ? `#${id}` : ""}`, name: format(node.name),
      pick: { ...hit, tag: node.tag, id: node.id, name: node.name } };
  }

  function adjustRequest(draft, markers, preview) {
    return request({ type: "ask-adjust", tabId: draft.tab.id, url: draft.tab.url, preview,
      targets: markers.filter(marker => marker.pick).map(marker => ({ number: marker.number,
        ...marker.pick, edits: marker.edits ?? {} })) });
  }

  function adjustedBounds(original, reply) {
    const clamp = value => Math.min(1, Math.max(0, value));
    const { width, height, x, y } = original;
    return region({ x: clamp(x / reply.cssWidth), y: clamp(y / reply.cssHeight) },
      { x: clamp((x + width) / reply.cssWidth), y: clamp((y + height) / reply.cssHeight) });
  }

  async function adjustForm({ draft, marker, card, inline, title, compare, adjust, position, sampleColor, onCancel, onApply }) {
    const defaults = await adjustRequest(draft, [marker], false);
    if (!current(draft) || card.hidden || !card.contains(inline)) return;
    const form = element("form", "oc-ask-adjust-form");
    const inputs = new Map();
    const error = element("div", "oc-ask-error");
    error.setAttribute("role", "alert");
    error.textContent = defaults?.ok ? "" : (defaults?.error || "Could not read the selected element.");
    const values = defaults?.defaults?.[0];
    const grid = element("div", "oc-ask-adjust-grid");
    if (values) for (const [key, label, type, min, max] of fields) {
      const row = element("label", "", label);
      const input = element("input");
      input.type = type === "color" ? "text" : type;
      const saved = marker.edits?.[key];
      input.value = marker.pendingEdits?.[key] ?? (type === "color" ? colorValue(saved)?.display : saved) ?? "";
      if (type === "color") {
        input.setAttribute("aria-label", label);
        input.maxLength = 40;
        input.spellcheck = false;
        const color = element("input");
        color.type = "color";
        color.setAttribute("aria-label", `Pick ${label.toLowerCase()}`);
        const original = colorValue(values[key]);
        input.placeholder = original?.display ?? values[key] ?? "Custom";
        const dropper = iconButton(`Sample ${label.toLowerCase()} from page`,
          "m11 5 4 4m-9 3 6-6 3 3-6 6-4 1zm7-7 2-2 3 3-2 2", () => {
            hideHint(dropper);
            sampleColor(dropper, hex => setColor(hex));
          }, "oc-ask-quiet oc-ask-color-sample");
        const setColor = hex => {
          input.value = colorValue(hex).display;
          input.dispatchEvent(new Event("input", { bubbles: true }));
        };
        const updateColor = () => {
          const parsed = input.value.trim() ? colorValue(input.value) : original;
          const issue = !input.value.trim() ? "" : !parsed ? "Enter RGB, RGBA, or a six-digit hex color."
            : parsed.opaque ? "" : "This desktop build previews opaque colors. Use an alpha of 1.";
          input.setCustomValidity(issue);
          if (parsed || !input.value.trim()) color.value = parsed?.hex ?? "#ffffff";
        };
        input.oninput = updateColor;
        color.oninput = () => setColor(color.value);
        updateColor();
        const colors = element("span", "oc-ask-color-controls");
        colors.append(color, input, dropper);
        row.append(colors);
      } else {
        if (type === "number") {
          input.min = min;
          input.max = max;
          input.setAttribute("aria-label", `${label} in pixels`);
          input.placeholder = values[key]?.match(/^(-?[\d.]+)px$/)?.[1] ?? "Mixed";
          const measure = element("span", "oc-ask-measure");
          const unit = element("span", "oc-ask-unit", "px");
          unit.setAttribute("aria-hidden", "true");
          measure.append(input, unit);
          row.append(measure);
        } else {
          input.maxLength = 500;
          input.disabled = values.text === null;
          input.placeholder = values.text ?? "Text unavailable";
          row.append(input);
        }
      }
      inputs.set(key, input);
      grid.append(row);
    }

    const remember = () => {
      marker.pendingEdits = Object.fromEntries([...inputs].map(([key, input]) => [key, input.value]));
    };
    form.oninput = remember;

    const actions = element("div", "oc-ask-actions");
    const cancel = button("Cancel", onCancel, "oc-ask-quiet oc-ask-cancel");
    const apply = iconButton("Apply changes", "m5 10 3 3 7-7", undefined, "oc-ask-primary");
    apply.type = "submit";
    apply.disabled = !values;
    const reset = iconButton("Reset adjustments", "M4 9a6 6 0 1 1 1 4m-1-8v4h4", () => {
      if (draft.rendering) return;
      hideHint(reset);
      for (const input of inputs.values()) {
        input.value = "";
        input.dispatchEvent(new Event("input"));
      }
      remember();
      form.requestSubmit();
    }, "oc-ask-quiet");
    reset.disabled = !values;
    actions.append(cancel, element("span", "oc-ask-spacer"), compare, reset, apply);
    form.append(grid, error, actions);
    inline.classList.add("oc-ask-comment-line--expanded");
    adjust.setAttribute("aria-expanded", "true");
    card.append(title, form);
    card.classList.add("oc-ask-note--adjust");
    position();
    form.onsubmit = async event => {
      event.preventDefault();
      if (draft.rendering) return;
      hideHint(apply);
      const proposed = Object.fromEntries([...inputs].flatMap(([key, input]) => {
        if (!input.value) return [];
        if (key === "color" || key === "background") {
          const parsed = colorValue(input.value);
          return parsed?.opaque ? [[key, parsed.hex]] : [];
        }
        return [[key, input.type === "number" ? input.valueAsNumber : input.value]];
      }));
      for (const control of form.querySelectorAll("button, input")) control.disabled = true;
      apply.setAttribute("aria-busy", "true");
      error.textContent = await onApply(proposed);
      if (!form.isConnected) return;
      apply.removeAttribute("aria-busy");
      for (const control of form.querySelectorAll("button, input")) control.disabled = false;
      if (inputs.get("text")) inputs.get("text").disabled = values.text === null;
    };
    if (card.getRootNode().activeElement === adjust) {
      cancel.focus({ preventScroll: true });
    }
  }

  function mountEditor(draft, overlay, image) {
    const layer = element("div", "oc-ask-layer");
    const surface = element("div", "oc-ask-surface");
    surface.tabIndex = -1;
    const pointer = selectionPointer();
    const outline = element("div", "oc-ask-outline");
    outline.hidden = true;
    const marked = element("div", "oc-ask-marks");
    const card = element("section", "oc-ask-note");
    card.hidden = true;
    const adjusted = element("img", "oc-ask-adjusted");
    adjusted.alt = "Proposed changes on the current page";
    adjusted.hidden = true;
    const status = element("div", "oc-ask-status");
    status.setAttribute("role", "status");
    const compare = iconButton("Show original", "M9 4H5a1 1 0 0 0-1 1v10a1 1 0 0 0 1 1h4m2-12h4a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1h-4m-1-13v14", () => {
      if (draft.rendering) return;
      adjusted.hidden = !adjusted.hidden;
      refresh();
    }, "oc-ask-quiet");
    compare.hidden = true;
    draft.layer = layer;
    draft.image = image;
    let badges = [];
    let editedMarker;
    let colorSample;
    const magnifier = element("div", "oc-ask-color-magnifier");
    const pixels = element("canvas");
    pixels.width = pixels.height = 9;
    magnifier.append(pixels);
    magnifier.hidden = true;
    magnifier.setAttribute("aria-hidden", "true");

    function sampleColor(control, onPick) {
      const source = (!adjusted.hidden && draft.adjusted?.image) || draft.image;
      if (draft.rendering || !source?.naturalWidth || !source.naturalHeight) return;
      const ctx = pixels.getContext("2d", { willReadFrequently: true });
      if (!ctx) return;
      colorSample = { control, onPick, source, ctx };
      dismissComment();
      showOutline();
      showPointer();
      surface.setAttribute("data-color-sampling", "");
      surface.focus({ preventScroll: true });
    }

    function readSample(event) {
      const { source, ctx } = colorSample;
      const at = point(layer, event);
      const x = Math.min(source.naturalWidth - 1, Math.floor(at.x * source.naturalWidth));
      const y = Math.min(source.naturalHeight - 1, Math.floor(at.y * source.naturalHeight));
      ctx.clearRect(0, 0, 9, 9);
      ctx.drawImage(source, x - 4, y - 4, 9, 9, 0, 0, 9, 9);
      const [red, green, blue] = ctx.getImageData(4, 4, 1, 1).data;
      const { clientWidth: width, clientHeight: height } = layer;
      const left = at.x * width + 16;
      const top = at.y * height + 16;
      magnifier.style.left = `${Math.max(0, Math.min(left, width - 72))}px`;
      magnifier.style.top = `${Math.max(0, Math.min(top, height - 72))}px`;
      magnifier.hidden = false;
      return colorValue(`rgb(${red}, ${green}, ${blue})`).hex;
    }

    function finishSample(value, restoreFocus = true) {
      const { control, onPick } = colorSample;
      colorSample = undefined;
      magnifier.hidden = true;
      surface.removeAttribute("data-color-sampling");
      card.hidden = false;
      if (value) onPick(value);
      positionCard();
      if (restoreFocus) control.focus({ preventScroll: true });
    }

    function dismissComment() {
      if (hintOwner && card.contains(hintOwner)) hideHint(hintOwner);
      card.hidden = true;
    }

    async function renderAdjustments(markers, showPreview = true) {
      if (!markers.some(marker => Object.keys(marker.edits ?? {}).length)) {
        draft.adjusted = undefined;
        adjusted.hidden = true;
        return "";
      }
      draft.rendering = true;
      try {
        const reply = await adjustRequest(draft, markers, true);
        if (!current(draft)) return "";
        if (!reply?.ok || !reply.dataUrl) return reply?.error || "Could not render these changes.";
        const image = new Image();
        image.src = reply.dataUrl;
        try { await image.decode(); } catch { return "Could not show these changes."; }
        if (!current(draft)) return "";
        draft.adjusted = { image, boxes: new Map(reply.rects.map(({ number, rect }) =>
          [number, adjustedBounds(rect, reply)])) };
        adjusted.src = reply.dataUrl;
        adjusted.hidden = !showPreview;
        return "";
      } finally {
        draft.rendering = false;
      }
    }
    async function attach(line) {
      if (draft.rendering || !draft.markers.length || !current(draft)) return;
      showPointer();
      showOutline();
      if (!draft.adjusted && draft.markers.some(marker => Object.keys(marker.edits ?? {}).length)) {
        const error = await renderAdjustments(draft.markers);
        if (!current(draft) || card.hidden || !card.contains(line)) return;
        if (error) {
          status.textContent = error;
          return;
        }
        refresh();
      }
      status.textContent = addAnnotationToChat(draft) ? "" : "Could not attach the annotation. Check the chat’s attachment limit.";
    }

    function positionBadges() {
      const positions = [];
      for (const { badge, rect } of badges) {
        const position = badgePosition(rect, layer.clientWidth, layer.clientHeight, positions);
        positions.push(position);
        badge.style.left = `${position.x}px`;
        badge.style.top = `${position.y}px`;
        badge.toggleAttribute("data-remove-right", position.x < 28);
      }
    }

    async function removeMarker(marker) {
      if (draft.rendering) return;
      const remaining = draft.markers.filter(entry => entry !== marker);
      if (draft.adjusted && Object.keys(marker.edits ?? {}).length) {
        const error = await renderAdjustments(remaining, !adjusted.hidden);
        if (!current(draft)) return;
        if (error) {
          status.textContent = error;
          return;
        }
      }
      const markerHadFocus = marked.contains(marked.getRootNode().activeElement);
      draft.markers = remaining;
      if (editedMarker === marker) {
        dismissComment();
        editedMarker = undefined;
      }
      refresh();
      if (card.hidden) surface.focus({ preventScroll: true });
      else if (markerHadFocus) card.querySelector("textarea").focus({ preventScroll: true });
    }

    function refresh() {
      if (hintOwner && marked.contains(hintOwner)) hideHint(hintOwner);
      marked.replaceChildren();
      badges = [];
      for (const marker of draft.markers) {
        const box = element("div", "oc-ask-mark");
        box.toggleAttribute("data-area", !marker.pick);
        const rect = (!adjusted.hidden && draft.adjusted?.boxes.get(marker.number)) || marker.rect;
        drawBox(box, rect);
        const badge = button(String(marker.number), () => { if (!draft.rendering) edit(marker); }, "oc-ask-badge");
        badge.setAttribute("aria-label", `Edit marker ${marker.number}`);
        badge.setAttribute("aria-keyshortcuts", "Delete");
        badge.onkeydown = event => {
          if (event.key !== "Delete") return;
          event.preventDefault();
          void removeMarker(marker);
        };
        const remove = button("×", () => { void removeMarker(marker); }, "oc-ask-remove-marker");
        remove.setAttribute("aria-label", `Remove marker ${marker.number}`);
        bindHint(remove, () => "Remove marker");
        const controls = element("span", "oc-ask-marker-controls");
        controls.append(badge, remove);
        badges.push({ badge: controls, rect });
        marked.append(box, controls);
      }
      positionBadges();
      compare.hidden = !draft.adjusted;
      compare.setAttribute("aria-label", adjusted.hidden ? "Show changes" : "Show original");
      if (hintOwner === compare) showHint(compare, compare.getAttribute("aria-label"));
      positionCard();
    }

    function positionCard() {
      if (card.hidden || !editedMarker) return;
      const { clientWidth: width, clientHeight: height } = layer;
      const advanced = card.classList.contains("oc-ask-note--adjust");
      const note = card.querySelector("textarea");
      const scrollTop = note.scrollTop;
      note.style.height = "0px";
      const available = advanced ? Math.floor(height / 3) : height - 32;
      note.style.height = `${Math.max(0, Math.min(note.scrollHeight, available))}px`;
      if (note.selectionEnd === note.value.length) note.scrollTop = note.scrollHeight;
      else note.scrollTop = scrollTop;
      const { anchor, number, pick } = editedMarker;
      const adjustedRect = !adjusted.hidden && draft.adjusted?.boxes.get(number);
      const rect = adjustedRect || editedMarker.rect;
      const anchorY = adjustedRect ? rect.y + rect.height / 2 : anchor.y;
      const left = rect.x * width;
      const right = (rect.x + rect.width) * width;
      const above = rect.y * height - card.offsetHeight - 13;
      const below = (rect.y + rect.height) * height + 8;
      let x = left + 8;
      let y = below + card.offsetHeight > height - 8 && above >= 8 ? above : below;
      if (pick && right + 14 + card.offsetWidth <= width - 8) {
        x = right + 14;
        y = anchorY * height - 17;
      } else if (pick && left - 8 - card.offsetWidth >= 8) {
        x = left - 8 - card.offsetWidth;
        y = anchorY * height - 17;
      }
      card.style.left = `${Math.max(8, Math.min(x, width - card.offsetWidth - 8))}px`;
      card.style.top = `${Math.max(8, Math.min(y, height - card.offsetHeight - 8))}px`;
    }

    function edit(marker) {
      if (hintOwner && card.contains(hintOwner)) hideHint(hintOwner);
      editedMarker = marker;
      status.textContent = "";
      card.classList.remove("oc-ask-note--adjust");
      const heading = element("div", "oc-ask-note-title");
      heading.append(element("span", "oc-ask-number", String(marker.number)),
        element("span", "oc-ask-target-label", markerLabel(marker)));
      const note = element("textarea");
      note.value = marker.note;
      note.maxLength = 500;
      note.rows = 1;
      note.placeholder = "Add a comment…";
      note.setAttribute("aria-label", `Note ${marker.number}`);
      note.oninput = () => {
        marker.note = note.value;
        positionCard();
      };
      const line = element("form", "oc-ask-comment-line");
      note.onkeydown = event => {
        if (event.key === "Enter" && !event.shiftKey && !event.isComposing &&
            !line.classList.contains("oc-ask-comment-line--expanded")) {
          event.preventDefault();
          line.requestSubmit();
        }
      };
      if (marker.pick) {
        const adjust = iconButton("Adjust element", "M3 6h6m4 0h4M3 14h3m4 0h7M9 6a2 2 0 1 0 4 0a2 2 0 1 0-4 0ZM6 14a2 2 0 1 0 4 0a2 2 0 1 0-4 0Z", async () => {
          if (draft.rendering || adjust.getAttribute("aria-busy") === "true") return;
          hideHint(adjust);
          if (card.classList.contains("oc-ask-note--adjust")) return edit(marker);
          adjust.setAttribute("aria-busy", "true");
          try {
            await adjustForm({ draft, marker, card, inline: line, title: heading, compare, adjust,
              position: positionCard, sampleColor,
              onCancel() {
                marker.pendingEdits = undefined;
                edit(marker);
              },
              async onApply(edits) {
                const changed = draft.markers.map(entry => entry === marker ? { ...entry, edits } : entry);
                const error = await renderAdjustments(changed);
                if (!error && current(draft)) {
                  marker.edits = edits;
                  marker.pendingEdits = undefined;
                  refresh();
                }
                return error;
              },
            });
          } finally {
            adjust.removeAttribute("aria-busy");
          }
        }, "oc-ask-quiet oc-ask-adjust");
        adjust.setAttribute("aria-expanded", "false");
        line.append(adjust);
      }
      const confirm = iconButton("Add annotation to chat", "m5 10 3 3 7-7", undefined, "oc-ask-primary oc-ask-confirm");
      confirm.type = "submit";
      bindHint(confirm, () => "Add to chat", "Enter");
      line.onsubmit = async event => {
        event.preventDefault();
        if (confirm.disabled) return;
        hideHint(confirm);
        confirm.disabled = true;
        try {
          await attach(line);
        } finally {
          confirm.disabled = false;
        }
      };
      line.append(note, compare, confirm);
      card.replaceChildren(line);
      card.hidden = false;
      positionCard();
      note.focus({ preventScroll: true });
    }

    function showOutline(rect) {
      outline.hidden = !rect;
      if (rect) drawBox(outline, rect);
    }

    function showPointer(at) {
      pointer.hidden = !at;
      surface.toggleAttribute("data-ask-pointer", Boolean(at));
      if (!at) return;
      pointer.style.left = `${at.x * 100}%`;
      pointer.style.top = `${at.y * 100}%`;
      pointer.classList.toggle("oc-ask-pointer--left", (1 - at.x) * layer.clientWidth < 24);
      pointer.classList.toggle("oc-ask-pointer--below", at.y * layer.clientHeight < 24);
    }

    let drag;
    let picking = false;
    let hoverVersion = 0;
    surface.onpointermove = event => {
      if (colorSample) return void readSample(event);
      if (!adjusted.hidden) return showPointer();
      const at = point(layer, event);
      if (drag?.id === event.pointerId) {
        showPointer();
        outline.dataset.kind = "region";
        showOutline(region(drag.start, at));
        return;
      }
      showPointer(event.pointerType === "touch" ? undefined : at);
      if (picking) return;
      const version = ++hoverVersion;
      outline.dataset.kind = "element";
      clearTimeout(draft.hoverTimer);
      draft.hoverTimer = setTimeout(async () => {
        const target = await pickElement(draft, at);
        if (current(draft) && version === hoverVersion) showOutline(target?.rect);
      }, 70);
    };
    surface.onpointerleave = () => {
      magnifier.hidden = true;
      showPointer();
      if (drag) return;
      hoverVersion++;
      showOutline();
    };
    surface.onpointerdown = event => {
      if (event.button !== 0 || drag || picking) return;
      event.preventDefault();
      if (colorSample) return;
      if (!card.hidden) {
        dismissComment();
        surface.focus({ preventScroll: true });
        return;
      }
      if (draft.rendering) return;
      if (draft.markers.length >= limit) {
        edit(draft.markers.at(-1));
        return;
      }
      if (!adjusted.hidden) {
        if (editedMarker) edit(editedMarker);
        return;
      }
      hoverVersion++;
      showPointer();
      drag = { id: event.pointerId, start: point(layer, event), x: event.clientX, y: event.clientY };
      surface.setPointerCapture(event.pointerId);
    };
    surface.onpointercancel = () => { drag = undefined; showPointer(); showOutline(); };
    surface.onpointerup = async event => {
      if (colorSample && event.button === 0) return finishSample(readSample(event));
      if (drag?.id !== event.pointerId) return;
      const start = drag;
      drag = undefined;
      const at = point(layer, event);
      picking = true;
      const marker = Math.hypot(event.clientX - start.x, event.clientY - start.y) >= 7
        ? { rect: region(start.start, at) }
        : await pickElement(draft, at);
      picking = false;
      if (!current(draft)) return;
      showOutline();
      if (!marker || marker.rect.width === 0 || marker.rect.height === 0) {
        status.textContent = "Choose another point or drag around an area";
        return;
      }
      marker.number = draft.nextNumber++;
      marker.note = "";
      marker.anchor = at;
      draft.markers.push(marker);
      draft.adjusted = undefined;
      refresh();
      edit(marker);
    };

    window.addEventListener("pointerdown", event => {
      const path = event.composedPath();
      if (colorSample && !path.includes(layer)) finishSample(undefined, false);
      if (card.hidden || path.includes(card) || path.includes(surface)) return;
      if (!draft.rendering && path.some(target => target?.matches?.(".oc-ask-remove-marker"))) return;
      dismissComment();
    }, { capture: true, signal: draft.listeners.signal });
    layer.onkeydown = event => {
      if (event.key === "Escape" && !event.isComposing) {
        event.stopPropagation();
        if (colorSample) finishSample();
        else if (!card.hidden) {
          dismissComment();
          surface.focus({ preventScroll: true });
        } else {
          close(draft, true);
          draft.control.focus();
        }
      }
    };
    layer.append(adjusted, surface, outline, marked, pointer, card, magnifier, status);
    overlay.after(layer);
    const root = draft.control.getRootNode();
    if (draft.focusAtStart === (root.activeElement ?? document.activeElement)) {
      surface.focus({ preventScroll: true });
    }
    const position = () => {
      const stage = overlay.parentElement.getBoundingClientRect();
      const bounds = image.getBoundingClientRect();
      layer.style.left = `${bounds.left - stage.left}px`;
      layer.style.top = `${bounds.top - stage.top}px`;
      layer.style.width = `${bounds.width}px`;
      layer.style.height = `${bounds.height}px`;
    };
    position();
    draft.resize = new ResizeObserver(() => {
      if (!layer.isConnected) return;
      position();
      positionBadges();
      positionCard();
    });
    draft.resize.observe(image);
    draft.resize.observe(overlay.parentElement);
  }

  function annotatedImage(draft) {
    const canvas = element("canvas");
    const image = draft.adjusted?.image ?? draft.image;
    const scale = Math.min(1, 1600 / Math.max(image.naturalWidth, image.naturalHeight));
    canvas.width = Math.round(image.naturalWidth * scale);
    canvas.height = Math.round(image.naturalHeight * scale);
    const { width, height } = canvas;
    const ctx = canvas.getContext("2d");
    const accent = getComputedStyle(draft.layer.querySelector(".oc-ask-outline")).borderTopColor;
    ctx.drawImage(image, 0, 0, width, height);
    ctx.lineWidth = 2;
    const radius = 10;
    ctx.font = "bold 12px system-ui";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    const badges = [];
    for (const marker of draft.markers) {
      const { number } = marker;
      const rect = draft.adjusted?.boxes.get(number) ?? marker.rect;
      const x = rect.x * width;
      const y = rect.y * height;
      ctx.strokeStyle = accent;
      ctx.setLineDash(marker.pick ? [] : [5, 3]);
      ctx.strokeRect(x, y, rect.width * width, rect.height * height);
      ctx.setLineDash([]);
      const badge = badgePosition(rect, width, height, badges);
      badges.push(badge);
      const cx = Math.min(badge.x + 11.5, width - radius);
      const cy = Math.min(badge.y + 11.5, height - radius);
      ctx.beginPath();
      ctx.arc(cx, cy, radius, 0, Math.PI * 2);
      ctx.fillStyle = accent;
      ctx.fill();
      ctx.strokeStyle = "#ffffff";
      ctx.stroke();
      ctx.fillStyle = "#101014";
      ctx.fillText(String(number), cx, cy + 1);
    }
    return canvas.toDataURL("image/png");
  }

  function addAnnotationToChat(draft) {
    const page = new URL(draft.tab.url);
    const title = format(draft.tab.title) || page.hostname;
    const event = new CustomEvent("openclaw:browser-annotation", { cancelable: true, detail: {
      dataUrl: annotatedImage(draft), fileName: "annotated-page.png",
      modelContext: annotationMessage(draft.markers),
      card: { title, displayUrl: page.hostname, markedRegionCount: draft.markers.length,
        inspectedElement: draft.markers.some(marker => Boolean(marker.pick)) },
    } });
    window.dispatchEvent(event);
    if (event.defaultPrevented) close(draft, true);
    return event.defaultPrevented;
  }

  function removeToolbar(panel, replacement) {
    const { control } = panels.get(panel);
    if (active?.control === control) {
      if (replacement) {
        active.control = replacement;
        replacement.setAttribute("aria-pressed", "true");
      } else {
        close(active);
      }
    }
    const toolbar = control.closest(".bp-toolbar");
    hideHint(control);
    control.remove();
    if (!toolbar?.querySelector(".oc-ask-button")) toolbar?.removeAttribute("data-oc-ask-toolbar");
    panels.delete(panel);
  }

  const sync = () => {
    if (active && !current(active)) close(active);
    const visible = new Set();
    let availableToolbar;
    for (const panel of document.querySelectorAll(`${browserPanelSelector}[data-native-browser-scope]`)) {
      if (!panel.sessionKey || !panel.browserPanelIsOpen()) continue;
      const tab = tabFor(panel);
      if (!canAnnotate(tab)) continue;
      const root = panel.shadowRoot ?? panel;
      const address = root.querySelector(".bp-toolbar-location");
      if (!address) continue;
      visible.add(panel);
      let entry = panels.get(panel);
      if (entry?.address !== address || !entry.control.isConnected) {
        const control = button("", () => start(panel, control), "oc-ask-button");
        const label = labelToolbar(control);
        control.setAttribute("aria-pressed", "false");
        control.setAttribute("aria-keyshortcuts", "Control+Shift+.");
        bindHint(control, () => toolbarInstruction(control.getAttribute("aria-label")), "Ctrl+Shift+.");
        if (entry) removeToolbar(panel, control);
        address.before(control);
        address.closest(".bp-toolbar")?.setAttribute("data-oc-ask-toolbar", "");
        entry = { address, control, ...label };
        panels.set(panel, entry);
      }
      const { control, name, description } = entry;
      const action = annotationAction(tab.url, tab.failed);
      if (name.textContent !== action) {
        name.textContent = action;
        description.textContent = toolbarInstruction(action);
        control.setAttribute("aria-label", action);
        if (hintOwner === control) showHint(control, toolbarInstruction(action), "Ctrl+Shift+.");
      }
      availableToolbar ??= control;
    }
    for (const panel of panels.keys()) {
      if (!visible.has(panel)) removeToolbar(panel);
    }
    if (!recentToolbar?.isConnected) recentToolbar = availableToolbar;
  };
  const toolbarObserver = new MutationObserver(records => {
    const affectsToolbar = records.some(record => {
      if (record.target.closest?.(browserPanelSelector)) return true;
      if (record.type !== "childList") return false;
      return [...record.addedNodes, ...record.removedNodes].some(node =>
        node.matches?.(browserPanelSelector) || node.querySelector?.(browserPanelSelector));
    });
    if (affectsToolbar) sync();
  });
  toolbarObserver.observe(document, { childList: true, subtree: true, attributes: true,
    attributeFilter: ["data-native-browser-scope"] });
  window.addEventListener("openclaw:native-browser-state", sync);
  window.addEventListener("openclaw:panel-hosted-tabs-change", sync);
  sync();

  const shortcut = event => {
    if (event.key === "Escape" && hintOwner) {
      hideHint(hintOwner);
      event.preventDefault();
      return;
    }
    if (event.defaultPrevented || event.repeat || !event.ctrlKey || !event.shiftKey ||
        event.altKey || event.metaKey || event.code !== "Period" ||
        event.composedPath().some(target => target?.isContentEditable ||
          target?.matches?.("input, textarea, select, [role='textbox']"))) return;
    const control = active?.control ?? recentToolbar;
    if (!control?.isConnected || control.disabled) return;
    event.preventDefault();
    control.click();
  };
  window.addEventListener("keydown", shortcut);

  const stopObserving = observe((message, reply) => {
    if (!reply?.ok) return;
    if (message.type === "snapshot" && active?.tab.id === message.tabId) {
      if (!(reply.cssWidth > 0 && reply.cssHeight > 0 && reply.dataUrl)) return;
      if (!active.layer) active.snapshot = reply;
      else if (active.snapshot.dataUrl !== reply.dataUrl || active.snapshot.cssWidth !== reply.cssWidth ||
          active.snapshot.cssHeight !== reply.cssHeight) close(active, true);
      return;
    }
    if (message.type !== "present") return;
    sync();
    if (!message.visible || !message.rect) return;
    for (const [panel, { control }] of panels) {
      if (panel.getAttribute("data-native-browser-scope") === message.scope) {
        recentToolbar = control;
        break;
      }
    }
  });
  return () => {
    stopObserving();
    toolbarObserver.disconnect();
    window.removeEventListener("openclaw:native-browser-state", sync);
    window.removeEventListener("openclaw:panel-hosted-tabs-change", sync);
    window.removeEventListener("keydown", shortcut);
    if (active) close(active, true);
    hint?.remove();
    for (const panel of panels.keys()) removeToolbar(panel);
  };
}

export default {
  id: "arcforgelabs-robo-local-browser",
  activate(host) {
    const bridge = window.__OPENCLAW_ASK_PAGE__;
    if (window !== window.top) return;
    const stopToolbar = bridge?.version === 1 ? activate(bridge) : undefined;
    let stopHandoffs;
    try {
      stopHandoffs = activateHandoffs(host, window.__OPENCLAW_NATIVE_BROWSER_AGENT__);
    } catch (error) {
      stopToolbar?.();
      throw error;
    }
    if (!stopToolbar && !stopHandoffs) return;
    return () => {
      try {
        stopHandoffs?.();
      } finally {
        stopToolbar?.();
      }
    };
  },
};
