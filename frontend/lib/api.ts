const DEFAULT_API_PORT = "8001";
const ACTIVE_JOB_STORAGE_KEY = "keyword-rank-active-job-id";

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

export function jobsUrl(): string {
  return `${resolveApiBaseUrl()}/jobs`;
}

export function jobUrl(jobId: string): string {
  return `${resolveApiBaseUrl()}/jobs/${jobId}`;
}

export function activeJobUrl(): string {
  return `${resolveApiBaseUrl()}/jobs/active`;
}

export type JobItemStatus =
  | "pending"
  | "waiting"
  | "running"
  | "found"
  | "not-found"
  | "error"
  | "stopped";

export type JobStatus =
  | "queued"
  | "running"
  | "completed"
  | "failed"
  | "cancelled"
  | "stopped";

export type JobItem = {
  id: string;
  domain: string;
  keyword: string;
  status: JobItemStatus;
  rank?: number | null;
  page?: number | null;
  url?: string | null;
  message?: string | null;
};

export type RankJob = {
  id: string;
  status: JobStatus;
  created_at: string;
  updated_at: string;
  current_index: number;
  total: number;
  completed_count: number;
  error?: string | null;
  items: JobItem[];
};

export function saveActiveJobId(jobId: string): void {
  if (typeof window === "undefined") {
    return;
  }
  window.localStorage.setItem(ACTIVE_JOB_STORAGE_KEY, jobId);
}

export function loadActiveJobId(): string | null {
  if (typeof window === "undefined") {
    return null;
  }
  return window.localStorage.getItem(ACTIVE_JOB_STORAGE_KEY);
}

export function clearActiveJobId(): void {
  if (typeof window === "undefined") {
    return;
  }
  window.localStorage.removeItem(ACTIVE_JOB_STORAGE_KEY);
}

function parseErrorMessage(errorPayload: unknown): string {
  if (
    errorPayload &&
    typeof errorPayload === "object" &&
    "detail" in errorPayload
  ) {
    const detail = errorPayload.detail;
    if (typeof detail === "string") {
      return detail;
    }
    if (
      detail &&
      typeof detail === "object" &&
      "message" in detail &&
      typeof detail.message === "string"
    ) {
      return detail.message;
    }
  }
  return "Something went wrong. Please try again.";
}

export async function createRankJob(
  checks: Array<{ domain: string; keyword: string }>,
): Promise<RankJob> {
  const response = await fetch(jobsUrl(), {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ checks }),
  });

  const data = await response.json().catch(() => null);
  if (!response.ok) {
    throw new Error(parseErrorMessage(data));
  }

  const job = data as RankJob;
  saveActiveJobId(job.id);
  return job;
}

export async function fetchRankJob(jobId: string): Promise<RankJob> {
  const response = await fetch(jobUrl(jobId), { cache: "no-store" });
  const data = await response.json().catch(() => null);

  if (!response.ok) {
    throw new Error(parseErrorMessage(data));
  }

  return data as RankJob;
}

export async function fetchActiveRankJob(): Promise<RankJob | null> {
  const response = await fetch(activeJobUrl(), { cache: "no-store" });
  const data = await response.json().catch(() => null);

  if (!response.ok) {
    throw new Error(parseErrorMessage(data));
  }

  if (data && typeof data === "object" && "job" in data) {
    return (data.job as RankJob | null) ?? null;
  }

  return null;
}

export async function stopRankJob(jobId: string): Promise<RankJob> {
  const response = await fetch(`${jobUrl(jobId)}/stop`, {
    method: "POST",
  });
  const data = await response.json().catch(() => null);
  if (!response.ok) {
    throw new Error(parseErrorMessage(data));
  }
  return data as RankJob;
}

export async function stopRankJobItem(
  jobId: string,
  itemId: string,
): Promise<RankJob> {
  const response = await fetch(`${jobUrl(jobId)}/items/${itemId}/stop`, {
    method: "POST",
  });
  const data = await response.json().catch(() => null);
  if (!response.ok) {
    throw new Error(parseErrorMessage(data));
  }
  return data as RankJob;
}

export function networkErrorMessage(): string {
  const apiBaseUrl = resolveApiBaseUrl();
  const port = apiBaseUrl.split(":").pop();
  return `Cannot reach the backend at ${apiBaseUrl}. Make sure the FastAPI server is running on your host PC (port ${port}).`;
}
