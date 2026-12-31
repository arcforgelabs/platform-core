import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import path from "node:path";

// Only operator.admin can start enrolment. Never expose this as an agent tool.
// The connector owns the verifier, token exchange and encrypted store.
export function setupHandler(root, env, launch = spawn) {
  let active;
  let loginUrl;
  let last = { state: "empty" };
  return async ({ params, respond }) => {
    const action = params?.action;
    if (action === "status") return respond(true, last);
    if (action === "confirm" || action === "cancel") {
      if (!active || last.state !== "confirm" || !last.confirmation || params.confirmation !== last.confirmation) {
        return respond(true, { state: "error", reason: "failed" });
      }
      const answer = action === "confirm" ? last.confirmation : "cancel";
      last = { state: "busy" };
      active.stdin.end(answer + "\n");
      return respond(true, last);
    }
    if (active) {
      const resume = action === "check" && last.state === "waiting" && loginUrl;
      return respond(true, resume ? { ...last, url: loginUrl } : last);
    }
    const request = { action };
    const signing = action === "start" || action === "upgrade";
    if (signing) {
      const level = params.level === undefined ? "basic" : params.level;
      if (!["basic", "read", "full"].includes(level) ||
          typeof params.redirect !== "string" || params.redirect.length > 512 ||
          !/^https:\/\/[a-z0-9.-]+(:[0-9]{1,5})?\/xero\/oauth\/callback$/i.test(params.redirect)) {
        return respond(true, { state: "error", reason: "input" });
      }
      Object.assign(request, { level, redirect: params.redirect, autoConnect: params.autoConnect === true });
    }
    if (action === "start") {
      const { client, email, redirect } = params;
      if (typeof client !== "string" || !/^[A-F0-9]{32}$/i.test(client) ||
          typeof email !== "string" || email.length > 254 || !/^[^#@\s]+@[^#@\s]+$/.test(email)) {
        return respond(true, { state: "error", reason: "input" });
      }
      Object.assign(request, { client, email, redirect,
        reports: params.reports === true, attachments: params.attachments === true });
    } else if (!signing && action !== "check") {
      return respond(true, { state: "error", reason: "input" });
    }

    if (action === "check" && typeof params.redirect === "string" && params.redirect.length <= 512) {
      request.redirect = params.redirect;
    }
    const failed = { state: "error", reason: "failed" };
    let child;
    try {
      child = launch("python3", ["-E", path.join(root, "scripts", "xero_setup.py")], {
        cwd: root, env, stdio: ["pipe", "pipe", "ignore"], timeout: action === "check" ? 25000 : 900000,
      });
    } catch {
      return respond(true, failed);
    }
    active = child;
    last = { state: "busy" };
    let answered = false;
    const reply = (message) => {
      if (!answered) {
        answered = true;
        respond(true, message);
      }
    };
    const finish = () => {
      if (active !== child) return;
      active = undefined;
      loginUrl = undefined;
      if (["waiting", "busy", "confirm"].includes(last.state)) last = failed;
      reply(last);
    };
    child.once("error", finish);
    child.once("close", finish);
    child.stdin.on("error", () => child.kill());
    const lines = createInterface({ input: child.stdout });
    lines.on("line", (line) => {
      if (active !== child) return;
      try {
        const data = JSON.parse(line);
        const access = ["basic", "custom", "read", "full"].includes(data.level) ? { level: data.level } : {};
        if (data.state === "waiting" && signing &&
            data.url.startsWith("https://login.xero.com/identity/connect/authorize?")) {
          last = { state: "waiting" };
          loginUrl = data.url;
          reply({ ...last, url: loginUrl });
        } else if (data.state === "confirm" && typeof data.organisation === "string" &&
                   typeof data.confirmation === "string" && signing) {
          loginUrl = undefined;
          last = { state: "confirm", ...access, organisation: data.organisation, confirmation: data.confirmation };
        } else if (data.state === "ready" && typeof data.organisation === "string") {
          last = { state: "ready", ...access, organisation: data.organisation };
        } else if (data.state === "retry" && action === "check" && access.level) {
          last = { state: "retry", ...access };
        } else if (["empty", "existing"].includes(data.state) && action === "check") {
          last = { state: data.state };
        } else {
          const allowed = ["input", "changed", "existing", "client", "email", "denied", "one", "scope", "organisation", "encryption"];
          last = allowed.includes(data.reason) ? { state: "error", reason: data.reason } : failed;
        }
      } catch {
        last = failed;
      }
    });
    child.stdin.write(JSON.stringify(request) + "\n");
  };
}
