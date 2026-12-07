import { beforeEach, describe, expect, it } from "vitest";
import { handleApi } from "@/lib/api";
import { MemoryStore } from "@/lib/store";

const origin = "http://localhost:3000";
function request(
  path: string,
  method = "GET",
  body?: unknown,
  cookie?: string,
  extra: Record<string, string> = {},
) {
  return new Request(`${origin}/api/${path}`, {
    method,
    headers: {
      origin,
      "content-type": "application/json",
      ...(cookie ? { cookie } : {}),
      ...extra,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}
describe("application HTTP boundaries", () => {
  let store: MemoryStore;
  beforeEach(() => {
    store = new MemoryStore();
    process.env.SESSION_SECRET = "test-secret-at-least-thirty-two-characters";
    process.env.ADMIN_TOKEN = "test-admin-token";
    process.env.WORKER_TOKEN = "test-worker-token";
  });

  it("creates isolated demonstration workspaces without exposing private routing or tokens", async () => {
    const response = await handleApi(
      request("workspace"),
      ["workspace"],
      store,
    );
    const workspace = await response.json();
    expect(workspace.mode).toBe("demo");
    expect(workspace.clusters.length).toBeGreaterThan(3);
    expect(response.headers.get("set-cookie")).toContain("HttpOnly");
    expect(JSON.stringify(workspace)).not.toMatch(
      /tokenHash|rawHash|platformUserId|demo-person/,
    );
    expect(
      Object.keys((await store.read("live")).ledger.clusters),
    ).toHaveLength(0);
  });

  it("requires the live owner session and blocks cross-origin mutations", async () => {
    const bad = await handleApi(
      new Request(`${origin}/api/reports`, {
        method: "POST",
        headers: {
          origin: "https://attacker.example",
          "content-type": "application/json",
        },
        body: JSON.stringify({
          title: "Cart crashes",
          description: "Opening cart crashes.",
        }),
      }),
      ["reports"],
      store,
    );
    expect(bad.status).toBe(403);
    const login = await handleApi(
      request("auth", "POST", { token: "test-admin-token" }),
      ["auth"],
      store,
    );
    expect(login.status).toBe(200);
    const cookie = login.headers.get("set-cookie")!.split(";")[0];
    const live = await handleApi(
      request("workspace", "GET", undefined, cookie),
      ["workspace"],
      store,
    );
    expect((await live.json()).mode).toBe("live");
  });

  it("keeps worker host controls private to the live owner", async () => {
    const path = "worker-host";
    const unauthenticated = await handleApi(
      request(path, "POST", { enabled: false }),
      [path],
      store,
    );
    expect(unauthenticated.status).toBe(403);
    const login = await handleApi(
      request("auth", "POST", { token: "test-admin-token" }),
      ["auth"],
      store,
    );
    const cookie = login.headers.get("set-cookie")!.split(";")[0];
    const crossOrigin = await handleApi(
      request(path, "POST", { enabled: false }, cookie, {
        origin: "https://other.example",
      }),
      [path],
      store,
    );
    expect(crossOrigin.status).toBe(403);
    const status = await handleApi(
      request(path, "GET", undefined, cookie),
      [path],
      store,
    );
    expect(status.status).toBe(200);
    expect(await status.json()).toEqual({ state: "unconfigured" });
  });

  it("lets the known owner access worker controls during a Neon quota outage", async () => {
    const key = "owner-key-at-least-thirty-two-characters";
    process.env.ADMIN_TOKEN = key;
    const offlineStore = new MemoryStore();
    offlineStore.read = async () => {
      throw Object.assign(new Error("Server error (HTTP status 402): quota"), {
        name: "NeonDbError",
      });
    };
    const privateStatus = await handleApi(
      request("worker-host"),
      ["worker-host"],
      offlineStore,
    );
    expect(privateStatus.status).toBe(403);
    const denied = await handleApi(
      request("auth", "POST", { token: "incorrect-key" }),
      ["auth"],
      offlineStore,
    );
    expect(denied.status).toBe(503);
    expect(denied.headers.get("set-cookie")).toBeNull();
    const accepted = await handleApi(
      request("auth", "POST", { token: key }),
      ["auth"],
      offlineStore,
    );
    expect(accepted.status).toBe(200);
    const cookie = accepted.headers.get("set-cookie")!.split(";")[0];
    const status = await handleApi(
      request("worker-host", "GET", undefined, cookie),
      ["worker-host"],
      offlineStore,
    );
    expect(status.status).toBe(200);
  });

  it("never accepts reporter IDs or deployment commands from the browser", async () => {
    const response = await handleApi(
      request("reports", "POST", {
        title: "Cart crash",
        description: "Cart crashes.",
        reporterId: "owner",
      }),
      ["reports"],
      store,
    );
    expect(response.status).toBe(400);
    const forbidden = await handleApi(
      request("bugs/R2R-0128/actions", "POST", {
        type: "deploy",
        sha: "a".repeat(40),
      }),
      ["bugs", "R2R-0128", "actions"],
      store,
    );
    expect(forbidden.status).toBe(403);
  });

  it("requires the original reporter's private tracking capability", async () => {
    const created = await handleApi(
      request("intake", "POST", {
        title: "Cart crashes",
        description: "The cart crashes when opening.",
      }),
      ["intake"],
      store,
    );
    expect(created.status).toBe(201);
    const { reportId, trackingToken } = await created.json();
    const denied = await handleApi(
      request(`track/${reportId}`),
      ["track", reportId],
      store,
    );
    expect(denied.status).toBe(403);
    const allowed = await handleApi(
      request(`track/${reportId}`, "GET", undefined, undefined, {
        "x-reporter-token": trackingToken,
      }),
      ["track", reportId],
      store,
    );
    expect(allowed.status).toBe(200);
    expect((await allowed.json()).cluster.title).toBe("Cart crashes");
  });

  it("refuses unauthenticated worker requests", async () => {
    const response = await handleApi(
      request("worker/outbox", "POST", {}),
      ["worker", "outbox"],
      store,
    );
    expect(response.status).toBe(401);
  });

  it("accepts the real browser host when Next normalizes a loopback URL", async () => {
    const response = await handleApi(
      new Request("http://localhost:3107/api/auth", {
        method: "POST",
        headers: {
          host: "127.0.0.1:3107",
          origin: "http://127.0.0.1:3107",
          "content-type": "application/json",
        },
        body: JSON.stringify({ token: "test-admin-token" }),
      }),
      ["auth"],
      store,
    );
    expect(response.status).toBe(200);
  });

  it("keeps explicitly requested demos separate even for a signed-in owner", async () => {
    const login = await handleApi(
      request("auth", "POST", { token: "test-admin-token" }),
      ["auth"],
      store,
    );
    const cookie = login.headers.get("set-cookie")!.split(";")[0];
    const response = await handleApi(
      request(
        "reports?mode=demo",
        "POST",
        {
          title: "Receipt preview is blank",
          description: "Open the receipt after checkout. The preview is blank.",
        },
        cookie,
      ),
      ["reports"],
      store,
    );
    expect(response.status).toBe(201);
    expect((await response.json()).mode).toBe("demo");
    expect(Object.keys((await store.read("live")).ledger.reports)).toHaveLength(
      0,
    );
  });
});
