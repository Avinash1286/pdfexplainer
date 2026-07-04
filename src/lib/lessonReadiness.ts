// Threshold (as a percentage) at which a user can start watching a lesson
// while the rest of the pages keep generating in the background.
//
// We pick 30% so that on a 10-page document the user only waits for 3 pages
// to finish (~1-3 minutes per page) before they can start. Below this we
// don't yet have enough material to give a meaningful "lesson started" feel,
// and the resume math becomes uncomfortable.
export const LESSON_PREVIEW_THRESHOLD_PERCENT = 30;

export interface ReadinessSummary {
  status: string;
  processingStage: string | null;
  progressPercent: number;
  isFullyReady: boolean;
  isFailed: boolean;
  totalPageCount: number;
  readyPageCount: number;
  failedPageCount: number;
  readyPercent: number;
  firstReadyPageNumber: number | null;
  perPage: { pageNumber: number; ready: boolean; failed: boolean }[];
}

/** A document is watchable if any page is ready and the doc hasn't failed outright. */
export function canStartLesson(summary: ReadinessSummary | null | undefined): boolean {
  if (!summary) return false;
  if (summary.isFailed && summary.readyPageCount === 0) return false;
  if (summary.isFullyReady) return true;
  return (
    summary.readyPageCount > 0 &&
    summary.readyPercent >= LESSON_PREVIEW_THRESHOLD_PERCENT
  );
}

/**
 * The page that's most likely being analyzed right now: the first page that
 * isn't ready and isn't a permanent failure.
 */
export function getInProgressPageNumber(
  summary: ReadinessSummary | null | undefined,
): number | null {
  if (!summary) return null;
  return (
    summary.perPage.find((page) => !page.ready && !page.failed)?.pageNumber ??
    null
  );
}
