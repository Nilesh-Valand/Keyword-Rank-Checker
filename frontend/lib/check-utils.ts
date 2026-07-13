export type DomainKeywordPair = {
  domain: string;
  keyword: string;
};

export function splitKeywords(value: string): string[] {
  return value
    .split(",")
    .map((keyword) => keyword.trim())
    .filter(Boolean);
}

export function expandRowsToChecks(
  rows: DomainKeywordPair[],
): DomainKeywordPair[] {
  const checks: DomainKeywordPair[] = [];

  rows.forEach((row) => {
    const domain = row.domain.trim();
    if (!domain) {
      return;
    }

    splitKeywords(row.keyword).forEach((keyword) => {
      checks.push({ domain, keyword });
    });
  });

  return checks;
}
