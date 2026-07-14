import * as XLSX from "xlsx";

export type ExportQueueItem = {
  domain: string;
  keyword: string;
  status: string;
  rank?: number;
  message?: string;
};

function formatDomainLabel(value: string) {
  return value
    .trim()
    .replace(/^https?:\/\//i, "")
    .replace(/^www\./i, "")
    .replace(/\/.*$/, "");
}

function formatRankValue(item: ExportQueueItem): string | number {
  if (item.status === "found" && item.rank != null) {
    return item.rank;
  }
  if (item.status === "not-found") {
    return "Not found in top 100";
  }
  if (item.status === "error") {
    return item.message || "Error";
  }
  if (item.status === "stopped") {
    return "Stopped";
  }
  if (item.status === "running") {
    return "Checking...";
  }
  if (item.status === "waiting") {
    return item.message || "Waiting...";
  }
  return "Pending";
}

export function exportQueueToExcel(
  items: ExportQueueItem[],
  filename?: string,
): void {
  // Export only finished checks (successful or failed). Stopped/pending are excluded.
  const exportable = items.filter((item) =>
    ["found", "not-found", "error"].includes(item.status),
  );

  const rows = exportable.map((item) => ({
    "Domain Name": formatDomainLabel(item.domain),
    Keyword: item.keyword.trim(),
    Rank: formatRankValue(item),
  }));

  const worksheet = XLSX.utils.json_to_sheet(
    rows.length > 0
      ? rows
      : [{ "Domain Name": "", Keyword: "", Rank: "No completed checks" }],
  );
  worksheet["!cols"] = [{ wch: 32 }, { wch: 40 }, { wch: 24 }];

  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, worksheet, "Rank Results");

  const date = new Date().toISOString().slice(0, 10);
  XLSX.writeFile(workbook, filename ?? `rank-check-results-${date}.xlsx`);
}
