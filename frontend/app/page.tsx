"use client";

import { FormEvent, useState } from "react";
import { checkRankUrl, resolveApiBaseUrl } from "../lib/api";

type RankResult =
  | {
      found: true;
      rank: number;
      page: number;
      url: string;
    }
  | {
      found: false;
      message?: string;
    };

type FormErrors = {
  domain?: string;
  keyword?: string;
};

type HistoryEntry = {
  id: number;
  domain: string;
  keyword: string;
  status: "found" | "not-found" | "error";
  rank?: number;
  page?: number;
  url?: string;
  message?: string;
};

function formatDomainLabel(value: string) {
  return value
    .trim()
    .replace(/^https?:\/\//i, "")
    .replace(/^www\./i, "")
    .replace(/\/.*$/, "");
}

function getErrorMessage(errorPayload: unknown) {
  if (
    errorPayload &&
    typeof errorPayload === "object" &&
    "detail" in errorPayload
  ) {
    const detail = errorPayload.detail;
    if (typeof detail === "string") {
      return detail;
    }
    if (detail && typeof detail === "object") {
      const message =
        "message" in detail && typeof detail.message === "string"
          ? detail.message
          : null;
      const retryAfter =
        "retry_after_seconds" in detail &&
        typeof detail.retry_after_seconds === "number"
          ? detail.retry_after_seconds
          : null;

      if (message && retryAfter) {
        return `${message} (retry in ~${retryAfter}s)`;
      }
      if (message) {
        return message;
      }
    }
  }

  return "Something went wrong while checking your ranking. Please try again.";
}

function historyLabel(entry: HistoryEntry) {
  if (entry.status === "found") {
    return `Rank #${entry.rank} on page ${entry.page}`;
  }

  if (entry.status === "not-found") {
    return "Not found in top 100";
  }

  return "Error";
}

export default function Home() {
  const [domain, setDomain] = useState("");
  const [keyword, setKeyword] = useState("");
  const [errors, setErrors] = useState<FormErrors>({});
  const [isLoading, setIsLoading] = useState(false);
  const [result, setResult] = useState<RankResult | null>(null);
  const [errorMessage, setErrorMessage] = useState("");
  const [submitted, setSubmitted] = useState({ domain: "", keyword: "" });
  const [history, setHistory] = useState<HistoryEntry[]>([]);

  const validate = () => {
    const nextErrors: FormErrors = {};

    if (!domain.trim()) {
      nextErrors.domain = "Enter a domain name.";
    }

    if (!keyword.trim()) {
      nextErrors.keyword = "Enter a keyword.";
    }

    setErrors(nextErrors);
    return Object.keys(nextErrors).length === 0;
  };

  const addHistoryEntry = (entry: Omit<HistoryEntry, "id">) => {
    setHistory((current) => [
      {
        ...entry,
        id: Date.now(),
      },
      ...current,
    ].slice(0, 5));
  };

  const removeHistoryEntry = (id: number) => {
    setHistory((current) => current.filter((entry) => entry.id !== id));
  };

  const resetCheck = () => {
    setDomain("");
    setKeyword("");
    setErrors({});
    setResult(null);
    setErrorMessage("");
    setSubmitted({ domain: "", keyword: "" });
  };

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();

    if (!validate()) {
      return;
    }

    const trimmedDomain = domain.trim();
    const trimmedKeyword = keyword.trim();

    setIsLoading(true);
    setResult(null);
    setErrorMessage("");
    setSubmitted({ domain: trimmedDomain, keyword: trimmedKeyword });

    try {
      const response = await fetch(checkRankUrl(), {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          domain: trimmedDomain,
          keyword: trimmedKeyword,
          force_refresh: false,
        }),
      });

      const data = await response.json().catch(() => null);

      if (!response.ok) {
        throw new Error(getErrorMessage(data));
      }

      const rankResult = data as RankResult;
      setResult(rankResult);
      addHistoryEntry({
        domain: trimmedDomain,
        keyword: trimmedKeyword,
        status: rankResult.found ? "found" : "not-found",
        rank: rankResult.found ? rankResult.rank : undefined,
        page: rankResult.found ? rankResult.page : undefined,
        url: rankResult.found ? rankResult.url : undefined,
        message: rankResult.found ? undefined : rankResult.message,
      });
    } catch (error) {
      const isNetworkError = error instanceof TypeError;
      const apiBaseUrl = resolveApiBaseUrl();
      const message = isNetworkError
        ? `Cannot reach the backend at ${apiBaseUrl}. Make sure the FastAPI server is running on your host PC (port ${apiBaseUrl.split(":").pop()}).`
        : error instanceof Error
          ? error.message
          : "Unable to connect to the ranking API. Make sure the backend is running.";

      setErrorMessage(message);
      addHistoryEntry({
        domain: trimmedDomain,
        keyword: trimmedKeyword,
        status: "error",
        message,
      });
    } finally {
      setIsLoading(false);
    }
  };

  const showCheckAnother = result !== null || Boolean(errorMessage);

  return (
    <main className="flex min-h-screen items-center justify-center bg-slate-100 px-4 py-8 sm:px-6">
      <section className="w-full max-w-2xl rounded-lg border border-slate-200 bg-white p-6 shadow-sm sm:p-8">
        <div className="mb-8 text-center">
          <p className="text-sm font-semibold uppercase tracking-wide text-teal-700">
            Google rank checker
          </p>
          <h1 className="mt-3 text-3xl font-bold text-slate-950 sm:text-4xl">
            Check Your Search Ranking
          </h1>
          <p className="mt-3 text-base leading-7 text-slate-600">
            Search the top 100 Google results for your domain and keyword.
          </p>
        </div>

        <form className="space-y-5" onSubmit={handleSubmit} noValidate>
          <div>
            <label
              className="mb-2 block text-sm font-medium text-slate-800"
              htmlFor="domain"
            >
              Domain Name
            </label>
            <input
              id="domain"
              name="domain"
              type="text"
              value={domain}
              onChange={(event) => {
                setDomain(event.target.value);
                setErrors((current) => ({ ...current, domain: undefined }));
              }}
              placeholder="example.com"
              className="w-full rounded-md border border-slate-300 bg-white px-4 py-3 text-slate-950 outline-none transition focus:border-teal-600 focus:ring-2 focus:ring-teal-100"
              aria-invalid={Boolean(errors.domain)}
              aria-describedby={errors.domain ? "domain-error" : undefined}
            />
            {errors.domain ? (
              <p className="mt-2 text-sm text-rose-700" id="domain-error">
                {errors.domain}
              </p>
            ) : null}
          </div>

          <div>
            <label
              className="mb-2 block text-sm font-medium text-slate-800"
              htmlFor="keyword"
            >
              Keyword
            </label>
            <input
              id="keyword"
              name="keyword"
              type="text"
              value={keyword}
              onChange={(event) => {
                setKeyword(event.target.value);
                setErrors((current) => ({ ...current, keyword: undefined }));
              }}
              placeholder="best shoes online"
              className="w-full rounded-md border border-slate-300 bg-white px-4 py-3 text-slate-950 outline-none transition focus:border-teal-600 focus:ring-2 focus:ring-teal-100"
              aria-invalid={Boolean(errors.keyword)}
              aria-describedby={errors.keyword ? "keyword-error" : undefined}
            />
            {errors.keyword ? (
              <p className="mt-2 text-sm text-rose-700" id="keyword-error">
                {errors.keyword}
              </p>
            ) : null}
          </div>

          <div className="flex flex-col gap-3 sm:flex-row">
            <button
              type="submit"
              disabled={isLoading}
              className="flex w-full items-center justify-center gap-3 rounded-md bg-teal-700 px-5 py-3 text-base font-semibold text-white transition hover:bg-teal-800 disabled:cursor-not-allowed disabled:bg-slate-400"
            >
              {isLoading ? (
                <span className="h-5 w-5 animate-spin rounded-full border-2 border-white border-t-transparent" />
              ) : null}
              {isLoading ? "Checking Ranking..." : "Check Ranking"}
            </button>

            {showCheckAnother ? (
              <button
                type="button"
                onClick={resetCheck}
                className="w-full rounded-md border border-slate-300 bg-white px-5 py-3 text-base font-semibold text-slate-800 transition hover:border-slate-400 hover:bg-slate-50 sm:w-auto"
              >
                Check Another
              </button>
            ) : null}
          </div>
        </form>

        <div className="mt-8 min-h-24">
          {result?.found ? (
            <div className="result-reveal rounded-lg border border-emerald-200 bg-emerald-50 p-5 text-emerald-950">
              <p className="text-lg font-semibold">
                Your website is ranked #{result.rank} for &quot;
                {submitted.keyword}&quot;
              </p>
              <p className="mt-1 text-sm text-emerald-800">
                Found on Google results page {result.page}.
              </p>
              <a
                className="mt-3 block break-words text-sm font-medium text-emerald-800 underline underline-offset-4"
                href={result.url}
                target="_blank"
                rel="noreferrer"
              >
                {result.url}
              </a>
            </div>
          ) : null}

          {result && !result.found ? (
            <div className="result-reveal rounded-lg border border-amber-200 bg-amber-50 p-5 text-amber-950">
              <p className="text-lg font-semibold">
                No website found for &quot;{formatDomainLabel(submitted.domain)}&quot; in the top
                100 Google results for &quot;{submitted.keyword}&quot;
              </p>
            </div>
          ) : null}

          {errorMessage ? (
            <div className="result-reveal rounded-lg border border-rose-200 bg-rose-50 p-5 text-rose-950">
              <p className="text-lg font-semibold">Unable to check ranking</p>
              <p className="mt-2 text-sm leading-6 text-rose-800">
                {errorMessage}
              </p>
            </div>
          ) : null}
        </div>

        {(result || errorMessage) ? (
          <div className="result-reveal mt-4 rounded-md border border-slate-200 bg-slate-50 px-4 py-3 text-sm leading-6 text-slate-600">
            <p>
              Ranking is based on a live Google search. Actual rankings may vary
              depending on location, device, and personalization.
            </p>
            <p className="mt-1">
              Wait at least 8 seconds between checks. Repeat searches for the same
              domain and keyword are cached for 1 hour.
            </p>
          </div>
        ) : null}

        {history.length > 0 ? (
          <section className="mt-8 border-t border-slate-200 pt-6">
            <h2 className="text-sm font-semibold uppercase tracking-wide text-slate-500">
              Recent checks
            </h2>
            <ul className="mt-4 space-y-3">
              {history.map((entry) => (
                <li
                  className="rounded-md border border-slate-200 bg-slate-50 p-4"
                  key={entry.id}
                >
                  <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
                    <div>
                      <p className="font-medium text-slate-950">
                        {entry.domain}
                      </p>
                      <p className="mt-1 text-sm text-slate-600">
                        {entry.keyword}
                      </p>
                    </div>
                    <div className="flex items-center gap-2">
                      <span
                        className={`w-fit rounded-full px-3 py-1 text-xs font-semibold ${
                          entry.status === "found"
                            ? "bg-emerald-100 text-emerald-800"
                            : entry.status === "not-found"
                              ? "bg-amber-100 text-amber-800"
                              : "bg-rose-100 text-rose-800"
                        }`}
                      >
                        {historyLabel(entry)}
                      </span>
                      <button
                        type="button"
                        onClick={() => removeHistoryEntry(entry.id)}
                        className="rounded-md border border-slate-300 bg-white px-2 py-1 text-xs font-semibold text-slate-600 transition hover:border-rose-300 hover:bg-rose-50 hover:text-rose-700"
                        aria-label={`Delete recent check for ${entry.domain}`}
                      >
                        Delete
                      </button>
                    </div>
                  </div>
                  {entry.url ? (
                    <a
                      className="mt-2 block break-words text-sm text-teal-700 underline underline-offset-4"
                      href={entry.url}
                      target="_blank"
                      rel="noreferrer"
                    >
                      {entry.url}
                    </a>
                  ) : null}
                  {entry.status === "error" && entry.message ? (
                    <p className="mt-2 text-sm text-rose-700">{entry.message}</p>
                  ) : null}
                </li>
              ))}
            </ul>
          </section>
        ) : null}
      </section>
    </main>
  );
}
