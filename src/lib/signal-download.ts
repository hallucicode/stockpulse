// One-off download of past signals, pure part: which page to ask for next.
//
// The provider returns the newest rows of a date range, up to a page
// limit, so older rows are reached by moving the end of the range back.
//
// Pure module: no I/O, no clock.

const MS_PER_DAY = 86_400_000;

export const isoDay = (date: Date): string => date.toISOString().slice(0, 10);

export function daysBefore(day: string, days: number): string {
  return isoDay(new Date(Date.parse(day) - days * MS_PER_DAY));
}

export interface PageResult {
  /** First day we want, YYYY-MM-DD. */
  from: string;
  /** Last day of the page just received. */
  end: string;
  rowCount: number;
  /** Day of the oldest row received. */
  oldestDay: string;
}

export interface PagingRules {
  /** At least this many rows means the page was cut off. */
  fullPageRows: number;
  /** Always move back at least this many days per page. */
  minStepDays: number;
}

/** Did this page fill up before reaching `minStepDays` back? */
export function isDensePage(page: PageResult, rules: PagingRules): boolean {
  return (
    page.rowCount >= rules.fullPageRows &&
    page.oldestDay > daysBefore(page.end, rules.minStepDays)
  );
}

/** The next page's last day, or null when everything has been fetched. */
export function nextPageEnd(
  page: PageResult,
  rules: PagingRules
): string | null {
  if (page.rowCount < rules.fullPageRows) return null;
  const next = isDensePage(page, rules)
    ? daysBefore(page.end, rules.minStepDays)
    : // Ask for the oldest day again: the page may have cut it short.
      page.oldestDay;
  return next < page.from ? null : next;
}
