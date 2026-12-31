const levels = { basic: "Basic", custom: "Custom read", read: "Full read", full: "Full access" };
const errors = {
  changed: "The connection changed during sign-in. Check the connection before trying again.",
  service: "The Gateway’s Xero service is not running yet. Check again shortly. For a separately managed service, use the connector CLI on its host.",
  input: "Check the 32-character Client ID, Xero login email and HTTPS address.",
  existing: "A connection already exists. Check it before making changes.",
  client: "This host already has a different Xero app. Ask the owner to check its Client ID.",
  email: "Use the approved Xero login email and choose that same account at Xero.",
  denied: "No credentials were saved here. If you approved the wrong organisation, open its Connected Apps in Xero and disconnect this dedicated app before retrying.",
  one: "This Gateway needs one organisation. Open Connected Apps in each unwanted Xero organisation and disconnect this dedicated app there before retrying.",
  scope: "Xero did not confirm the selected permissions. Check your Xero app’s scopes and existing grants.",
  organisation: "Xero could not confirm the organisation. Check your Xero permissions.",
  encryption: "Ask the host administrator to enable encrypted token storage with Python cryptography.",
  failed: "Could not verify the connection. Check your sign-in, the redirect URL and the host’s network access.",
};

function mount(container, { host }) {
  const root = document.createElement("section");
  root.className = "af-xero";
  container.replaceChildren(root);
  function add(parent, tag, value, cls = "") {
    const node = document.createElement(tag);
    node.textContent = value;
    node.className = cls;
    parent.append(node);
    return node;
  }
  function link(parent, text, href) {
    const a = add(parent, "a", text);
    a.href = href;
    a.target = "_blank";
    a.rel = "noopener noreferrer";
    return a;
  }
  const callback = location.origin + "/xero/oauth/callback";
  const head = add(root, "header", "");
  const mark = add(head, "span", "", "af-mark");
  mark.setAttribute("aria-hidden", "true");
  const title = add(head, "div", "");
  add(title, "h1", "Xero");
  add(title, "span", "Arc Forge Labs", "af-muted");
  const badge = add(head, "span", "Checking…", "af-badge");
  const card = add(root, "div", "", "af-card");
  const status = add(card, "div", "Checking your connection…", "af-status");
  status.setAttribute("role", "status");
  const facts = add(card, "dl", "");
  facts.hidden = true;
  function fact(label) {
    const row = add(facts, "div", "");
    add(row, "dt", label);
    return add(row, "dd", "");
  }
  const org = fact("Organisation");
  const access = fact("Access");
  const actions = add(card, "div", "", "af-actions");
  const pending = add(actions, "div", "");
  const refresh = add(actions, "button", "Check connection");
  const shared = add(root, "p", "Agents with Xero tools share this connection.", "af-muted");
  const setup = add(root, "div", "");
  setup.hidden = true;
  const guide = add(setup, "details", "");
  guide.open = true;
  add(guide, "summary", "1. Register your Xero app once");
  const steps = add(guide, "ol", "");
  const first = add(steps, "li", "Open ");
  link(first, "Xero Developer → My Apps", "https://developer.xero.com/app/manage/");
  first.append(" and select New app. Use a dedicated PKCE app for this Gateway. Signing in again with the same app and login can disconnect another installation.");
  add(steps, "li", "Name the app. Choose Multiple organisations, then Mobile or desktop apps, or AI assistants (PKCE). You’ll connect just one organisation here.");
  add(steps, "li", "Enter your company or application URL. Paste this exact Redirect URL into Xero.");
  const row = add(guide, "div", "", "af-copy");
  add(row, "code", callback);
  const copy = add(row, "button", "Copy URL");
  copy.onclick = async () => {
    try { await navigator.clipboard.writeText(callback); copy.textContent = "Copied"; }
    catch { copy.textContent = "Select and copy the URL"; }
  };
  add(guide, "p", "Using a reverse proxy? Forward GET /xero/oauth/callback at the site root to the Gateway, including the query string, even if OpenClaw uses a path prefix.");
  add(guide, "p", "Review Xero’s terms. If you agree, create the app and copy its Client ID from Configuration. You don’t need a client secret.");
  const heading = add(setup, "h2", "2. Sign in to Xero");
  const form = add(setup, "form", "");
  const identity = add(form, "div", "");
  function field(label, type, placeholder) {
    const wrapper = add(identity, "label", label);
    const el = add(wrapper, "input", "");
    el.type = type;
    el.placeholder = placeholder;
    el.required = true;
    el.autocomplete = "off";
    return el;
  }
  const client = field("Client ID", "text", "Paste the public Client ID");
  client.pattern = "[0-9a-fA-F]{32}";
  client.title = "32 hexadecimal characters";
  const email = field("Xero sign-in email", "email", "Email used to sign in to Xero");
  add(identity, "p", "Use the email that can connect apps for your organisation. It can differ from the app owner’s email. On first setup this becomes the approved login.");
  const notice = add(form, "p", "", "af-muted");
  notice.hidden = true;
  const permissions = add(form, "fieldset", "");
  add(permissions, "legend", "Choose access");
  const choices = {};
  for (const [key, text] of [
    ["basic", "View invoices, payments, bank transactions, contacts and settings."],
    ["read", "View everything in Basic plus reports, budgets, manual journals and attachments."],
    ["full", "Full read plus edits to Basic records, manual journals and attachments. You preview and approve each change. Payroll is separate."],
  ]) {
    const label = add(permissions, "label", "", "af-option");
    const input = add(label, "input", "");
    input.type = "radio";
    input.name = "access";
    input.required = true;
    input.value = key;
    input.checked = key === "basic";
    const caption = add(label, "span", "");
    add(caption, "strong", levels[key]);
    add(caption, "span", text, "af-description");
    choices[key] = input;
  }
  let upgrading = false;
  const footer = add(form, "div", "", "af-footer");
  const cancelEdit = add(footer, "button", "Cancel");
  cancelEdit.type = "button";
  cancelEdit.hidden = true;
  const go = add(footer, "button", "Connect to Xero", "af-primary");

  refresh.disabled = true;
  let closed = false;
  let timer;
  let revision = 0;
  async function request(action, fields = {}) {
    const turn = ++revision;
    clearTimeout(timer);
    go.disabled = refresh.disabled = true;
    card.hidden = shared.hidden = false;
    setup.hidden = true;
    refresh.hidden = true;
    if (action !== "status") {
      status.className = "af-status";
      facts.hidden = true;
      badge.textContent = "Checking…";
      badge.className = "af-badge";
      status.textContent = "Checking your connection…";
      pending.replaceChildren();
    }
    if (action === "start" || action === "upgrade") status.textContent = "Preparing secure sign-in…";
    try {
      const data = await host.request("xero.setup", action === "check" ? { action, redirect: callback } : { action, ...fields });
      if (closed || turn !== revision) return;
      const waiting = ["waiting", "busy"].includes(data.state);
      refresh.hidden = waiting || data.state === "empty" || data.state === "confirm";
      if (data.state !== "waiting") pending.replaceChildren();
      badge.textContent = waiting ? "Connecting…" : data.state === "empty" ? "Not connected" : "Needs attention";
      if (data.state === "ready" || data.state === "retry") {
        setup.hidden = true;
        const retry = data.state === "retry";
        if (!retry) {
          org.textContent = data.organisation;
          access.textContent = levels[data.level] || "Check permissions";
          facts.hidden = false;
          badge.className = "af-badge af-ok";
          badge.textContent = "Connected";
          status.textContent = "Connected to " + data.organisation + " · " + access.textContent;
          status.hidden = false;
          status.className = "af-status af-sr";
        }
        if (retry) status.textContent = "Could not verify Xero. Check again or sign in to restore access for the same login and organisation.";
        if (data.level && (retry || data.level !== "full")) {
          const manage = add(pending, "button", retry ? "Sign in again" : "Manage permissions", "af-primary");
          manage.onclick = () => {
            upgrading = true;
            pending.replaceChildren();
            card.hidden = shared.hidden = heading.hidden = true;
            setup.hidden = notice.hidden = cancelEdit.hidden = false;
            notice.textContent = "Use the same Xero login and select only " + (data.organisation || "your current organisation") + ". Agents with Xero tools share this connection.";
            cancelEdit.onclick = () => request("check");
            identity.hidden = guide.hidden = client.disabled = email.disabled = true;
            for (const [key, radio] of Object.entries(choices)) {
              radio.disabled = (key === "basic" && !(retry && data.level === "basic")) ||
                (key === "read" && (data.level === "full" || (!retry && data.level === "read")));
              radio.checked = retry ? key === data.level : key === "read" && !radio.disabled;
            }
            go.textContent = "Next";
          };
        }
        if (data.level && data.level !== "basic") {
          add(pending, "p", "To reduce access, disconnect in Xero and ask your operator to reset the connection.", "af-muted");
        }
        client.value = email.value = "";
      } else if (data.state === "confirm") {
        setup.hidden = true;
        status.textContent = "Connect " + data.organisation + " with " + levels[data.level] + " on this Gateway? Cancel stops setup here. To undo Xero consent, disconnect this dedicated app in Connected Apps for that organisation.";
        const accept = add(pending, "button", "Connect this organisation", "af-primary");
        const cancel = add(pending, "button", "Cancel");
        for (const [button, choice] of [[accept, "confirm"], [cancel, "cancel"]]) {
          button.onclick = () => {
            pending.replaceChildren();
            void request(choice, { confirmation: data.confirmation });
          };
        }
      } else if (data.state === "existing" || data.reason === "existing") {
        setup.hidden = true;
        status.textContent = "Xero credentials are already stored here. Their permissions may be broader than read only. Manage this connection with the operator CLI.";
      } else if (waiting) {
        setup.hidden = true;
        if (action !== "status") root.scrollTop = 0;
        status.textContent = data.state === "busy" ? "Checking connection…" : "Approve one organisation in Xero within 10 minutes. This page updates automatically.";
        if (data.url?.startsWith("https://login.xero.com/identity/connect/authorize?")) {
          pending.replaceChildren();
          add(pending, "p", upgrading
            ? "Signing in again can replace your current login. Xero roles and agent tool permissions still apply."
            : "Offline access keeps you connected. Xero roles and agent tool permissions still apply.", "af-muted");
          link(pending, "Continue to Xero ↗", data.url).className = "af-primary";
        }
        timer = setTimeout(() => request("status"), 2500);
      } else {
        if (data.state === "empty") {
          upgrading = identity.hidden = guide.hidden = client.disabled = email.disabled = false;
          heading.hidden = false;
          notice.hidden = cancelEdit.hidden = true;
          for (const [key, radio] of Object.entries(choices)) {
            radio.disabled = false;
            radio.checked = key === "basic";
          }
          go.textContent = "Connect to Xero";
        }
        setup.hidden = data.state !== "empty";
        status.textContent = data.state === "empty" ? "Ready to set up" : errors[data.reason] || errors.failed;
      }
    } catch {
      if (!closed && turn === revision) {
        refresh.hidden = false;
        badge.textContent = "Unavailable";
        status.textContent = "Could not reach Xero setup. Check your Gateway connection and administrator access.";
      }
    } finally {
      if (!closed && turn === revision) go.disabled = refresh.disabled = false;
    }
  }
  form.onsubmit = (event) => {
    event.preventDefault();
    const level = Object.keys(choices).find(key => choices[key].checked && !choices[key].disabled);
    if (!level) {
      card.hidden = false;
      status.className = "af-status";
      status.textContent = "Select an access level before continuing.";
      return;
    }
    if (upgrading) void request("upgrade", { redirect: callback, level, autoConnect: true });
    else void request("start", { client: client.value.trim(), email: email.value.trim(), redirect: callback, level, autoConnect: true });
  };
  refresh.onclick = () => request("check");
  if (location.protocol === "https:") void request("check");
  else {
    status.textContent = "Open this Gateway over HTTPS to connect Xero.";
    refresh.hidden = true;
  }
  return { dispose() { closed = true; clearTimeout(timer); root.remove(); } };
}

export default {
  id: "arcforgelabs-xero",
  activate(host) {
    host.ui.registerPage({ id: "connect", label: "Xero", mount });
    host.ui.registerNavigation({ id: "connect", label: "Xero", page: { id: "connect" } });
  },
};
