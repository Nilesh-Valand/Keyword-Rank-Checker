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
    return "border border-emerald-500/30 bg-emerald-500/10 text-emerald-400";
  }
  if (status === "not-found") {
    return "border border-amber-500/30 bg-amber-500/10 text-amber-400";
  }
  if (status === "error") {
    return "border border-rose-500/30 bg-rose-500/10 text-rose-400";
  }
  if (status === "stopped") {
    return "border border-slate-500/30 bg-slate-500/10 text-slate-400";
  }
  if (status === "running") {
    return "status-running border border-indigo-500/40 text-indigo-300";
  }
  if (status === "waiting") {
    return "border border-amber-500/30 bg-amber-500/10 text-amber-400";
  }
  return "border border-slate-500/20 bg-slate-500/10 text-slate-400";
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
        className="rounded-lg px-3 py-1.5 text-sm font-medium text-slate-400 transition hover:bg-white/5 hover:text-indigo-300 disabled:cursor-not-allowed disabled:opacity-40"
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
        className="rounded-lg px-3 py-1.5 text-sm font-medium text-slate-400 transition hover:bg-white/5 hover:text-indigo-300 disabled:cursor-not-allowed disabled:opacity-40"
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

  const progressPercent =
    queueProgress.total > 0
      ? Math.round((queueProgress.current / queueProgress.total) * 100)
      : 0;

  return (
    <main className="min-h-screen pb-16">
      <header className="sticky top-0 z-10 border-b border-white/[0.06] bg-slate-950/70 backdrop-blur-xl">
        <div className="mx-auto flex max-w-4xl items-center justify-between px-4 py-4 sm:px-6">
          <div className="flex items-center gap-3">
            <span className="logo-badge flex h-10 w-10 shrink-0 items-center justify-center rounded-xl text-sm font-bold text-white">
              KR
            </span>
            <div className="leading-tight">
              <p className="text-lg font-bold tracking-tight text-slate-100">
                KeyRank
              </p>
              <p className="text-xs text-slate-500">
                Google keyword rank checker
              </p>
            </div>
          </div>
          <div className="hidden items-center gap-2 sm:flex">
            <span className="rounded-full border border-indigo-500/20 bg-indigo-500/10 px-3 py-1 text-xs font-medium text-indigo-300">
              SEO Analytics
            </span>
          </div>
        </div>
      </header>

      <div className="mx-auto max-w-4xl px-4 pt-10 sm:px-6">
        <div className="mb-8 text-center sm:text-left">
          <h1 className="text-2xl font-bold tracking-tight text-slate-100 sm:text-3xl">
            Track your keyword rankings
          </h1>
          <p className="mt-2 max-w-xl text-sm leading-relaxed text-slate-400">
            Monitor where your domains appear in Google search results. Import
            from Excel, run checks in the background, and export your results.
          </p>
        </div>
        <input
          ref={fileInputRef}
          type="file"
          accept=".xlsx,.xls,.csv"
          className="hidden"
          onChange={handleImportFile}
        />

        <form onSubmit={handleSubmit} noValidate>
          <section className="glass-card rounded-2xl p-5 sm:p-6">
            <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
              <div>
                <h2 className="text-sm font-semibold text-slate-100">
                  Checks
                </h2>
                <p className="mt-0.5 text-xs text-slate-500">
                  {rows.length} {rows.length === 1 ? "row" : "rows"} · separate
                  multiple keywords per row with commas
                </p>
              </div>
              <div className="flex items-center gap-3">
                <button
                  type="button"
                  onClick={handleImportClick}
                  disabled={isRunning}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-white/10 bg-white/5 px-3 py-1.5 text-sm font-medium text-slate-300 transition hover:border-indigo-500/30 hover:bg-indigo-500/10 hover:text-indigo-300 disabled:cursor-not-allowed disabled:opacity-50"
                >
                  <ImportIcon />
                  Import Excel
                </button>
                <button
                  type="button"
                  onClick={addRow}
                  disabled={isRunning}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-white/10 bg-white/5 px-3 py-1.5 text-sm font-medium text-slate-300 transition hover:border-indigo-500/30 hover:bg-indigo-500/10 hover:text-indigo-300 disabled:cursor-not-allowed disabled:opacity-50"
                >
                  <PlusIcon />
                  Add check
                </button>
              </div>
            </div>

            <ul className="mt-4 divide-y divide-white/[0.06] border-t border-white/[0.06]">
              {visibleRows.map((row, index) => {
                const rowNumber = (checksPage - 1) * CHECKS_PER_PAGE + index + 1;

                return (
                  <li className="flex gap-3 py-4 sm:gap-4" key={row.id}>
                    <span className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-indigo-500/10 text-xs font-semibold text-indigo-400 ring-1 ring-indigo-500/20">
                      {rowNumber}
                    </span>

                    <div className="min-w-0 flex-1">
                      <div className="grid gap-3 sm:grid-cols-2">
                        <div>
                          <label
                            className="mb-1.5 block text-xs font-medium text-slate-400"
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
                            className="input-field w-full rounded-lg px-3 py-2.5 text-sm text-slate-100 placeholder:text-slate-600 disabled:cursor-not-allowed"
                          />
                          {rowErrors[row.id]?.domain ? (
                            <p className="mt-1.5 text-xs text-rose-400">
                              {rowErrors[row.id]?.domain}
                            </p>
                          ) : null}
                        </div>

                        <div>
                          <label
                            className="mb-1.5 block text-xs font-medium text-slate-400"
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
                            className="input-field w-full rounded-lg px-3 py-2.5 text-sm text-slate-100 placeholder:text-slate-600 disabled:cursor-not-allowed"
                          />
                          {rowErrors[row.id]?.keyword ? (
                            <p className="mt-1.5 text-xs text-rose-400">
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
                        className="mt-0.5 h-fit shrink-0 rounded-lg px-2 py-1 text-xs font-medium text-slate-500 transition hover:bg-rose-500/10 hover:text-rose-400 disabled:cursor-not-allowed disabled:opacity-50"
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
              className="btn-primary flex w-full items-center justify-center gap-2.5 rounded-xl px-5 py-3.5 text-sm font-semibold text-white disabled:cursor-not-allowed disabled:opacity-50 disabled:shadow-none sm:flex-1"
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
                className="w-full rounded-xl border border-rose-500/30 bg-rose-500/10 px-5 py-3.5 text-sm font-semibold text-rose-400 transition hover:bg-rose-500/20 sm:w-auto"
              >
                Stop queue
              </button>
            ) : null}

            {showResults && !isRunning ? (
              <button
                type="button"
                onClick={resetForm}
                className="w-full rounded-xl border border-white/10 bg-white/5 px-5 py-3.5 text-sm font-semibold text-slate-300 transition hover:border-white/20 hover:bg-white/10 sm:w-auto"
              >
                Start new queue
              </button>
            ) : null}
          </div>

          {isRunning && queueProgress.total > 0 ? (
            <div className="mt-4">
              <div className="mb-1.5 flex items-center justify-between text-xs text-slate-500">
                <span>Progress</span>
                <span>{progressPercent}%</span>
              </div>
              <div className="progress-track">
                <div
                  className="progress-fill"
                  style={{ width: `${progressPercent}%` }}
                />
              </div>
            </div>
          ) : null}
        </form>

        {backgroundNotice ? (
          <div className="mt-5 rounded-xl border border-sky-500/20 bg-sky-500/10 px-4 py-3 text-sm text-sky-300">
            {backgroundNotice}
            {activeJobId ? (
              <p className="mt-1 text-xs text-sky-400/80">Job ID: {activeJobId}</p>
            ) : null}
          </div>
        ) : null}

        {importMessage ? (
          <div className="mt-5 rounded-xl border border-emerald-500/20 bg-emerald-500/10 px-4 py-3 text-sm text-emerald-300">
            {importMessage}
          </div>
        ) : null}

        {globalError ? (
          <div className="mt-5 rounded-xl border border-rose-500/20 bg-rose-500/10 px-4 py-3 text-sm text-rose-300">
            {globalError}
          </div>
        ) : null}

        {showResults ? (
          <section className="glass-card mt-8 rounded-2xl p-5 sm:p-6">
            <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
              <div>
                <h2 className="text-sm font-semibold text-slate-100">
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
                    className="rounded-lg px-3 py-1.5 text-sm font-medium text-indigo-400 transition hover:bg-indigo-500/10 hover:text-indigo-300"
                  >
                    Go to current
                  </button>
                ) : null}
                {canExportResults ? (
                  <button
                    type="button"
                    onClick={handleExportExcel}
                    className="btn-primary inline-flex items-center justify-center gap-2 rounded-xl px-4 py-2 text-sm font-semibold text-white"
                  >
                    <ExportIcon />
                    Export Excel
                  </button>
                ) : null}
              </div>
            </div>

            <ul className="mt-4 divide-y divide-white/[0.06] border-t border-white/[0.06]">
              {visibleQueue.map((item, index) => {
                const queueNumber =
                  (resultsPage - 1) * RESULTS_PER_PAGE + index + 1;
                const isActiveStatus = ["pending", "waiting", "running"].includes(
                  item.status,
                );

                return (
                  <li className="result-reveal flex gap-3 py-4 sm:gap-4" key={item.id}>
                    <span className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-indigo-500/10 text-xs font-semibold text-indigo-400 ring-1 ring-indigo-500/20">
                      {queueNumber}
                    </span>

                    <div className="min-w-0 flex-1">
                      <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
                        <div className="min-w-0">
                          <p className="truncate font-medium text-slate-100">
                            {formatDomainLabel(item.domain)}
                          </p>
                          <p className="mt-0.5 text-sm text-slate-400">
                            {item.keyword}
                          </p>
                        </div>
                        <div className="flex flex-col items-start gap-1.5 sm:items-end">
                          <span
                            className={`w-fit rounded-lg px-2.5 py-1 text-xs font-semibold ${queueStatusClass(item.status)} ${item.status === "running" ? "pulse-soft" : ""}`}
                          >
                            {queueStatusLabel(item)}
                          </span>
                          {isRunning && isActiveStatus ? (
                            <button
                              type="button"
                              onClick={() => handleStopItem(item.id)}
                              className="rounded px-2 py-0.5 text-xs font-medium text-slate-500 transition hover:bg-rose-500/10 hover:text-rose-400"
                            >
                              Stop this check
                            </button>
                          ) : null}
                        </div>
                      </div>

                      {item.status === "stopped" ? (
                        <p className="mt-2 text-sm text-slate-400">
                          {item.message || "Stopped by user."}
                        </p>
                      ) : null}

                      {item.status === "found" && item.url ? (
                        <div className="mt-3 rounded-xl border border-emerald-500/20 bg-emerald-500/10 px-4 py-3 text-sm text-emerald-300">
                          <p className="font-medium">
                            Ranked #{item.rank} on page {item.page}
                          </p>
                          <a
                            className="mt-1.5 block break-words text-emerald-400/80 underline underline-offset-4 transition hover:text-emerald-300"
                            href={item.url}
                            target="_blank"
                            rel="noreferrer"
                          >
                            {item.url}
                          </a>
                        </div>
                      ) : null}

                      {item.status === "not-found" ? (
                        <p className="mt-2 text-sm text-amber-400/90">
                          {item.message ||
                            `No website found for "${formatDomainLabel(item.domain)}" in the top 100 results.`}
                        </p>
                      ) : null}

                      {item.status === "error" && item.message ? (
                        <p className="mt-2 text-sm text-rose-400">{item.message}</p>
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
