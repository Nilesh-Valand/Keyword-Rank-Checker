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

export function normalizeDomainKey(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//i, "")
    .replace(/^www\./i, "")
    .replace(/\/.*$/, "");
}

/** Merge rows so each domain appears once with comma-separated keywords. */
export function mergeRowsByDomain(
  rows: DomainKeywordPair[],
): DomainKeywordPair[] {
  const order: string[] = [];
  const byDomain = new Map<string, { domain: string; keywords: string[] }>();

  rows.forEach((row) => {
    const domain = row.domain.trim();
    if (!domain) {
      return;
    }

    const key = normalizeDomainKey(domain) || domain.toLowerCase();
    const keywords = splitKeywords(row.keyword);
    if (keywords.length === 0) {
      return;
    }

    const existing = byDomain.get(key);
    if (!existing) {
      order.push(key);
      byDomain.set(key, { domain, keywords: [...keywords] });
      return;
    }

    keywords.forEach((keyword) => {
      const alreadyExists = existing.keywords.some(
        (entry) => entry.toLowerCase() === keyword.toLowerCase(),
      );
      if (!alreadyExists) {
        existing.keywords.push(keyword);
      }
    });
  });

  return order.map((key) => {
    const entry = byDomain.get(key)!;
    return {
      domain: entry.domain,
      keyword: entry.keywords.join(", "),
    };
  });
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
