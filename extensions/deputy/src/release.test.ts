import {describe, expect, it, vi} from "vitest";
import {createDeputyClient, createRateGovernor} from "./client.js";
import {resolveConfig} from "./config.js";
import {areas, employees, locations, pay, timesheets} from "./operations.js";

const HOST = "northwind.au.deputy.com";
const config = resolveConfig({apiToken: "synthetic", installHost: HOST});

describe("release behavior", () => {
  it.each([429, 500, 503])("never automatically repeats writes after HTTP %s", async (status) => {
    const fetchImpl = vi.fn(async () => new Response("{}", {status, headers: {"retry-after": "0"}}));
    const client = createDeputyClient({
      token: "synthetic",
      installHost: HOST,
      fetchImpl: fetchImpl as unknown as typeof fetch,
      governor: createRateGovernor({maxRequestsPerMinute: 60}),
    });
    await expect(
      client.request("POST", "/v1/supervise/timesheet/start", {body: {intEmployeeId: 1}}),
    ).rejects.toThrow();
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it("rejects identifier path injection", async () => {
    const request = vi.fn(async () => ({}));
    await expect(
      employees({request} as never, config, {action: "get", employeeId: "../other"}),
    ).rejects.toThrow("Invalid employeeId");
    await expect(
      timesheets({request} as never, config, {action: "get", timesheetId: "1;drop"}),
    ).rejects.toThrow("Invalid timesheetId");
    expect(request).not.toHaveBeenCalled();
  });

  it("rejects pay writes and unknown pay actions", async () => {
    const request = vi.fn(async () => ({}));
    await expect(pay({request} as never, config, {action: "create"})).rejects.toThrow("GET-only");
    await expect(pay({request} as never, config, {action: "update"})).rejects.toThrow("GET-only");
    expect(request).not.toHaveBeenCalled();
  });

  it("never reads caller-supplied host file paths", async () => {
    const request = vi.fn(async () => ({}));
    await expect(
      employees({request} as never, config, {action: "list", filePath: "/etc/passwd"}),
    ).rejects.toThrow("Host file paths are not accepted");
    expect(request).not.toHaveBeenCalled();
  });

  it("omits employee account delete and location hard delete", async () => {
    const request = vi.fn(async () => ({}));
    await expect(employees({request} as never, config, {action: "delete_account"})).rejects.toThrow(
      "use terminate",
    );
    await expect(locations({request} as never, config, {action: "delete"})).rejects.toThrow("use archive");
    expect(request).not.toHaveBeenCalled();
  });

  it("caps QUERY max at 500 and maps timesheet convenience filters", async () => {
    const request = vi.fn(async () => ([]));
    await timesheets({request} as never, config, {
      action: "query",
      employeeId: "12",
      startTimeGt: 100,
      startTimeLt: 200,
      timeApproved: true,
      max: 999,
    });
    expect(request).toHaveBeenCalledWith("POST", "/v1/resource/Timesheet/QUERY", {
      body: {
        search: {
          s1: {field: "Employee", data: 12, type: "eq"},
          s2: {field: "StartTime", data: 100, type: "gt"},
          s3: {field: "StartTime", data: 200, type: "lt"},
          s4: {field: "TimeApproved", data: true, type: "eq"},
        },
        max: 500,
      },
    });
  });

  it("uses documented area and location write paths", async () => {
    const request = vi.fn(async () => ({}));
    await areas({request} as never, config, {action: "delete", operationalUnitId: "9"});
    await locations({request} as never, config, {action: "get", companyId: "4"});
    expect(request).toHaveBeenCalledWith("DELETE", "/v1/resource/OperationalUnit/9");
    expect(request).toHaveBeenCalledWith("GET", "/v1/my/location/4");
  });

  it("has no regional default and validates installHost/timezone/rate cap", () => {
    expect(resolveConfig({apiToken: "synthetic", installHost: HOST}).timezone).toBeUndefined();
    expect(resolveConfig({apiToken: "synthetic", installHost: HOST}).maxRequestsPerMinute).toBe(60);
    expect(
      resolveConfig({apiToken: "synthetic", installHost: HOST, maxRequestsPerMinute: 999}).maxRequestsPerMinute,
    ).toBe(120);
    expect(() => resolveConfig({apiToken: "synthetic", installHost: "once.deputy.com"})).toThrow(
      "Invalid Deputy installHost",
    );
    expect(() => resolveConfig({apiToken: "synthetic", installHost: "https://northwind.au.deputy.com"})).toThrow();
    expect(() => resolveConfig({apiToken: "synthetic", installHost: "Northwind.au.deputy.com"})).toThrow();
    expect(() => resolveConfig({apiToken: "synthetic", installHost: "northwind.au.deputy.com/api"})).toThrow();
    expect(() => resolveConfig({apiToken: "synthetic", installHost: "127.0.0.1"})).toThrow();
    expect(() =>
      resolveConfig({apiToken: "synthetic", installHost: "northwind.au.deputy.com:443"}),
    ).toThrow();
    expect(() => resolveConfig({apiToken: "synthetic", installHost: HOST, timezone: "not-a-zone"})).toThrow();
  });
});
