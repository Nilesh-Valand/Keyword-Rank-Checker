const DEFAULT_API_PORT = "8001";

export function resolveApiBaseUrl(): string {
  const configured =
    process.env.NEXT_PUBLIC_API_URL?.replace(/\/$/, "") ??
    `http://localhost:${DEFAULT_API_PORT}`;

  const portMatch = configured.match(/:(\d+)$/);
  const apiPort = portMatch?.[1] ?? DEFAULT_API_PORT;

  if (typeof window !== "undefined") {
    const { hostname } = window.location;

    // When someone opens http://192.168.x.x:3000, call API on the same host IP.
    if (hostname !== "localhost" && hostname !== "127.0.0.1") {
      return `http://${hostname}:${apiPort}`;
    }
  }

  return configured;
}

export function checkRankUrl(): string {
  return `${resolveApiBaseUrl()}/check-rank`;
}
