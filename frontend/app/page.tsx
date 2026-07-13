"use client";

import { FormEvent, useState } from "react";

type SearchContext = {
  country: string;
  language: string;
  device: "desktop" | "mobile";
  location?: string | null;
};

type RankResult =
  | {
      found: true;
      rank: number;
      page: number;
      url: string;
      search_context?: SearchContext;
    }
  | {
      found: false;
      message?: string;
      search_context?: SearchContext;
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
  context?: SearchContext;
};

type Option = {
  label: string;
  value: string;
};

const API_BASE_URL =
  process.env.NEXT_PUBLIC_API_URL?.replace(/\/$/, "") ?? "http://localhost:8000";
const API_URL = `${API_BASE_URL}/check-rank`;

const COUNTRY_OPTIONS: Option[] = [
  { label: "India", value: "in" },
  { label: "United States", value: "us" },
  { label: "United Kingdom", value: "uk" },
  { label: "Australia", value: "au" },
  { label: "Canada", value: "ca" },
  { label: "United Arab Emirates", value: "ae" },
  { label: "Singapore", value: "sg" },
  { label: "Germany", value: "de" },
];

const LANGUAGE_OPTIONS: Option[] = [
  { label: "English", value: "en" },
  { label: "Hindi", value: "hi" },
  { label: "Gujarati", value: "gu" },
  { label: "Marathi", value: "mr" },
  { label: "Tamil", value: "ta" },
  { label: "Telugu", value: "te" },
  { label: "French", value: "fr" },
  { label: "German", value: "de" },
];

const DEFAULT_CONTEXT: SearchContext = {
  country: "in",
  language: "en",
  device: "desktop",
  location: null,
};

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
    if (
      detail &&
      typeof detail === "object" &&
      "message" in detail &&
      typeof detail.message === "string"
    ) {
      return detail.message;
    }
  }

  return "Something went wrong while checking your ranking. Please try again.";
}

function optionLabel(options: Option[], value: string) {
  return options.find((option) => option.value === value)?.label ?? value.toUpperCase();
}

function contextWithLabels(context?: SearchContext) {
  const resolved = context ?? DEFAULT_CONTEXT;
  return {
    country: optionLabel(COUNTRY_OPTIONS, resolved.country),
    language: optionLabel(LANGUAGE_OPTIONS, resolved.language),
    device: resolved.device === "mobile" ? "Mobile" : "Desktop",
    location: resolved.location?.trim() || "",
  };
}

function contextBadge(context?: SearchContext) {
  const labels = contextWithLabels(context);
  return [labels.country, labels.device, labels.language].join(" · ");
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
  const [country, setCountry] = useState(DEFAULT_CONTEXT.country);
  const [language, setLanguage] = useState(DEFAULT_CONTEXT.language);
  const [device, setDevice] = useState<SearchContext["device"]>(DEFAULT_CONTEXT.device);
  const [location, setLocation] = useState("");
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [errors, setErrors] = useState<FormErrors>({});
  const [isLoading, setIsLoading] = useState(false);
  const [result, setResult] = useState<RankResult | null>(null);
  const [errorMessage, setErrorMessage] = useState("");
  const [submitted, setSubmitted] = useState({ domain: "", keyword: "" });
  const [submittedContext, setSubmittedContext] = useState<SearchContext>(DEFAULT_CONTEXT);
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
    setLocation("");
    setErrors({});
    setResult(null);
    setErrorMessage("");
    setSubmitted({ domain: "", keyword: "" });
    setSubmittedContext(DEFAULT_CONTEXT);
  };

  const selectedContext = (): SearchContext => ({
    country,
    language,
    device,
    location: location.trim() || null,
  });

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();

    if (!validate()) {
      return;
    }

    const trimmedDomain = domain.trim();
    const trimmedKeyword = keyword.trim();
    const context = selectedContext();

    setIsLoading(true);
    setResult(null);
    setErrorMessage("");
    setSubmitted({ domain: trimmedDomain, keyword: trimmedKeyword });
    setSubmittedContext(context);

    try {
      const response = await fetch(API_URL, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          domain: trimmedDomain,
          keyword: trimmedKeyword,
          force_refresh: true,
          country: context.country,
          language: context.language,
          device: context.device,
          location: context.location || undefined,
        }),
      });

      const data = await response.json().catch(() => null);

      if (!response.ok) {
        throw new Error(getErrorMessage(data));
      }

      const rankResult = data as RankResult;
      const responseContext = rankResult.search_context ?? context;
      setResult(rankResult);
      setSubmittedContext(responseContext);
      addHistoryEntry({
        domain: trimmedDomain,
        keyword: trimmedKeyword,
        status: rankResult.found ? "found" : "not-found",
        rank: rankResult.found ? rankResult.rank : undefined,
        page: rankResult.found ? rankResult.page : undefined,
        url: rankResult.found ? rankResult.url : undefined,
        message: rankResult.found ? undefined : rankResult.message,
        context: responseContext,
      });
    } catch (error) {
      const isNetworkError = error instanceof TypeError;
      const message = isNetworkError
        ? `Cannot reach the backend at ${API_BASE_URL}. Make sure the FastAPI server is running.`
        : error instanceof Error
          ? error.message
          : "Unable to connect to the ranking API. Make sure the backend is running.";

      setErrorMessage(message);
      addHistoryEntry({
        domain: trimmedDomain,
        keyword: trimmedKeyword,
        status: "error",
        message,
        context,
      });
    } finally {
      setIsLoading(false);
    }
  };

  const showCheckAnother = result !== null || Boolean(errorMessage);
  const resultContext = result?.search_context ?? submittedContext;
  const labels = contextWithLabels(resultContext);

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

          <div className="rounded-md border border-slate-200 bg-slate-50">
            <button
              type="button"
              className="flex w-full items-center justify-between px-4 py-3 text-left text-sm font-semibold text-slate-800"
              onClick={() => setAdvancedOpen((current) => !current)}
              aria-expanded={advancedOpen}
            >
              <span>Advanced Options</span>
              <span className="text-slate-500">{advancedOpen ? "Hide" : "Show"}</span>
            </button>

            {advancedOpen ? (
              <div className="grid gap-4 border-t border-slate-200 p-4 sm:grid-cols-2">
                <div>
                  <label className="mb-2 block text-sm font-medium text-slate-800" htmlFor="country">
                    Country
                  </label>
                  <select
                    id="country"
                    value={country}
                    onChange={(event) => setCountry(event.target.value)}
                    className="w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-slate-950 outline-none transition focus:border-teal-600 focus:ring-2 focus:ring-teal-100"
                  >
                    {COUNTRY_OPTIONS.map((option) => (
                      <option key={option.value} value={option.value}>
                        {option.label}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="mb-2 block text-sm font-medium text-slate-800" htmlFor="language">
                    Language
                  </label>
                  <select
                    id="language"
                    value={language}
                    onChange={(event) => setLanguage(event.target.value)}
                    className="w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-slate-950 outline-none transition focus:border-teal-600 focus:ring-2 focus:ring-teal-100"
                  >
                    {LANGUAGE_OPTIONS.map((option) => (
                      <option key={option.value} value={option.value}>
                        {option.label}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <p className="mb-2 text-sm font-medium text-slate-800">Device</p>
                  <div className="grid grid-cols-2 rounded-md border border-slate-300 bg-white p-1">
                    {(["desktop", "mobile"] as const).map((value) => (
                      <button
                        key={value}
                        type="button"
                        onClick={() => setDevice(value)}
                        className={`rounded px-3 py-2 text-sm font-semibold transition ${
                          device === value
                            ? "bg-teal-700 text-white"
                            : "text-slate-700 hover:bg-slate-100"
                        }`}
                      >
                        {value === "desktop" ? "Desktop" : "Mobile"}
                      </button>
                    ))}
                  </div>
                </div>

                <div>
                  <label className="mb-2 block text-sm font-medium text-slate-800" htmlFor="location">
                    City/Location
                  </label>
                  <input
                    id="location"
                    type="text"
                    value={location}
                    onChange={(event) => setLocation(event.target.value)}
                    placeholder="Ahmedabad, Gujarat, India"
                    className="w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-slate-950 outline-none transition focus:border-teal-600 focus:ring-2 focus:ring-teal-100"
                  />
                </div>
              </div>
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
              <div className="mb-3 w-fit rounded-full bg-white/80 px-3 py-1 text-xs font-semibold text-emerald-800">
                {contextBadge(resultContext)}
              </div>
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
              <div className="mb-3 w-fit rounded-full bg-white/80 px-3 py-1 text-xs font-semibold text-amber-800">
                {contextBadge(resultContext)}
              </div>
              <p className="text-lg font-semibold">
                No website found for &quot;{submitted.domain}&quot; in the top
                100 Google results for &quot;{submitted.keyword}&quot;
              </p>
            </div>
          ) : null}

          {errorMessage ? (
            <div className="result-reveal rounded-lg border border-rose-200 bg-rose-50 p-5 text-rose-950">
              <div className="mb-3 w-fit rounded-full bg-white/80 px-3 py-1 text-xs font-semibold text-rose-800">
                {contextBadge(resultContext)}
              </div>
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
              Ranking is based on a neutral Google search from {labels.country} ({labels.device}).
              Actual rankings may vary depending on the user&apos;s location, device,
              language, and personalization settings.
            </p>
            {labels.location ? (
              <p className="mt-1">Location-specific search: {labels.location}</p>
            ) : null}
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
                      <p className="mt-1 text-xs text-slate-500">
                        {contextBadge(entry.context)}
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


