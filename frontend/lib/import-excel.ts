import * as XLSX from "xlsx";

import {
  type DomainKeywordPair,
  splitKeywords,
} from "./check-utils";

export type ImportExcelResult = {
  rows: DomainKeywordPair[];
  error?: string;
};

function normalizeHeader(value: unknown): string {
  return String(value ?? "")
    .trim()
    .toLowerCase()
    .replace(/\s+/g, " ");
}

function findColumnKey(
  row: Record<string, unknown>,
  aliases: string[],
): string | null {
  for (const key of Object.keys(row)) {
    const normalized = normalizeHeader(key);
    if (aliases.some((alias) => normalized === alias || normalized.includes(alias))) {
      return key;
    }
  }
  return null;
}

function looksLikeHeader(cells: unknown[]): boolean {
  const first = normalizeHeader(cells[0]);
  const second = normalizeHeader(cells[1]);
  const domainHints = ["domain", "website", "url"];
  const keywordHints = ["keyword", "key word", "search"];

  return (
    domainHints.some((hint) => first.includes(hint)) &&
    keywordHints.some((hint) => second.includes(hint))
  );
}

function expandImportedRow(row: DomainKeywordPair): DomainKeywordPair[] {
  const domain = row.domain.trim();
  if (!domain) {
    return [];
  }

  return splitKeywords(row.keyword).map((keyword) => ({
    domain,
    keyword,
  }));
}

function parseObjectRows(
  jsonRows: Record<string, unknown>[],
): DomainKeywordPair[] {
  if (jsonRows.length === 0) {
    return [];
  }

  const domainKey = findColumnKey(jsonRows[0], [
    "domain name",
    "domain",
    "website",
    "url",
  ]);
  const keywordKey = findColumnKey(jsonRows[0], [
    "keyword",
    "keywords",
    "key word",
    "search keyword",
  ]);

  if (!domainKey || !keywordKey) {
    return [];
  }

  return jsonRows
    .map((row) => ({
      domain: String(row[domainKey] ?? "").trim(),
      keyword: String(row[keywordKey] ?? "").trim(),
    }))
    .filter((row) => row.domain || row.keyword)
    .flatMap((row) => expandImportedRow(row));
}

function parseMatrixRows(sheet: XLSX.WorkSheet): DomainKeywordPair[] {
  const matrix = XLSX.utils.sheet_to_json<unknown[]>(sheet, {
    header: 1,
    defval: "",
  });

  if (matrix.length === 0) {
    return [];
  }

  const dataRows = looksLikeHeader(matrix[0]) ? matrix.slice(1) : matrix;

  return dataRows
    .map((row) => ({
      domain: String(row[0] ?? "").trim(),
      keyword: String(row[1] ?? "").trim(),
    }))
    .filter((row) => row.domain || row.keyword)
    .flatMap((row) => expandImportedRow(row));
}

export function parseImportExcel(buffer: ArrayBuffer): ImportExcelResult {
  const workbook = XLSX.read(buffer, { type: "array" });
  const sheetName = workbook.SheetNames[0];

  if (!sheetName) {
    return { rows: [], error: "The Excel file has no sheets." };
  }

  const sheet = workbook.Sheets[sheetName];
  const jsonRows = XLSX.utils.sheet_to_json<Record<string, unknown>>(sheet, {
    defval: "",
  });

  const parsedRows = (() => {
    const objectRows = parseObjectRows(jsonRows);
    if (objectRows.length > 0) {
      return objectRows;
    }
    return parseMatrixRows(sheet);
  })();

  if (parsedRows.length === 0) {
    return {
      rows: [],
      error:
        "No valid rows found. Use columns named Domain Name and Keyword, with data starting from row 2.",
    };
  }

  return { rows: parsedRows };
}
