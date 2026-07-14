"use client";

import { ChangeEvent, FormEvent, useCallback, useEffect, useRef, useState } from "react";
import {
  clearActiveJobId,
  createRankJob,
  fetchActiveRankJob,
  fetchRankJob,
  loadActiveJobId,
  networkErrorMessage,
  stopRankJob,
  stopRankJobItem,
  type JobItem,
  type RankJob,
} from "../lib/api";
import { expandRowsToChecks, splitKeywords } from "../lib/check-utils";
import { exportQueueToExcel } from "../lib/export-excel";
import { parseImportExcel } from "../lib/import-excel";

const CHECKS_PER_PAGE = 5;
const RESULTS_PER_PAGE = 5;
const POLL_INTERVAL_MS = 2000;

type CheckRow = {
  id: string;
  domain: string;
  keyword: string;
};

type RowErrors = {
  domain?: string;
  keyword?: string;
};

type QueueStatus =
  | "pending"
  | "waiting"
  | "running"
  | "found"
  | "not-found"
  | "error"
  | "stopped";

type QueueItem = CheckRow & {
  status: QueueStatus;
  rank?: number;
  page?: number;
  url?: string;
  message?: string;
};

const INITIAL_ROW_ID = "check-row-1";

function createRow(id: string): CheckRow {
  return {
    id,
    domain: "",
    keyword: "",
  };
}

function formatDomainLabel(value: string) {
  return value
    .trim()
    .replace(/^https?:\/\//i, "")
    .replace(/^www\./i, "")
    .replace(/\/.*$/, "");
}

function mapJobItemToQueueItem(item: JobItem): QueueItem {
  return {
    id: item.id,
    domain: item.domain,
    keyword: item.keyword,
    status: item.status,
    rank: item.rank ?? undefined,
    page: item.page ?? undefined,
    url: item.url ?? undefined,
    message: item.message ?? undefined,
  };
}

function applyJobToUiState(job: RankJob): {
  queue: QueueItem[];
  isRunning: boolean;
  progress: { current: number; total: number };
} {
  const isRunning = job.status === "queued" || job.status === "running";
  return {
    queue: job.items.map(mapJobItemToQueueItem),
    isRunning,
    progress: {
      current: job.current_index,
      total: job.total,
    },
  };
}

function queueStatusLabel(item: QueueItem) {
  if (item.status === "pending") {
    return "Waiting in queue";
  }
  if (item.status === "waiting") {
    return item.message || "Waiting for cooldown...";
  }
  if (item.status === "running") {
    return "Checking now...";
  }
  if (item.status === "found") {
    return `Rank #${item.rank} on page ${item.page}`;
  }
  if (item.status === "not-found") {
    return "Not found in top 100";
  }
  if (item.status === "stopped") {
    return "Stopped";
  }
  return "Error";
}

function queueStatusClass(status: QueueStatus) {
  if (status === "found") {
    return "bg-emerald-100 text-emerald-800";
  }
  if (status === "not-found") {
    return "bg-amber-100 text-amber-800";
  }
  if (status === "error") {
    return "bg-rose-100 text-rose-800";
  }
  if (status === "stopped") {
    return "bg-slate-200 text-slate-700";
  }
  if (status === "running") {
    return "bg-sky-100 text-sky-800";
  }
  if (status === "waiting") {
    return "bg-amber-100 text-amber-800";
  }
  return "bg-slate-100 text-slate-600";
}

function ImportIcon({ className = "h-4 w-4" }: { className?: string }) {
  return (
    <svg
      className={className}
      viewBox="0 0 20 20"
      fill="none"
      aria-hidden="true"
    >
      <path
        d="M10 3.5v8.75"
        stroke="currentColor"
        strokeWidth="1.75"
        strokeLinecap="round"
      />
      <path
        d="M6.75 8.75 10 12.25l3.25-3.5"
        stroke="currentColor"
        strokeWidth="1.75"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        d="M4 14.5v1.25A1.25 1.25 0 0 0 5.25 17h9.5A1.25 1.25 0 0 0 16 15.75V14.5"
        stroke="currentColor"
        strokeWidth="1.75"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function ExportIcon({ className = "h-4 w-4" }: { className?: string }) {
  return (
    <svg
      className={className}
      viewBox="0 0 20 20"
      fill="none"
      aria-hidden="true"
    >
      <path
        d="M10 12.5V3.75"
        stroke="currentColor"
        strokeWidth="1.75"
        strokeLinecap="round"
      />
      <path
        d="M6.75 6.75 10 3.25l3.25 3.5"
        stroke="currentColor"
        strokeWidth="1.75"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        d="M4 14.5v1.25A1.25 1.25 0 0 0 5.25 17h9.5A1.25 1.25 0 0 0 16 15.75V14.5"
        stroke="currentColor"
        strokeWidth="1.75"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function PlusIcon({ className = "h-4 w-4" }: { className?: string }) {
  return (
    <svg
      className={className}
      viewBox="0 0 20 20"
      fill="none"
      aria-hidden="true"
    >
      <path
        d="M10 4.5v11M4.5 10h11"
        stroke="currentColor"
        strokeWidth="1.75"
        strokeLinecap="round"
      />
    </svg>
  );
}

type PaginationProps = {
  currentPage: number;
  totalPages: number;
  onPageChange: (page: number) => void;
  label: string;
  disabled?: boolean;
};

function Pagination({
  currentPage,
  totalPages,
  onPageChange,
  label,
  disabled = false,
}: PaginationProps) {
  if (totalPages <= 1) {
    return null;
  }

  return (
    <nav
      className="flex items-center justify-between gap-3 pt-3"
      aria-label={`${label} pagination`}
    >
      <button
        type="button"
        onClick={() => onPageChange(currentPage - 1)}
        disabled={disabled || currentPage === 1}
        className="text-sm font-medium text-slate-600 transition hover:text-teal-700 disabled:cursor-not-allowed disabled:opacity-40"
      >
        Previous
      </button>
      <p className="text-xs font-medium text-slate-500">
        Page {currentPage} of {totalPages}
      </p>
      <button
        type="button"
        onClick={() => onPageChange(currentPage + 1)}
        disabled={disabled || currentPage === totalPages}
        className="text-sm font-medium text-slate-600 transition hover:text-teal-700 disabled:cursor-not-allowed disabled:opacity-40"
      >
        Next
      </button>
    </nav>
  );
}

export default function Home() {
  const nextRowId = useRef(2);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const pollTimerRef = useRef<number | null>(null);
  const [rows, setRows] = useState<CheckRow[]>([createRow(INITIAL_ROW_ID)]);
  const [rowErrors, setRowErrors] = useState<Record<string, RowErrors>>({});
  const [queue, setQueue] = useState<QueueItem[]>([]);
  const [activeJobId, setActiveJobId] = useState<string | null>(null);
  const [isRunning, setIsRunning] = useState(false);
  const [queueProgress, setQueueProgress] = useState({ current: 0, total: 0 });
  const [globalError, setGlobalError] = useState("");
  const [importMessage, setImportMessage] = useState("");
  const [backgroundNotice, setBackgroundNotice] = useState("");
  const [checksPage, setChecksPage] = useState(1);
  const [resultsPage, setResultsPage] = useState(1);

  const stopPolling = useCallback(() => {
    if (pollTimerRef.current !== null) {
      window.clearInterval(pollTimerRef.current);
      pollTimerRef.current = null;
    }
  }, []);

  const applyJob = useCallback((job: RankJob) => {
    const mapped = applyJobToUiState(job);
    setQueue(mapped.queue);
    setIsRunning(mapped.isRunning);
    setQueueProgress(mapped.progress);
    setActiveJobId(job.id);

    // Do not auto-jump pagination here — user can browse Previous/Next freely
    // while the queue keeps running in the background.

    if (!mapped.isRunning) {
      clearActiveJobId();
      stopPolling();
    }
  }, [stopPolling]);

  const startPolling = useCallback(
    (jobId: string) => {
      stopPolling();

      const pollOnce = async () => {
        try {
          const job = await fetchRankJob(jobId);
          applyJob(job);
          if (job.status !== "queued" && job.status !== "running") {
            clearActiveJobId();
            stopPolling();
          }
        } catch (error) {
          if (error instanceof TypeError) {
            setGlobalError(networkErrorMessage());
          }
        }
      };

      void pollOnce();
      pollTimerRef.current = window.setInterval(() => {
        void pollOnce();
      }, POLL_INTERVAL_MS);
    },
    [applyJob, stopPolling],
  );

  useEffect(() => {
    let cancelled = false;

    const restoreJob = async () => {
      try {
        const storedId = loadActiveJobId();
        let job: RankJob | null = null;

        if (storedId) {
          try {
            job = await fetchRankJob(storedId);
          } catch {
            clearActiveJobId();
            job = null;
          }
        }

        if (!job) {
          job = await fetchActiveRankJob();
        }

        if (cancelled || !job) {
          return;
        }

        // Only restore in-progress queues. Finished results should not return on refresh.
        if (job.status !== "queued" && job.status !== "running") {
          clearActiveJobId();
          return;
        }

        applyJob(job);
        const runningIndex = Math.max(0, job.current_index - 1);
        setResultsPage(Math.floor(runningIndex / RESULTS_PER_PAGE) + 1);
        setBackgroundNotice(
          "Resumed background queue. Checks kept running after the tab was closed.",
        );
        startPolling(job.id);
      } catch (error) {
        if (!cancelled && error instanceof TypeError) {
          // Backend may still be starting; ignore on first paint.
        }
      }
    };

    void restoreJob();

    return () => {
      cancelled = true;
      stopPolling();
    };
  }, [applyJob, startPolling, stopPolling]);

  const updateRow = (id: string, patch: Partial<CheckRow>) => {
    setRows((current) =>
      current.map((row) => (row.id === id ? { ...row, ...patch } : row)),
    );
    setRowErrors((current) => {
      const next = { ...current };
      if (next[id]) {
        if (patch.domain !== undefined) {
          next[id] = { ...next[id], domain: undefined };
        }
        if (patch.keyword !== undefined) {
          next[id] = { ...next[id], keyword: undefined };
        }
      }
      return next;
    });
  };

  const addRow = () => {
    setRows((current) => [...current, createRow(`check-row-${nextRowId.current++}`)]);
    setChecksPage(Math.ceil((rows.length + 1) / CHECKS_PER_PAGE));
  };

  const removeRow = (id: string) => {
    if (rows.length === 1) {
      return;
    }
    setRows((current) => current.filter((row) => row.id !== id));
    setChecksPage((current) =>
      Math.min(current, Math.max(1, Math.ceil((rows.length - 1) / CHECKS_PER_PAGE))),
    );
    setRowErrors((current) => {
      const next = { ...current };
      delete next[id];
      return next;
    });
  };

  const validateRows = () => {
    const nextErrors: Record<string, RowErrors> = {};
    let hasValidRow = false;

    rows.forEach((row) => {
      const errors: RowErrors = {};
      const domain = row.domain.trim();
      const keywords = splitKeywords(row.keyword);

      if (!domain && keywords.length === 0) {
        return;
      }

      if (!domain) {
        errors.domain = "Enter a domain name.";
      }
      if (keywords.length === 0) {
        errors.keyword = "Enter a keyword.";
      }

      if (Object.keys(errors).length > 0) {
        nextErrors[row.id] = errors;
      } else {
        hasValidRow = true;
      }
    });

    if (!hasValidRow) {
      const firstRow = rows[0];
      if (firstRow) {
        nextErrors[firstRow.id] = {
          domain: "Enter a domain name.",
          keyword: "Enter a keyword.",
        };
      }
    }

    setRowErrors(nextErrors);
    return hasValidRow && Object.keys(nextErrors).length === 0;
  };

  const resetForm = () => {
    stopPolling();
    clearActiveJobId();
    setActiveJobId(null);
    setRows([createRow(INITIAL_ROW_ID)]);
    nextRowId.current = 2;
    setRowErrors({});
    setQueue([]);
    setGlobalError("");
    setImportMessage("");
    setBackgroundNotice("");
    setIsRunning(false);
    setQueueProgress({ current: 0, total: 0 });
    setChecksPage(1);
    setResultsPage(1);
  };

  const handleImportClick = () => {
    fileInputRef.current?.click();
  };

  const handleImportFile = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = "";

    if (!file) {
      return;
    }

    try {
      const buffer = await file.arrayBuffer();
      const result = parseImportExcel(buffer);

      if (result.error) {
        setImportMessage("");
        setGlobalError(result.error);
        return;
      }

      const importedRows = result.rows.map((row, index) => ({
        id: `check-row-${index + 1}`,
        domain: row.domain,
        keyword: row.keyword,
      }));

      nextRowId.current = importedRows.length + 1;
      setRows(importedRows);
      setRowErrors({});
      setChecksPage(1);
      setGlobalError("");
      setImportMessage(
        `Imported ${importedRows.length} ${importedRows.length === 1 ? "domain" : "domains"} from ${file.name}. Keywords for the same domain were merged.`,
      );
    } catch {
      setImportMessage("");
      setGlobalError(
        "Could not read the Excel file. Please upload a valid .xlsx, .xls, or .csv file.",
      );
    }
  };

  const handleStopQueue = async () => {
    if (!activeJobId) {
      return;
    }

    try {
      const job = await stopRankJob(activeJobId);
      applyJob(job);
      setBackgroundNotice(
        "Queue stop requested. The current check may finish, then remaining checks are stopped.",
      );
    } catch (error) {
      if (error instanceof TypeError) {
        setGlobalError(networkErrorMessage());
      } else if (error instanceof Error) {
        setGlobalError(error.message);
      }
    }
  };

  const handleStopItem = async (itemId: string) => {
    if (!activeJobId) {
      return;
    }

    try {
      const job = await stopRankJobItem(activeJobId, itemId);
      applyJob(job);
    } catch (error) {
      if (error instanceof TypeError) {
        setGlobalError(networkErrorMessage());
      } else if (error instanceof Error) {
        setGlobalError(error.message);
      }
    }
  };

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();

    if (!validateRows()) {
      return;
    }

    const checks = expandRowsToChecks(
      rows
        .map((row) => ({
          domain: row.domain.trim(),
          keyword: row.keyword.trim(),
        }))
        .filter((row) => row.domain && row.keyword),
    );

    setGlobalError("");
    setImportMessage("");
    setBackgroundNotice("");
    setIsRunning(true);
    setQueueProgress({ current: 0, total: checks.length });
    setResultsPage(1);

    try {
      const job = await createRankJob(checks);
      applyJob(job);
      setBackgroundNotice(
        "Queue started on the server. You can close this tab — checks will keep running.",
      );
      startPolling(job.id);
    } catch (error) {
      setIsRunning(false);
      setQueue([]);
      setQueueProgress({ current: 0, total: 0 });
      setBackgroundNotice("");
      if (error instanceof TypeError) {
        setGlobalError(networkErrorMessage());
      } else if (error instanceof Error) {
        setGlobalError(error.message);
      } else {
        setGlobalError("Unable to start the queue.");
      }
    }
  };

  const showResults = queue.length > 0;
  const completedCount = queue.filter((item) =>
    ["found", "not-found", "error"].includes(item.status),
  ).length;
  const canExportResults = completedCount > 0;

  const handleExportExcel = () => {
    exportQueueToExcel(queue);
  };
  const checksTotalPages = Math.max(
    1,
    Math.ceil(rows.length / CHECKS_PER_PAGE),
  );
  const resultsTotalPages = Math.max(
    1,
    Math.ceil(queue.length / RESULTS_PER_PAGE),
  );
  const visibleRows = rows.slice(
    (checksPage - 1) * CHECKS_PER_PAGE,
    checksPage * CHECKS_PER_PAGE,
  );
  const visibleQueue = queue.slice(
    (resultsPage - 1) * RESULTS_PER_PAGE,
    resultsPage * RESULTS_PER_PAGE,
  );

  return (
    <main className="min-h-screen pb-16">
      <header className="sticky top-0 z-10 border-b border-slate-200/80 bg-white/80 backdrop-blur">
        <div className="mx-auto flex max-w-4xl items-center justify-between px-4 py-4 sm:px-6">
          <div className="flex items-center gap-3">
            <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-md bg-teal-700 text-sm font-bold text-white">
              KR
            </span>
            <div className="leading-tight">
              <p className="text-lg font-bold tracking-tight text-slate-950">
                KeyRank
              </p>
              <p className="text-xs text-slate-500">
                Google keyword rank checker
              </p>
            </div>
          </div>
        </div>
      </header>

      <div className="mx-auto max-w-4xl px-4 pt-8 sm:px-6">
        <input
          ref={fileInputRef}
          type="file"
          accept=".xlsx,.xls,.csv"
          className="hidden"
          onChange={handleImportFile}
        />

        <form onSubmit={handleSubmit} noValidate>
          <section className="rounded-xl border border-slate-200/80 bg-white/80 p-5 backdrop-blur sm:p-6">
            <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
              <div>
                <h2 className="text-sm font-semibold text-slate-950">
                  Checks
                </h2>
                <p className="mt-0.5 text-xs text-slate-500">
                  {rows.length} {rows.length === 1 ? "row" : "rows"} · separate
                  multiple keywords per row with commas
                </p>
              </div>
              <div className="flex items-center gap-4">
                <button
                  type="button"
                  onClick={handleImportClick}
                  disabled={isRunning}
                  className="inline-flex items-center gap-1.5 text-sm font-medium text-slate-600 transition hover:text-teal-700 disabled:cursor-not-allowed disabled:opacity-50"
                >
                  <ImportIcon />
                  Import Excel
                </button>
                <button
                  type="button"
                  onClick={addRow}
                  disabled={isRunning}
                  className="inline-flex items-center gap-1.5 rounded-md border border-slate-300 bg-white px-3 py-1.5 text-sm font-medium text-slate-800 transition hover:border-slate-400 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50"
                >
                  <PlusIcon />
                  Add check
                </button>
              </div>
            </div>

            <ul className="mt-4 divide-y divide-slate-200/70 border-t border-slate-200/70">
              {visibleRows.map((row, index) => {
                const rowNumber = (checksPage - 1) * CHECKS_PER_PAGE + index + 1;

                return (
                  <li className="flex gap-3 py-4 sm:gap-4" key={row.id}>
                    <span className="mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-md bg-slate-100 text-xs font-semibold text-slate-500">
                      {rowNumber}
                    </span>

                    <div className="min-w-0 flex-1">
                      <div className="grid gap-3 sm:grid-cols-2">
                        <div>
                          <label
                            className="mb-1.5 block text-xs font-medium text-slate-600"
                            htmlFor={`domain-${row.id}`}
                          >
                            Domain name
                          </label>
                          <input
                            id={`domain-${row.id}`}
                            type="text"
                            value={row.domain}
                            disabled={isRunning}
                            onChange={(event) =>
                              updateRow(row.id, { domain: event.target.value })
                            }
                            placeholder="example.com"
                            className="w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm text-slate-950 outline-none transition focus:border-teal-600 focus:ring-2 focus:ring-teal-100 disabled:bg-slate-100"
                          />
                          {rowErrors[row.id]?.domain ? (
                            <p className="mt-1.5 text-xs text-rose-700">
                              {rowErrors[row.id]?.domain}
                            </p>
                          ) : null}
                        </div>

                        <div>
                          <label
                            className="mb-1.5 block text-xs font-medium text-slate-600"
                            htmlFor={`keyword-${row.id}`}
                          >
                            Keyword
                          </label>
                          <input
                            id={`keyword-${row.id}`}
                            type="text"
                            value={row.keyword}
                            disabled={isRunning}
                            onChange={(event) =>
                              updateRow(row.id, { keyword: event.target.value })
                            }
                            placeholder="best shoes online, running shoes"
                            className="w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm text-slate-950 outline-none transition focus:border-teal-600 focus:ring-2 focus:ring-teal-100 disabled:bg-slate-100"
                          />
                          {rowErrors[row.id]?.keyword ? (
                            <p className="mt-1.5 text-xs text-rose-700">
                              {rowErrors[row.id]?.keyword}
                            </p>
                          ) : null}
                        </div>
                      </div>
                    </div>

                    {rows.length > 1 ? (
                      <button
                        type="button"
                        onClick={() => removeRow(row.id)}
                        disabled={isRunning}
                        className="mt-0.5 h-fit shrink-0 text-xs font-medium text-slate-400 transition hover:text-rose-700 disabled:cursor-not-allowed disabled:opacity-50"
                      >
                        Remove
                      </button>
                    ) : null}
                  </li>
                );
              })}
            </ul>

            <Pagination
              currentPage={checksPage}
              totalPages={checksTotalPages}
              onPageChange={setChecksPage}
              label="Checks"
              disabled={isRunning}
            />
          </section>

          <div className="mt-5 flex flex-col gap-3 sm:flex-row">
            <button
              type="submit"
              disabled={isRunning}
              className="flex w-full items-center justify-center gap-2.5 rounded-md bg-teal-700 px-5 py-3 text-sm font-semibold text-white transition hover:bg-teal-800 disabled:cursor-not-allowed disabled:bg-slate-400 sm:flex-1"
            >
              {isRunning ? (
                <span className="pulse-soft h-2 w-2 rounded-full bg-white" />
              ) : null}
              {isRunning
                ? `Checking ${queueProgress.current} of ${queueProgress.total}...`
                : "Check all rankings"}
            </button>

            {isRunning ? (
              <button
                type="button"
                onClick={handleStopQueue}
                className="w-full rounded-md border border-rose-300 px-5 py-3 text-sm font-semibold text-rose-700 transition hover:bg-rose-50 sm:w-auto"
              >
                Stop queue
              </button>
            ) : null}

            {showResults && !isRunning ? (
              <button
                type="button"
                onClick={resetForm}
                className="w-full rounded-md border border-slate-300 bg-white px-5 py-3 text-sm font-semibold text-slate-800 transition hover:border-slate-400 hover:bg-slate-50 sm:w-auto"
              >
                Start new queue
              </button>
            ) : null}
          </div>
        </form>

        {backgroundNotice ? (
          <div className="mt-5 border-l-2 border-sky-500 bg-sky-50/60 px-4 py-3 text-sm text-sky-900">
            {backgroundNotice}
            {activeJobId ? (
              <p className="mt-1 text-xs text-sky-700">Job ID: {activeJobId}</p>
            ) : null}
          </div>
        ) : null}

        {importMessage ? (
          <div className="mt-5 border-l-2 border-emerald-500 bg-emerald-50/60 px-4 py-3 text-sm text-emerald-900">
            {importMessage}
          </div>
        ) : null}

        {globalError ? (
          <div className="mt-5 border-l-2 border-rose-500 bg-rose-50/60 px-4 py-3 text-sm text-rose-900">
            {globalError}
          </div>
        ) : null}

        {showResults ? (
          <section className="mt-8 rounded-xl border border-slate-200/80 bg-white/80 p-5 backdrop-blur sm:p-6">
            <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
              <div>
                <h2 className="text-sm font-semibold text-slate-950">
                  Results
                </h2>
                <p className="mt-0.5 text-xs text-slate-500">
                  {isRunning
                    ? `Processing ${queueProgress.current} of ${queueProgress.total} (background)`
                    : `Completed ${completedCount} of ${queue.length}`}
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-3">
                {isRunning && queueProgress.current > 0 ? (
                  <button
                    type="button"
                    onClick={() => {
                      const runningIndex = Math.max(0, queueProgress.current - 1);
                      setResultsPage(
                        Math.floor(runningIndex / RESULTS_PER_PAGE) + 1,
                      );
                    }}
                    className="text-sm font-medium text-teal-700 transition hover:text-teal-800"
                  >
                    Go to current
                  </button>
                ) : null}
                {canExportResults ? (
                  <button
                    type="button"
                    onClick={handleExportExcel}
                    className="inline-flex items-center justify-center gap-2 rounded-md border border-teal-700 bg-teal-700 px-3.5 py-2 text-sm font-semibold text-white transition hover:bg-teal-800"
                  >
                    <ExportIcon />
                    Export Excel
                  </button>
                ) : null}
              </div>
            </div>

            <ul className="mt-4 divide-y divide-slate-200/70 border-t border-slate-200/70">
              {visibleQueue.map((item, index) => {
                const queueNumber =
                  (resultsPage - 1) * RESULTS_PER_PAGE + index + 1;
                const isActiveStatus = ["pending", "waiting", "running"].includes(
                  item.status,
                );

                return (
                  <li className="result-reveal flex gap-3 py-4 sm:gap-4" key={item.id}>
                    <span className="mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-md bg-slate-100 text-xs font-semibold text-slate-500">
                      {queueNumber}
                    </span>

                    <div className="min-w-0 flex-1">
                      <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
                        <div className="min-w-0">
                          <p className="truncate font-medium text-slate-950">
                            {formatDomainLabel(item.domain)}
                          </p>
                          <p className="mt-0.5 text-sm text-slate-600">
                            {item.keyword}
                          </p>
                        </div>
                        <div className="flex flex-col items-start gap-1.5 sm:items-end">
                          <span
                            className={`w-fit rounded-md px-2.5 py-1 text-xs font-semibold ${queueStatusClass(item.status)} ${item.status === "running" ? "pulse-soft" : ""}`}
                          >
                            {queueStatusLabel(item)}
                          </span>
                          {isRunning && isActiveStatus ? (
                            <button
                              type="button"
                              onClick={() => handleStopItem(item.id)}
                              className="text-xs font-medium text-slate-400 transition hover:text-rose-700"
                            >
                              Stop this check
                            </button>
                          ) : null}
                        </div>
                      </div>

                      {item.status === "stopped" ? (
                        <p className="mt-2 text-sm text-slate-600">
                          {item.message || "Stopped by user."}
                        </p>
                      ) : null}

                      {item.status === "found" && item.url ? (
                        <div className="mt-2 border-l-2 border-emerald-500 bg-emerald-50/60 px-3 py-2 text-sm text-emerald-900">
                          <p>
                            Ranked #{item.rank} on page {item.page}
                          </p>
                          <a
                            className="mt-1 block break-words underline underline-offset-4"
                            href={item.url}
                            target="_blank"
                            rel="noreferrer"
                          >
                            {item.url}
                          </a>
                        </div>
                      ) : null}

                      {item.status === "not-found" ? (
                        <p className="mt-2 text-sm text-amber-800">
                          {item.message ||
                            `No website found for "${formatDomainLabel(item.domain)}" in the top 100 results.`}
                        </p>
                      ) : null}

                      {item.status === "error" && item.message ? (
                        <p className="mt-2 text-sm text-rose-700">{item.message}</p>
                      ) : null}
                    </div>
                  </li>
                );
              })}
            </ul>

            <Pagination
              currentPage={resultsPage}
              totalPages={resultsTotalPages}
              onPageChange={setResultsPage}
              label="Results"
            />
          </section>
        ) : null}

        {showResults ? (
          <p className="mt-5 text-sm leading-6 text-slate-500">
            Checks run on the backend in queue order — use Stop queue to halt
            remaining checks, or Stop this check to skip individual items.
            Export includes only completed results, and the queue keeps
            running even if you close this tab.
          </p>
        ) : null}
      </div>
    </main>
  );
}
