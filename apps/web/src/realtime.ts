export type LiveStatus = "connecting" | "live" | "retrying" | "denied";

interface Options {
  projectId: string;
  apiUrl: string;
  token: () => Promise<string>;
  status: (state: LiveStatus) => void;
  refresh: () => void;
}

export function watchProject({
  projectId,
  apiUrl,
  token,
  status,
  refresh,
}: Options) {
  const url = new URL(apiUrl + "/realtime", window.location.href);
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  let stopped = false;
  let attempts = 0;
  let socket: WebSocket | undefined;
  let retry: number | undefined;
  let pending: number | undefined;
  let timeout: number | undefined;

  function reconnect() {
    if (stopped) return;
    status("retrying");
    const delay = Math.min(1000 * 2 ** attempts++, 30000);
    retry = window.setTimeout(() => void connect(), delay);
  }

  async function connect() {
    try {
      const bearer = await token();
      if (stopped) return;
      const ws = new WebSocket(url);
      socket = ws;
      timeout = window.setTimeout(() => ws.close(), 15000);
      ws.onopen = () => {
        if (!stopped) ws.send(JSON.stringify({ projectId, token: bearer }));
      };
      ws.onmessage = ({ data }) => {
        if (stopped) return;
        if (data === "ready") {
          window.clearTimeout(timeout);
          attempts = 0;
          status("live");
        } else if (data !== "changed") return;
        // A new subscription also catches changes missed while offline.
        if (pending === undefined) {
          pending = window.setTimeout(() => {
            pending = undefined;
            refresh();
          }, 120);
        }
      };
      ws.onclose = ({ code }) => {
        window.clearTimeout(timeout);
        if (stopped) return;
        if (code === 4403) {
          window.clearTimeout(pending);
          status("denied");
          return;
        }
        reconnect();
      };
    } catch {
      reconnect();
    }
  }

  void connect();
  return () => {
    stopped = true;
    window.clearTimeout(timeout);
    window.clearTimeout(retry);
    window.clearTimeout(pending);
    socket?.close();
  };
}
