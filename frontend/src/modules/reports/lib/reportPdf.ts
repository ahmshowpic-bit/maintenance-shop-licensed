import type { ReportSummary } from '@shared/types/reports';
import { buildReportHtml, FONT_MARKER, reportFileName, type ReportShop } from './reportHtml';

/**
 * Save the report as a PDF. In the desktop app the main process prints it and asks where to save (resolves with the saved path,
 * or null when the owner cancelled). In a plain browser (development only) the page opens in a tab so it can be printed to PDF.
 */
export async function saveReportPdf(s: ReportSummary, shop: ReportShop): Promise<string | null> {
  const html = buildReportHtml(s, shop);
  if (window.shopShell) return window.shopShell.saveReportPdf(html, reportFileName(s));
  const url = URL.createObjectURL(new Blob([html.replace(FONT_MARKER, '')], { type: 'text/html;charset=utf-8' }));
  window.open(url, '_blank', 'noopener');
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
  return null;
}
