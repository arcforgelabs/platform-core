import { describe, expect, it } from "vitest"; import { readFileSync } from "node:fs"; import { resolve } from "node:path";
describe("release payload policy", () => {
  it("ships only the blank account template", () => {
    const dir = resolve(import.meta.dirname, "../skills/hubspot");
    expect(() => readFileSync(resolve(dir, "ACCOUNT.md"))).toThrow();
    expect(readFileSync(resolve(dir, "ACCOUNT.template.md"), "utf8")).toContain("Portal ID:");
  });
  it("does not publish HighLevel leftover config fields", () => {
    const manifest = readFileSync(resolve(import.meta.dirname, "../openclaw.plugin.json"), "utf8");
    expect(manifest).not.toMatch(/HighLevel|privateIntegrationToken|locationId/);
    expect(manifest).toContain('"path": "accessToken"');
    expect(manifest).toContain('"const": "store"');
    expect(manifest).toContain('"const": "env"');
  });
  it("declares an OpenClaw floor without an upper bound", () => {
    const pkg = JSON.parse(readFileSync(resolve(import.meta.dirname, "../package.json"), "utf8"));
    expect(pkg.peerDependencies.openclaw).toBe(">=2026.9.3");
    expect(pkg.openclaw.compat.pluginApi).toBe(">=2026.9.3");
    expect(pkg.openclaw.compat.minGatewayVersion).toBe("2026.9.3");
    expect(pkg.peerDependencies.openclaw).not.toMatch("<=");
    expect(pkg.openclaw.compat.pluginApi).not.toMatch("<=");
  });
  it("points to Platform Core and declares the SDK used to build the package", () => {
    const pkg = JSON.parse(readFileSync(resolve(import.meta.dirname, "../package.json"), "utf8"));
    const lock = JSON.parse(readFileSync(resolve(import.meta.dirname, "../package-lock.json"), "utf8"));
    expect(pkg.repository).toMatchObject({
      url: "https://github.com/arcforgelabs/platform-core.git",
      directory: "extensions/hubspot",
    });
    expect(pkg.openclaw.build).toEqual({
      openclawVersion: pkg.devDependencies.openclaw,
      pluginSdkVersion: pkg.devDependencies.openclaw,
    });
    expect(lock.packages["node_modules/openclaw"].version).toBe(pkg.devDependencies.openclaw);
  });
  it("ships a loadable skill with native hs_* as the agent path", () => {
    const skill = readFileSync(resolve(import.meta.dirname, "../skills/hubspot/SKILL.md"), "utf8");
    expect(skill.startsWith("---\n")).toBe(true);
    expect(skill).toMatch(/^name:\s*hubspot$/m);
    expect(skill).toMatch(/^description:\s*".+"$/m);
    expect(skill).toContain("`hs_status`");
    expect(skill).toMatch(/native `hs_\*` tools/);
    expect(skill).toMatch(/Do \*\*not\*\* exec the bundled\s+`hubspot` CLI/);
    expect(skill).not.toMatch(/HUBSPOT_TOKEN=\.\.\. hubspot contacts/);
  });
  it("joins coding and messaging profiles so installs do not need a manual allowlist", () => {
    const manifest = JSON.parse(readFileSync(resolve(import.meta.dirname, "../openclaw.plugin.json"), "utf8"));
    const names = manifest.contracts.tools;
    expect(names).toContain("hs_status");
    for (const name of names) {
      expect(manifest.toolMetadata[name].profiles).toEqual(["coding", "messaging"]);
    }
  });
});
