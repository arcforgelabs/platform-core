import {describe, expect, it, vi} from "vitest";
import {createDeputyClient, createRateGovernor, DeputyError, DeputyRateLimitError} from "./client.js";

const HOST = "northwind.au.deputy.com";

function jsonResponse(status: number, body: unknown, headers?: Record<string, string>): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {"content-type": "application/json", ...headers},
  });
}

function fakeClock() {
  let nowMs = 1_000_000;
  return {
    now: () => nowMs,
    async sleep(ms: number, signal?: AbortSignal) {
      signal?.throwIfAborted();
      nowMs += ms;
    },
  };
}

describe("deputy client", () => {
  it("sends bearer auth, identifying UA, pins origin, and refuses redirects", async () => {
    const fetchImpl = vi.fn(async (input: URL | RequestInfo, init?: RequestInit) => {
      expect(String(input)).toBe("https://northwind.au.deputy.com/api/v1/me");
      expect(init?.redirect).toBe("error");
      return jsonResponse(200, {EmployeeId: 1});
    });
    const client = createDeputyClient({
      token: "pat_test",
      installHost: HOST,
      fetchImpl: fetchImpl as unknown as typeof fetch,
      governor: createRateGovernor({maxRequestsPerMinute: 60}),
    });
    await expect(client.request("GET", "/v1/me")).resolves.toEqual({EmployeeId: 1});
    const headers = (fetchImpl.mock.calls[0]?.[1] as RequestInit).headers as Record<string, string>;
    expect(headers.Authorization).toBe("Bearer pat_test");
    expect(headers["User-Agent"]).toBe("OpenClaw-Deputy/0.1.0");
    expect(client.origin).toBe("https://northwind.au.deputy.com");
  });

  it("retries GET 429 once using retry-after, then succeeds", async () => {
    const clock = fakeClock();
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse(429, {error: "slow"}, {"retry-after": "0"}))
      .mockResolvedValueOnce(jsonResponse(200, {ok: true}));
    const client = createDeputyClient({
      token: "pat_test",
      installHost: HOST,
      fetchImpl: fetchImpl as unknown as typeof fetch,
      governor: createRateGovernor({maxRequestsPerMinute: 60, now: clock.now, sleep: clock.sleep}),
      now: clock.now,
      sleep: clock.sleep,
    });
    await expect(client.request("GET", "/v1/resource/Company")).resolves.toEqual({ok: true});
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it("does not retry writes after 429", async () => {
    const clock = fakeClock();
    const fetchImpl = vi.fn(async () => jsonResponse(429, {error: "slow"}, {"retry-after": "1"}));
    const client = createDeputyClient({
      token: "pat_test",
      installHost: HOST,
      fetchImpl: fetchImpl as unknown as typeof fetch,
      governor: createRateGovernor({maxRequestsPerMinute: 60, now: clock.now, sleep: clock.sleep}),
      now: clock.now,
      sleep: clock.sleep,
    });
    await expect(
      client.request("POST", "/v1/supervise/timesheet/start", {body: {intEmployeeId: 1}}),
    ).rejects.toBeInstanceOf(DeputyRateLimitError);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it("does not retry writes after network failure and redacts the token", async () => {
    const fetchImpl = vi.fn(async () => {
      throw new Error("pat_secret_value");
    });
    const client = createDeputyClient({
      token: "pat_secret_value",
      installHost: HOST,
      fetchImpl: fetchImpl as unknown as typeof fetch,
      governor: createRateGovernor({maxRequestsPerMinute: 60}),
    });
    await expect(client.request("POST", "/v1/supervise/employee", {body: {}})).rejects.toSatisfy(
      (error: unknown) => {
        expect(String(error)).toContain("verify the outcome");
        expect(String(error)).not.toContain("pat_secret_value");
        return true;
      },
    );
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it("does not retry 401 and redacts bearer tokens in parsed bodies", async () => {
    const fetchImpl = vi.fn(async () => jsonResponse(401, {message: "Bearer pat_secret_value is invalid"}));
    const client = createDeputyClient({
      token: "pat_secret_value",
      installHost: HOST,
      fetchImpl: fetchImpl as unknown as typeof fetch,
      governor: createRateGovernor({maxRequestsPerMinute: 60}),
    });
    await expect(client.request("GET", "/v1/me")).rejects.toSatisfy((error: unknown) => {
      expect(error).toBeInstanceOf(DeputyError);
      expect(String(error)).not.toContain("pat_secret_value");
      expect((error as DeputyError).body).toEqual({message: "Bearer [redacted] is invalid"});
      return true;
    });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it("rejects path traversal, query-in-path, origin escape, and non-v1 paths", async () => {
    const client = createDeputyClient({
      token: "pat_test",
      installHost: HOST,
      fetchImpl: vi.fn() as unknown as typeof fetch,
      governor: createRateGovernor({maxRequestsPerMinute: 60}),
    });
    await expect(client.request("GET", "https://evil.example/steal")).rejects.toThrow("must start with '/v1/'");
    await expect(client.request("GET", "//evil.example/steal")).rejects.toThrow("must start with '/v1/'");
    await expect(client.request("GET", "/v1/resource/../me")).rejects.toThrow("must start with '/v1/'");
    await expect(client.request("GET", "/v1/me?x=1")).rejects.toThrow("must start with '/v1/'");
    await expect(client.request("GET", "/supervise/employee")).rejects.toThrow("must start with '/v1/'");
  });

  it("waits before the 61st request under the default 60/min local budget", async () => {
    const clock = fakeClock();
    const sleeps: number[] = [];
    const sleep = async (ms: number, signal?: AbortSignal) => {
      signal?.throwIfAborted();
      sleeps.push(ms);
      await clock.sleep(ms, signal);
    };
    const fetchImpl = vi.fn(async () => jsonResponse(200, {ok: true}));
    const client = createDeputyClient({
      token: "pat_test",
      installHost: HOST,
      fetchImpl: fetchImpl as unknown as typeof fetch,
      governor: createRateGovernor({maxRequestsPerMinute: 60, now: clock.now, sleep}),
      now: clock.now,
      sleep,
    });
    for (let i = 0; i < 60; i += 1) {
      await client.request("GET", "/v1/me");
    }
    expect(sleeps).toEqual([]);
    await client.request("GET", "/v1/me");
    expect(sleeps.some((ms) => ms >= 1)).toBe(true);
    expect(fetchImpl).toHaveBeenCalledTimes(61);
  });
});
