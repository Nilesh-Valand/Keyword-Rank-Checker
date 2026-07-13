"use client";

import { ChangeEvent, FormEvent, useRef, useState } from "react";
import {
  networkErrorMessage,
  performRankCheckWithRetry,
  RankCheckError,
  type RankCheckResponse,
  waitUntilScrapeReady,
} from "../lib/api";
import { expandRowsToChecks, splitKeywords } from "../lib/check-utils";
import { exportQueueToExcel } from "../lib/export-excel";
import { parseImportExcel } from "../lib/import-excel";

const CHECKS_PER_PAGE = 5;
const RESULTS_PER_PAGE = 5;

type CheckRow = {
  id: string;
  domain: string;
  keyword: string;
};

type RowErrors = {
  domain?: string;
  keyword?: string;
};

type QueueStatus = "pending" | "waiting" | "running" | "found" | "not-found" | "error";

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
  if (status === "running") {
    return "bg-sky-100 text-sky-800";
  }
  if (status === "waiting") {
    return "bg-violet-100 text-violet-800";
  }
  return "bg-slate-100 text-slate-600";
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
      className="flex items-center justify-between gap-3 rounded-md border border-slate-200 bg-slate-50 px-3 py-2"
      aria-label={`${label} pagination`}
    >
      <button
        type="button"
        onClick={() => onPageChange(currentPage - 1)}
        disabled={disabled || currentPage === 1}
        className="rounded-md border border-slate-300 bg-white px-3 py-1.5 text-sm font-medium text-slate-700 transition hover:bg-slate-100 disabled:cursor-not-allowed disabled:opacity-40"
      >
        Previous
      </button>
      <p className="text-sm text-slate-600">
        <span className="font-semibold text-slate-900">Page {currentPage}</span>{" "}
        of {totalPages}
      </p>
      <button
        type="button"
        onClick={() => onPageChange(currentPage + 1)}
        disabled={disabled || currentPage === totalPages}
        className="rounded-md border border-slate-300 bg-white px-3 py-1.5 text-sm font-medium text-slate-700 transition hover:bg-slate-100 disabled:cursor-not-allowed disabled:opacity-40"
      >
        Next
      </button>
    </nav>
  );
}

export default function Home() {
  const nextRowId = useRef(2);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [rows, setRows] = useState<CheckRow[]>([createRow(INITIAL_ROW_ID)]);
  const [rowErrors, setRowErrors] = useState<Record<string, RowErrors>>({});
  const [queue, setQueue] = useState<QueueItem[]>([]);
  const [isRunning, setIsRunning] = useState(false);
  const [queueProgress, setQueueProgress] = useState({ current: 0, total: 0 });
  const [globalError, setGlobalError] = useState("");
  const [importMessage, setImportMessage] = useState("");
  const [checksPage, setChecksPage] = useState(1);
  const [resultsPage, setResultsPage] = useState(1);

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
    setRows([createRow(INITIAL_ROW_ID)]);
    nextRowId.current = 2;
    setRowErrors({});
    setQueue([]);
    setGlobalError("");
    setImportMessage("");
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
        `Imported ${importedRows.length} ${importedRows.length === 1 ? "check" : "checks"} from ${file.name}.`,
      );
    } catch {
      setImportMessage("");
      setGlobalError(
        "Could not read the Excel file. Please upload a valid .xlsx, .xls, or .csv file.",
      );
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
    ).map((check, index) => ({
      id: `queue-check-${index + 1}`,
      domain: check.domain,
      keyword: check.keyword,
    }));

    const initialQueue: QueueItem[] = checks.map((check) => ({
      ...check,
      status: "pending",
    }));

    setQueue(initialQueue);
    setResultsPage(1);
    setGlobalError("");
    setIsRunning(true);
    setQueueProgress({ current: 0, total: checks.length });

    for (let index = 0; index < checks.length; index += 1) {
      const check = checks[index];
      setResultsPage(Math.floor(index / RESULTS_PER_PAGE) + 1);

      if (index > 0) {
        setQueue((current) =>
          current.map((item) =>
            item.id === check.id
              ? {
                  ...item,
                  status: "waiting",
                  message: "Waiting for cooldown...",
                }
              : item,
          ),
        );

        await waitUntilScrapeReady((seconds) => {
          if (seconds <= 0) {
            return;
          }
          setQueue((current) =>
            current.map((item) =>
              item.id === check.id
                ? {
                    ...item,
                    status: "waiting",
                    message: `Starting in ${seconds}s...`,
                  }
                : item,
            ),
          );
        });
      }

      setQueueProgress({ current: index + 1, total: checks.length });
      setQueue((current) =>
        current.map((item) =>
          item.id === check.id
            ? { ...item, status: "running", message: undefined }
            : item,
        ),
      );

      try {
        const result: RankCheckResponse = await performRankCheckWithRetry(
          check.domain,
          check.keyword,
          (seconds, message) => {
            setQueue((current) =>
              current.map((item) =>
                item.id === check.id
                  ? { ...item, status: "waiting", message }
                  : item,
              ),
            );
          },
        );

        setQueue((current) =>
          current.map((item) => {
            if (item.id !== check.id) {
              return item;
            }

            if (result.found) {
              return {
                ...item,
                status: "found",
                rank: result.rank,
                page: result.page,
                url: result.url,
                message: undefined,
              };
            }

            return {
              ...item,
              status: "not-found",
              message: result.message,
              rank: undefined,
              page: undefined,
              url: undefined,
            };
          }),
        );
      } catch (error) {
        const isNetworkError = error instanceof TypeError;
        const message = isNetworkError
          ? networkErrorMessage()
          : error instanceof RankCheckError || error instanceof Error
            ? error.message
            : "Unable to check ranking.";

        setQueue((current) =>
          current.map((item) =>
            item.id === check.id
              ? { ...item, status: "error", message }
              : item,
          ),
        );
      }
    }

    setIsRunning(false);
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
    <main className="flex min-h-screen items-center justify-center bg-slate-100 px-4 py-8 sm:px-6">
      <section className="w-full max-w-3xl rounded-lg border border-slate-200 bg-white p-6 shadow-sm sm:p-8">
        <div className="mb-8 text-center">
          <p className="text-sm font-semibold uppercase tracking-wide text-teal-700">
            Google rank checker
          </p>
          <h1 className="mt-3 text-3xl font-bold text-slate-950 sm:text-4xl">
            Check Your Search Ranking
          </h1>
          <p className="mt-3 text-base leading-7 text-slate-600">
            Add multiple domain and keyword pairs. Import from Excel or type
            manually. Use commas for multiple keywords per domain.
          </p>
        </div>

        <input
          ref={fileInputRef}
          type="file"
          accept=".xlsx,.xls,.csv"
          className="hidden"
          onChange={handleImportFile}
        />

        <form className="space-y-5" onSubmit={handleSubmit} noValidate>
          <div className="space-y-4">
            {visibleRows.map((row, index) => {
              const rowNumber = (checksPage - 1) * CHECKS_PER_PAGE + index + 1;

              return (
              <div
                className="rounded-lg border border-slate-200 bg-slate-50 p-4"
                key={row.id}
              >
                <div className="mb-3 flex items-center justify-between">
                  <p className="text-sm font-semibold text-slate-700">
                    Check #{rowNumber}
                  </p>
                  {rows.length > 1 ? (
                    <button
                      type="button"
                      onClick={() => removeRow(row.id)}
                      disabled={isRunning}
                      className="text-sm font-medium text-rose-700 transition hover:text-rose-800 disabled:opacity-50"
                    >
                      Remove
                    </button>
                  ) : null}
                </div>

                <div className="grid gap-4 sm:grid-cols-2">
                  <div>
                    <label
                      className="mb-2 block text-sm font-medium text-slate-800"
                      htmlFor={`domain-${row.id}`}
                    >
                      Domain Name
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
                      className="w-full rounded-md border border-slate-300 bg-white px-4 py-3 text-slate-950 outline-none transition focus:border-teal-600 focus:ring-2 focus:ring-teal-100 disabled:bg-slate-100"
                    />
                    {rowErrors[row.id]?.domain ? (
                      <p className="mt-2 text-sm text-rose-700">
                        {rowErrors[row.id]?.domain}
                      </p>
                    ) : null}
                  </div>

                  <div>
                    <label
                      className="mb-2 block text-sm font-medium text-slate-800"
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
                      className="w-full rounded-md border border-slate-300 bg-white px-4 py-3 text-slate-950 outline-none transition focus:border-teal-600 focus:ring-2 focus:ring-teal-100 disabled:bg-slate-100"
                    />
                    <p className="mt-1 text-xs text-slate-500">
                      Separate multiple keywords with commas.
                    </p>
                    {rowErrors[row.id]?.keyword ? (
                      <p className="mt-2 text-sm text-rose-700">
                        {rowErrors[row.id]?.keyword}
                      </p>
                    ) : null}
                  </div>
                </div>
              </div>
              );
            })}
          </div>

          <Pagination
            currentPage={checksPage}
            totalPages={checksTotalPages}
            onPageChange={setChecksPage}
            label="Checks"
            disabled={isRunning}
          />

          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
              <button
                type="button"
                onClick={addRow}
                disabled={isRunning}
                className="rounded-md border border-slate-300 bg-white px-4 py-2 text-sm font-semibold text-slate-800 transition hover:border-slate-400 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50"
              >
                + Add another check
              </button>
              <button
                type="button"
                onClick={handleImportClick}
                disabled={isRunning}
                className="rounded-md border border-sky-300 bg-sky-50 px-4 py-2 text-sm font-semibold text-sky-800 transition hover:border-sky-400 hover:bg-sky-100 disabled:cursor-not-allowed disabled:opacity-50"
              >
                Import from Excel
              </button>
            </div>
            <p className="text-sm text-slate-500">
              {rows.length} {rows.length === 1 ? "check" : "checks"} added · Excel
              needs Domain Name and Keyword columns
            </p>
          </div>

          <div className="flex flex-col gap-3 sm:flex-row">
            <button
              type="submit"
              disabled={isRunning}
              className="flex w-full items-center justify-center gap-3 rounded-md bg-teal-700 px-5 py-3 text-base font-semibold text-white transition hover:bg-teal-800 disabled:cursor-not-allowed disabled:bg-slate-400"
            >
              {isRunning ? (
                <span className="h-5 w-5 animate-spin rounded-full border-2 border-white border-t-transparent" />
              ) : null}
              {isRunning
                ? `Checking ${queueProgress.current} of ${queueProgress.total}...`
                : "Check all rankings"}
            </button>

            {showResults && !isRunning ? (
              <button
                type="button"
                onClick={resetForm}
                className="w-full rounded-md border border-slate-300 bg-white px-5 py-3 text-base font-semibold text-slate-800 transition hover:border-slate-400 hover:bg-slate-50 sm:w-auto"
              >
                Start new queue
              </button>
            ) : null}
          </div>
        </form>

        {showResults ? (
          <section className="mt-8 border-t border-slate-200 pt-6">
            <div className="mb-4 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
              <h2 className="text-sm font-semibold uppercase tracking-wide text-slate-500">
                Queue results
              </h2>
              <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
                <p className="text-sm text-slate-600">
                  {isRunning
                    ? `Processing ${queueProgress.current} of ${queueProgress.total} (one at a time)`
                    : `Completed ${completedCount} of ${queue.length}`}
                </p>
                {canExportResults ? (
                  <button
                    type="button"
                    onClick={handleExportExcel}
                    className="rounded-md border border-emerald-300 bg-emerald-50 px-3 py-1.5 text-sm font-semibold text-emerald-800 transition hover:border-emerald-400 hover:bg-emerald-100"
                  >
                    Export to Excel
                  </button>
                ) : null}
              </div>
            </div>

            <ul className="space-y-3">
              {visibleQueue.map((item, index) => {
                const queueNumber =
                  (resultsPage - 1) * RESULTS_PER_PAGE + index + 1;

                return (
                <li
                  className="rounded-md border border-slate-200 bg-slate-50 p-4"
                  key={item.id}
                >
                  <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
                    <div>
                      <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">
                        Queue #{queueNumber}
                      </p>
                      <p className="mt-1 font-medium text-slate-950">
                        {formatDomainLabel(item.domain)}
                      </p>
                      <p className="mt-1 text-sm text-slate-600">
                        {item.keyword}
                      </p>
                    </div>
                    <span
                      className={`w-fit rounded-full px-3 py-1 text-xs font-semibold ${queueStatusClass(item.status)}`}
                    >
                      {queueStatusLabel(item)}
                    </span>
                  </div>

                  {item.status === "found" && item.url ? (
                    <div className="mt-3 rounded-md border border-emerald-200 bg-emerald-50 px-3 py-2 text-sm text-emerald-900">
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
                    <p className="mt-3 text-sm text-amber-800">
                      {item.message ||
                        `No website found for "${formatDomainLabel(item.domain)}" in the top 100 results.`}
                    </p>
                  ) : null}

                  {item.status === "error" && item.message ? (
                    <p className="mt-3 text-sm text-rose-700">{item.message}</p>
                  ) : null}
                </li>
                );
              })}
            </ul>

            <div className="mt-4">
              <Pagination
                currentPage={resultsPage}
                totalPages={resultsTotalPages}
                onPageChange={setResultsPage}
                label="Queue results"
              />
            </div>
          </section>
        ) : null}

        {importMessage ? (
          <div className="mt-4 rounded-lg border border-emerald-200 bg-emerald-50 p-4 text-sm text-emerald-800">
            {importMessage}
          </div>
        ) : null}

        {globalError ? (
          <div className="mt-4 rounded-lg border border-rose-200 bg-rose-50 p-4 text-sm text-rose-800">
            {globalError}
          </div>
        ) : null}

        {showResults ? (
          <div className="mt-4 rounded-md border border-slate-200 bg-slate-50 px-4 py-3 text-sm leading-6 text-slate-600">
            <p>
              Checks run sequentially in queue order. The next check starts
              only after the previous one finishes.
            </p>
            <p className="mt-1">
              The queue waits automatically between checks (about 8 seconds).
              Cached domain + keyword pairs may return faster.
            </p>
          </div>
        ) : null}
      </section>
    </main>
  );
}
