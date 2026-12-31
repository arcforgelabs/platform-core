import { defineControlUiPlugin, type ControlUiViewContext } from "openclaw/plugin-sdk/control-ui";
import { SUPPORT_SESSION_METHOD, SUPPORT_SESSION_PAGE, type SupportTranscript } from "./support-session-contract.js";

function mountSupportSession(container: HTMLElement, initial: ControlUiViewContext) {
  let current: string | undefined;
  let generation = 0;
  const heading = document.createElement("h1");
  const body = document.createElement("div");
  container.replaceChildren(heading, body);

  function show(title: string, text: string) {
    heading.textContent = title;
    const note = document.createElement("p");
    note.textContent = text;
    body.replaceChildren(note);
  }

  function update({ host, props, signal }: ControlUiViewContext) {
    const { agent, session, revision } = props;
    const reference = JSON.stringify([agent, session, revision]);
    if (reference === current) return;
    current = reference;
    const request = ++generation;
    show("OpenClaw support session", "Loading the original transcript…");
    void (async () => {
      const result = agent && session && revision
        ? await host.request<SupportTranscript>(SUPPORT_SESSION_METHOD, { agent, session, revision }).catch(() => null)
        : null;
      if (signal.aborted || request !== generation) return;
      if (!result?.messages) {
        show("Original session unavailable", "The session may have been reset or removed, or your OpenClaw account may lack access.");
        return;
      }
      show("OpenClaw support session", result.messages.length
        ? "Recent messages from the original transcript."
        : "No user or assistant messages are available.");
      for (const message of result.messages) {
        const article = document.createElement("article");
        const author = document.createElement("h2");
        const content = document.createElement("p");
        author.textContent = message.author;
        content.textContent = message.text;
        content.style.whiteSpace = "pre-wrap";
        content.style.overflowWrap = "anywhere";
        article.append(author, content);
        body.append(article);
      }
    })();
  }

  update(initial);
  return { update, dispose() { ++generation; container.replaceChildren(); } };
}

export default defineControlUiPlugin({
  id: "arcforgelabs-connector",
  activate(host) {
    host.ui.registerPage({ id: SUPPORT_SESSION_PAGE, label: "Support session", mount: mountSupportSession });
  },
});
