"use client";

import { useEffect, useState } from "react";
import { Cpu, Power, RefreshCw } from "lucide-react";
import type { WorkerHostState } from "@/lib/integrations/worker-host";

type DisplayState = WorkerHostState | "sign-in";

const labels: Record<DisplayState, string> = {
  "sign-in": "Owner sign-in required",
  running: "Running",
  stopped: "Offline",
  pending: "Starting",
  stopping: "Stopping",
  "shutting-down": "Unavailable",
  terminated: "Unavailable",
  unconfigured: "Control unavailable",
};

async function requestState(enabled?: boolean, signal?: AbortSignal) {
  const response = await fetch("/api/worker-host", {
    signal,
    ...(enabled === undefined
      ? {}
      : {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ enabled }),
        }),
  });
  if (response.status === 403 && enabled === undefined) return "sign-in";
  const result = await response.json();
  if (!response.ok) throw new Error(result.error ?? "Could not reach AWS.");
  return result.state as DisplayState;
}

export function WorkerHostControl({ onSignIn }: { onSignIn: () => void }) {
  const [state, setState] = useState<DisplayState>();
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState("");

  useEffect(() => {
    const controller = new AbortController();
    requestState(undefined, controller.signal)
      .then(setState)
      .catch((failure) => {
        if (!controller.signal.aborted) setError(failure.message);
      })
      .finally(() => {
        if (!controller.signal.aborted) setBusy(false);
      });
    return () => controller.abort();
  }, []);

  useEffect(() => {
    if (state !== "pending" && state !== "stopping") return;
    const controller = new AbortController();
    const timer = window.setInterval(() => {
      requestState(undefined, controller.signal)
        .then(setState)
        .catch((failure) => {
          if (!controller.signal.aborted) setError(failure.message);
          window.clearInterval(timer);
        });
    }, 5000);
    const timeout = window.setTimeout(
      () => window.clearInterval(timer),
      60_000,
    );
    return () => {
      controller.abort();
      window.clearInterval(timer);
      window.clearTimeout(timeout);
    };
  }, [state]);

  async function update(enabled?: boolean) {
    setBusy(true);
    setError("");
    try {
      setState(await requestState(enabled));
    } catch (failure) {
      setError(
        failure instanceof Error ? failure.message : "Could not reach AWS.",
      );
    } finally {
      setBusy(false);
    }
  }

  const canToggle = state === "running" || state === "stopped";
  return (
    <section className="connection-card">
      <div className="connection-card-top">
        <span className="connection-logo engineering">
          <Cpu aria-hidden />
        </span>
        <span
          className={`connection-status ${state === "running" ? "connected" : ""}`}
          role="status"
        >
          <span />
          {state ? labels[state] : busy ? "Checking" : "Status unavailable"}
        </span>
      </div>
      <h2>Background worker host</h2>
      <p>
        Turn the AWS workers and Switch chat service on or off. The web bug desk
        stays available.
      </p>
      {error && (
        <p className="error-message" role="alert">
          {error}
        </p>
      )}
      {state === "sign-in" && (
        <button className="button secondary" onClick={onSignIn}>
          Open live workspace
        </button>
      )}
      {state !== "unconfigured" && state !== "sign-in" && (
        <div className="guide-actions">
          <button
            className="button secondary"
            disabled={busy || !canToggle}
            onClick={() => void update(state === "stopped")}
          >
            <Power size={16} aria-hidden />
            {state === "running" ? "Turn off" : "Turn on"}
          </button>
          <button
            className="button secondary"
            disabled={busy}
            onClick={() => void update()}
          >
            <RefreshCw size={16} aria-hidden /> Refresh status
          </button>
        </div>
      )}
    </section>
  );
}
