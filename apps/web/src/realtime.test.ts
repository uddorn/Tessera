import { afterEach, expect, it, vi } from "vitest";
import { watchProject } from "./realtime";

class Socket {
  static all: Socket[] = [];
  url: URL;
  send = vi.fn();
  close = vi.fn();
  onopen?: () => void;
  onmessage?: (event: { data: string }) => void;
  onclose?: (event: { code: number }) => void;
  constructor(url: URL) {
    this.url = url;
    Socket.all.push(this);
  }
}

afterEach(() => {
  Socket.all = [];
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function setup() {
  vi.useFakeTimers();
  vi.stubGlobal("window", {
    location: { href: "https://host.test/" },
    setTimeout,
    clearTimeout,
  });
  vi.stubGlobal("WebSocket", Socket);
  const options = {
    apiUrl: "/api",
    projectId: "project",
    token: vi.fn().mockResolvedValue("token"),
    status: vi.fn(),
    refresh: vi.fn(),
  };
  return { ...options, stop: watchProject(options) };
}

it("coalesces events, reconnects with a fresh token and resyncs after a gap", async () => {
  const { token, refresh, status, stop } = setup();
  await vi.advanceTimersByTimeAsync(0);
  const first = Socket.all[0];
  first.onopen?.();
  expect(first.url.href).toBe("wss://host.test/api/realtime");
  expect(first.send).toHaveBeenCalledWith(
    JSON.stringify({ projectId: "project", token: "token" }),
  );
  for (const data of ["ready", "changed", "changed"])
    first.onmessage?.({ data });
  await vi.advanceTimersByTimeAsync(150);
  expect(refresh).toHaveBeenCalledTimes(1);
  token.mockResolvedValue("renewed");
  first.onclose?.({ code: 4401 });
  expect(status).toHaveBeenLastCalledWith("retrying");
  await vi.advanceTimersByTimeAsync(1000);
  const second = Socket.all[1];
  second.onopen?.();
  expect(second.send).toHaveBeenCalledWith(expect.stringContaining("renewed"));
  second.onmessage?.({ data: "ready" });
  await vi.advanceTimersByTimeAsync(150);
  expect(refresh).toHaveBeenCalledTimes(2);
  second.onclose?.({ code: 4403 });
  await vi.advanceTimersByTimeAsync(60000);
  expect(status).toHaveBeenLastCalledWith("denied");
  expect(Socket.all).toHaveLength(2);
  stop();
});

it("cancels pending refreshes and reconnections on project switch", async () => {
  const { refresh, stop } = setup();
  await vi.advanceTimersByTimeAsync(0);
  const socket = Socket.all[0];
  socket.onmessage?.({ data: "ready" });
  stop();
  socket.onclose?.({ code: 1000 });
  await vi.advanceTimersByTimeAsync(60000);
  expect(socket.close).toHaveBeenCalledOnce();
  expect(refresh).not.toHaveBeenCalled();
  expect(Socket.all).toHaveLength(1);
});
