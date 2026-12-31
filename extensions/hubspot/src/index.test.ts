import { describe, expect, it } from "vitest"; import { readdirSync, readFileSync } from "node:fs"; import { resolve } from "node:path";
import entry, { TOOL_NAMES } from "./index.js";
const manifest = JSON.parse(readFileSync(resolve(import.meta.dirname, "../openclaw.plugin.json"), "utf8"));
function load(pluginConfig: Record<string, unknown>) {
  const tools: string[] = []; const routes: string[] = [];
  entry.register({ registerService() {}, pluginConfig, config: {}, logger: { info() {}, warn() {} }, registerTool: (t: { name: string }) => tools.push(t.name), registerHttpRoute: (r: { path: string }) => routes.push(r.path) } as any);
  return { tools, routes };
}
describe("hubspot plugin", () => {
  it("registers the complete named surface that the manifest declares", () => {
    const expected = ["hs_status","hs_contacts","hs_companies","hs_deals","hs_tickets","hs_notes","hs_tasks","hs_emails","hs_calls","hs_call_transcript","hs_meetings","hs_associations","hs_pipelines","hs_properties","hs_owners","hs_lists","hs_workflows","hs_objects"];
    expect(TOOL_NAMES).toEqual(expected);
    expect(load({ accessToken: "x" }).tools).toEqual(expected);
    expect(manifest.contracts.tools).toEqual(expected);
    expect(entry.id).toBe(manifest.id);
  });
  it("keeps the manifest config keys in step with the entry schema", () => {
    const schema = (entry.configSchema as any).jsonSchema;
    expect(Object.keys(schema.properties).sort()).toEqual(Object.keys(manifest.configSchema.properties).sort());
    expect(Object.keys(schema.properties.webhook.properties).sort()).toEqual(Object.keys(manifest.configSchema.properties.webhook.properties).sort());
  });
  it("serves the webhook route only when the webhook is configured", () => {
    expect(load({ accessToken: "x" }).routes).toEqual([]);
    expect(load({ accessToken: "x", webhook: { clientSecret: "s" } }).routes).toEqual(["/hubspot/webhook"]);
  });
  it("imports no deprecated Plugin SDK subpath", () => {
    const dir = import.meta.dirname;
    for (const file of readdirSync(dir).filter((f) => f.endsWith(".ts") && !f.endsWith(".test.ts"))) expect(readFileSync(resolve(dir, file), "utf8")).not.toMatch(/plugin-sdk\/tool-plugin/);
  });
});
