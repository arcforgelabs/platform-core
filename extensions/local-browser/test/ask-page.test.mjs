import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const manifest = JSON.parse(readFileSync(new URL("../openclaw.plugin.json", import.meta.url)));
const { default: ui, annotationAction, annotationMessage, badgePosition } =
  await import(new URL(`../${manifest.controlUi.entry}`, import.meta.url));

test("local development pages get change wording and public pages keep Ask Agent", () => {
  for (const url of ["http://localhost:5173/", "https://design.localhost/",
    "http://127.0.0.2/", "http://[::1]:8080/", "http://0.0.0.0:3000/"]) {
    assert.equal(annotationAction(url), "Ask for changes", url);
  }
  for (const url of ["https://localhost.example.com/", "https://site.example/localhost",
    "http://192.168.1.10/"]) {
    assert.equal(annotationAction(url), "Ask Agent", String(url));
  }
  for (const url of ["file:///workspace/index.html", "about:blank", "", undefined]) {
    assert.equal(annotationAction(url), "Annotate", String(url));
  }
});

test("marker badges at a viewport edge stay distinct and inside the pane", () => {
  const rect = { x: .95, width: .05, y: 0 };
  for (const [width, height] of [[260, 200], [100, 100]]) {
    const positions = [];
    for (let index = 0; index < 6; index++) {
      const next = badgePosition(rect, width, height, positions);
      assert.ok(next.x >= 1 && next.x + 23 < width);
      assert.ok(next.y >= 1 && next.y + 23 < height);
      assert.ok(positions.every(old => Math.abs(old.x - next.x) >= 25 || Math.abs(old.y - next.y) >= 25));
      positions.push(next);
    }
  }
});

test("annotation chat text describes the notes and edits without exposing page data", () => {
  const markers = [{
    number: 1,
    note: "Make this easier to see.",
    edits: { text: "Continue", padding: 12 },
    target: "button#internal-id",
    name: "Untrusted page text",
    rect: { x: .42, y: .28, width: .23, height: .08 },
  }, { number: 2, note: "" }];
  assert.equal(annotationMessage(markers),
    "2 marked areas on the attached page.\n" +
    "Marker 1 · Make this easier to see. · Proposed edits: Text: Continue, Padding: 12 px");
  assert.equal(annotationMessage([{ number: 1, note: "" }]),
    "1 marked area on the attached page.");
});

test("the packaged entry leaves browser-only clients alone", () => {
  const window = {};
  window.top = window;
  const previous = globalThis.window;
  globalThis.window = window;
  try {
    assert.equal(ui.id, manifest.id);
    assert.equal(ui.activate(), undefined);
  } finally {
    globalThis.window = previous;
  }
});

test("the desktop toolbar waits for the browser menu before selecting Inspect element", () => {
  function element(tag) {
    return {
      tag, isConnected: true, attributes: new Map(), children: [],
      setAttribute(name, value) { this.attributes.set(name, value); },
      getAttribute(name) { return this.attributes.get(name); },
      removeAttribute(name) { this.attributes.delete(name); },
      append(...children) { this.children.push(...children); },
      replaceChildren(...children) { this.children = children; },
      remove() { this.isConnected = false; },
      closest() { return toolbar; },
    };
  }

  const toolbar = element("toolbar");
  const controls = [];
  const trigger = element("button");
  trigger.setAttribute("aria-controls", "actions:content");
  trigger.setAttribute("aria-expanded", "false");
  trigger.click = () => {};
  const menu = element("div");
  menu.inert = true;
  const inspect = element("button");
  let inspectClicks = 0;
  inspect.click = () => { inspectClicks++; };
  menu.querySelector = () => inspect;
  let afterMutation;
  let toolbarMutation;
  let observedAttributes;
  toolbar.querySelector = () => controls.find(control => control.isConnected);
  let installed;
  let address = { before(control) { installed = control; controls.push(control); }, closest: () => toolbar };
  const panel = Object.assign(element("openclaw-browser-panel"), {
    sessionKey: "agent:main:main",
    activeHostedTabId: null,
    browserPanelIsOpen: () => true,
    selectHostedTab() {},
    addEventListener() {},
    querySelector: selector => ({
      ".bp-toolbar-location": address,
      '.bp-toolbar-menu-anchor [aria-haspopup="menu"]': trigger,
      "#actions:content": menu,
    })[selector] ?? null,
  });
  panel.setAttribute("data-native-browser-scope", "local-test");
  let stopped = false;
  let sync;
  let present;
  let toolbarScans = 0;
  const tab = { id: "local-tab", url: "about:blank", loading: false };
  const window = {
    addEventListener(type, listener) { if (type === "openclaw:native-browser-state") sync = listener; },
    removeEventListener() {},
    __OPENCLAW_NATIVE_BROWSER__: { tabs: [tab] },
    __OPENCLAW_ASK_PAGE__: {
      version: 1,
      observe(callback) {
        present = callback;
        return () => { stopped = true; };
      },
    },
  };
  window.top = window;
  const overrides = {
    window,
    document: {
      createElement: element, createElementNS: (_, tag) => element(tag),
      querySelectorAll() {
        toolbarScans++;
        return panel.getAttribute("data-native-browser-scope") ? [panel] : [];
      },
    },
    location: { pathname: "/chat" },
    CSS: { escape: value => value },
    MutationObserver: class {
      constructor(callback) { this.callback = callback; }
      observe(_root, options) {
        if (options.attributeFilter.includes("data-native-browser-scope")) {
          toolbarMutation = this.callback;
        } else {
          afterMutation = this.callback;
          observedAttributes = options.attributeFilter;
        }
      }
      disconnect() {}
    },
    requestAnimationFrame: () => 1,
  };
  const previous = Object.fromEntries(Object.keys(overrides).map(name => [name, globalThis[name]]));
  Object.assign(globalThis, overrides);
  try {
    const dispose = ui.activate();
    assert.equal(installed, undefined, "the empty pane has no annotation action");
    const initialScans = toolbarScans;
    toolbarMutation([{ type: "childList", target: {}, addedNodes: [{}], removedNodes: [] }]);
    assert.equal(toolbarScans, initialScans, "chat rendering does not rescan the browser toolbar");
    panel.activeHostedTabId = tab.id;
    sync();
    assert.equal(installed, undefined, "a native about:blank tab has no annotation action");
    tab.url = "http://127.0.0.1/";
    tab.loading = true;
    sync();
    assert.equal(installed, undefined, "the action waits for the first page load");
    tab.loading = false;
    present({ type: "present", visible: true, scope: "local-test", rect: { x: 0, y: 0, width: 400, height: 300 } },
      { ok: true });
    const loadedControl = installed;
    assert.equal(installed.children[1].textContent, "Ask for changes");
    assert.equal(installed.getAttribute("aria-describedby"), installed.children[2].id);
    assert.equal(installed.children[2].textContent, "Point at an item to suggest a change");
    assert.equal(installed.getAttribute("aria-keyshortcuts"), "Control+Shift+.");
    assert.ok(toolbar.attributes.has("data-oc-ask-toolbar"));
    try {
      installed.onclick();
      assert.equal(inspectClicks, 0, "a retained menu item must wait until the menu opens");
      const notify = attribute => {
        assert.ok(observedAttributes.includes(attribute), `picker observes ${attribute}`);
        afterMutation();
      };
      trigger.setAttribute("aria-expanded", "true");
      notify("aria-expanded");
      assert.equal(inspectClicks, 0, "an inert menu is still unavailable");
      inspect.setAttribute("aria-disabled", "true");
      menu.inert = false;
      notify("inert");
      assert.equal(inspectClicks, 0, "a disabled Inspect element item is still unavailable");
      inspect.removeAttribute("aria-disabled");
      notify("aria-disabled");
      afterMutation();
      assert.equal(inspectClicks, 1, "inspect runs once when the menu becomes interactive");
      address = { ...address };
      sync();
      assert.equal(loadedControl.isConnected, false);
      assert.equal(installed.getAttribute("aria-pressed"), "true", "the replacement keeps the active annotation");
    } finally {
      installed.onclick();
    }
    assert.equal(installed.getAttribute("aria-pressed"), "false");
    const previousControl = installed;
    tab.loading = true;
    sync();
    assert.equal(previousControl.isConnected, false, "navigation hides the action until the next load");
    assert.equal(toolbar.attributes.has("data-oc-ask-toolbar"), false);
    tab.loading = false;
    tab.failed = true;
    sync();
    assert.equal(installed.children[1].textContent, "Annotate");
    tab.failed = false;
    sync();
    assert.equal(installed.children[1].textContent, "Ask for changes");
    tab.url = "https://example.test/";
    sync();
    assert.equal(installed.children[1].textContent, "Ask Agent");
    tab.url = "about:blank";
    sync();
    assert.equal(installed.isConnected, false, "switching back to a blank tab removes the action");
    tab.url = "https://example.test/";
    sync();
    const workingControl = installed;
    panel.activeHostedTabId = "remote-tab";
    sync();
    assert.equal(workingControl.isConnected, false, "a remote tab keeps its own browser controls");
    panel.activeHostedTabId = null;
    toolbarMutation([{ target: panel }]);
    assert.equal(installed.isConnected, false);
    panel.activeHostedTabId = tab.id;
    sync();
    const first = installed;
    const disposeNext = ui.activate();
    dispose();
    assert.ok(stopped);
    assert.equal(first.isConnected, false);
    assert.equal(installed.isConnected, true);
    assert.equal(toolbar.attributes.has("data-oc-ask-toolbar"), true);
    disposeNext();
    assert.equal(installed.isConnected, false);
    assert.equal(toolbar.attributes.has("data-oc-ask-toolbar"), false);
  } finally {
    Object.assign(globalThis, previous);
  }
});
