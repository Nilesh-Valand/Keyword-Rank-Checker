const DEFAULT_API_PORT = "8001";

export function resolveApiBaseUrl(): string {
  const configured =
    process.env.NEXT_PUBLIC_API_URL?.replace(/\/$/, "") ??
    `http://localhost:${DEFAULT_API_PORT}`;

  const portMatch = configured.match(/:(\d+)$/);
  const apiPort = portMatch?.[1] ?? DEFAULT_API_PORT;

  if (typeof window !== "undefined") {
    const { hostname } = window.location;

    if (hostname !== "localhost" && hostname !== "127.0.0.1") {
      return `http://${hostname}:${apiPort}`;
    }
  }

  return configured;
}

export function checkRankUrl(): string {
  return `${resolveApiBaseUrl()}/check-rank`;
}

export function configUrl(): string {
  return `${resolveApiBaseUrl()}/config`;
}

export type RankCheckResponse =
  | {
      found: true;
      rank: number;
      page: number;
      url: string;
    }
  | {
      found: false;
      message?: string;
      results_scanned?: number;
    };

export type ApiConfig = {
  scrape_check_cooldown_seconds: number;
  seconds_until_next_scrape: number;
  scrape_active: boolean;
};

export class RankCheckError extends Error {
  retryAfterSeconds: number;
  isCooldown: boolean;
  isBusy: boolean;

  constructor(
    message: string,
    options: {
      retryAfterSeconds?: number;
      isCooldown?: boolean;
      isBusy?: boolean;
    } = {},
  ) {
    super(message);
    this.name = "RankCheckError";
    this.retryAfterSeconds = options.retryAfterSeconds ?? 0;
    this.isCooldown = options.isCooldown ?? false;
    this.isBusy = options.isBusy ?? false;
  }
}

function parseApiError(errorPayload: unknown): RankCheckError {
  if (
    errorPayload &&
    typeof errorPayload === "object" &&
    "detail" in errorPayload
  ) {
    const detail = errorPayload.detail;
    if (typeof detail === "string") {
      return new RankCheckError(detail);
    }
    if (detail && typeof detail === "object") {
      const message =
        "message" in detail && typeof detail.message === "string"
          ? detail.message
          : "Rank check failed.";
      const retryAfter =
        "retry_after_seconds" in detail &&
        typeof detail.retry_after_seconds === "number"
          ? detail.retry_after_seconds
          : 0;
      const errorCode =
        "error" in detail && typeof detail.error === "string"
          ? detail.error
          : "";

      const isCooldown =
        retryAfter > 0 || errorCode.toLowerCase().includes("wait");
      const isBusy = errorCode.toLowerCase().includes("in progress");

      return new RankCheckError(message, {
        retryAfterSeconds: retryAfter || (isBusy ? 3 : isCooldown ? 8 : 0),
        isCooldown,
        isBusy,
      });
    }
  }

  return new RankCheckError(
    "Something went wrong while checking your ranking. Please try again.",
  );
}

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    window.setTimeout(resolve, ms);
  });
}

export async function fetchApiConfig(): Promise<ApiConfig> {
  const response = await fetch(configUrl(), { cache: "no-store" });
  if (!response.ok) {
    return {
      scrape_check_cooldown_seconds: 8,
      seconds_until_next_scrape: 0,
      scrape_active: false,
    };
  }

  const data = (await response.json()) as Partial<ApiConfig>;
  return {
    scrape_check_cooldown_seconds: data.scrape_check_cooldown_seconds ?? 8,
    seconds_until_next_scrape: data.seconds_until_next_scrape ?? 0,
    scrape_active: data.scrape_active ?? false,
  };
}

export async function waitUntilScrapeReady(
  onCountdown?: (seconds: number) => void,
): Promise<void> {
  while (true) {
    const config = await fetchApiConfig();
    const waitSeconds = Math.max(
      0,
      Math.ceil(config.seconds_until_next_scrape),
    );

    if (waitSeconds <= 0 && !config.scrape_active) {
      onCountdown?.(0);
      return;
    }

    onCountdown?.(waitSeconds);
    await sleep(1000);
  }
}

export async function performRankCheck(
  domain: string,
  keyword: string,
  forceRefresh = false,
): Promise<RankCheckResponse> {
  const response = await fetch(checkRankUrl(), {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      domain,
      keyword,
      force_refresh: forceRefresh,
    }),
  });

  const data = await response.json().catch(() => null);

  if (!response.ok) {
    throw parseApiError(data);
  }

  return data as RankCheckResponse;
}

export async function performRankCheckWithRetry(
  domain: string,
  keyword: string,
  onWaiting?: (seconds: number, message: string) => void,
  maxRetries = 12,
): Promise<RankCheckResponse> {
  for (let attempt = 0; attempt < maxRetries; attempt += 1) {
    try {
      return await performRankCheck(domain, keyword);
    } catch (error) {
      if (error instanceof TypeError) {
        throw error;
      }

      const rankError =
        error instanceof RankCheckError
          ? error
          : new RankCheckError(
              error instanceof Error ? error.message : "Rank check failed.",
            );

      const shouldRetry =
        rankError.isCooldown || rankError.isBusy || rankError.retryAfterSeconds > 0;

      if (!shouldRetry || attempt >= maxRetries - 1) {
        throw rankError;
      }

      const waitSeconds = Math.max(1, Math.ceil(rankError.retryAfterSeconds || 8));
      for (let remaining = waitSeconds; remaining > 0; remaining -= 1) {
        onWaiting?.(
          remaining,
          rankError.isBusy
            ? "Another check is finishing. Retrying..."
            : `Waiting ${remaining}s before retry...`,
        );
        await sleep(1000);
      }
    }
  }

  throw new RankCheckError("Rank check failed after multiple retries.");
}

export function networkErrorMessage(): string {
  const apiBaseUrl = resolveApiBaseUrl();
  const port = apiBaseUrl.split(":").pop();
  return `Cannot reach the backend at ${apiBaseUrl}. Make sure the FastAPI server is running on your host PC (port ${port}).`;
}
