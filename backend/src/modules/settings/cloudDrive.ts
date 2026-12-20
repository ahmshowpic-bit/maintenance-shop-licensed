/** What the cloud backup needs from a cloud drive. electron/gdrive.ts is the Google implementation; tests use a fake. */
export interface CloudFile { id: string; name: string; createdTime: string; size: number; appProperties: Record<string, string> }
/** Bytes handed to Google so far; the card turns this into a percentage. Optional: a drive that cannot report it just omits the call. */
export interface UploadProgress { sent: number; total: number }
export interface CloudDrive {
  /** Opens the browser, waits for the owner's consent and returns the refresh token. Throws CloudError. */
  authorize(): Promise<string>;
  /** The id_token from the same consent, when the drive can provide one: that is what signs the queue in. */
  lastIdToken?(): string | null;
  /**
   * `sessionFile` keeps the resumable session (and the bytes Google already holds) between attempts: a copy that was
   * interrupted continues from where Drive got to instead of starting again at zero.
   */
  upload(refreshToken: string, name: string, filePath: string, props: Record<string, string>, onProgress?: (p: UploadProgress) => void, opts?: { sessionFile?: string }): Promise<void>;
  list(refreshToken: string): Promise<CloudFile[]>;
  remove(refreshToken: string, id: string): Promise<void>;
  revoke(refreshToken: string): Promise<void>;
  /**
   * Saves a file's bytes to destPath (used to bring an Android backup down before restoring it). With a range, only those bytes
   * are written, so a backup header can be read without downloading the whole database. Optional: a drive without it can still
   * back up and list; only "restore from Drive" needs it.
   */
  download?(refreshToken: string, id: string, destPath: string, range?: { start: number; end: number }, onProgress?: (p: UploadProgress) => void): Promise<void>;
}

/**
 * A failure with a SHORT machine code and a safe Arabic sentence. Neither ever contains a token, the client secret or a response
 * body: only fixed text; the machine code travels separately for the log and never reaches the screen.
 */
export class CloudError extends Error {
  constructor(readonly code: string, message: string) { super(message); this.name = 'CloudError'; }
}

const TEXT: Record<string, string> = {
  no_secret: 'هذا الإصدار غير مهيأ لربط حساب Google. حدّث البرنامج وحاول مرة أخرى.',
  secret_is_client_id: 'هذا الإصدار غير مهيأ لربط حساب Google. حدّث البرنامج وحاول مرة أخرى.',
  invalid_client: 'رفضت Google بيانات التطبيق. حدّث البرنامج وحاول مرة أخرى.',
  invalid_grant: 'انتهت صلاحية الربط أو رفضته Google. اربط الحساب من جديد.',
  redirect_uri_mismatch: 'رفضت Google إتمام الربط. حدّث البرنامج وحاول مرة أخرى.',
  access_denied: 'تم رفض الإذن أو إلغاؤه في صفحة Google.',
  state_mismatch: 'وصل رد غير متوقع من صفحة الربط. حاول مرة أخرى.',
  timeout: 'انتهت مهلة الربط دون رد من المتصفح. حاول مرة أخرى.',
  network: 'تعذّر الاتصال بـ Google. تحقق من الإنترنت وحاول مرة أخرى.',
  net_timeout: 'انتهت مهلة الاتصال بـ Google دون رد. تحقق من الإنترنت وحاول مرة أخرى.',
  upload_timeout: 'لم يكتمل رفع النسخة قبل انتهاء المهلة. سيُستكمل من حيث توقف في المحاولة القادمة.',
  upload_incomplete: 'لم يكتمل رفع النسخة الاحتياطية. ستُعاد المحاولة تلقائيًا.',
  session_lost: 'انتهت جلسة الرفع عند Google. ستبدأ المحاولة القادمة من جديد.',
  token_401: 'انتهت صلاحية الجلسة مع Google. ستُعاد المحاولة تلقائيًا.',
  seal_unavailable: 'تعذّر حفظ الربط بأمان على هذا الجهاز.',
  api_disabled: 'خدمة Google Drive غير مفعّلة لهذا التطبيق. تواصل مع الدعم.',
  insufficient_scope: 'لم يتم منح الإذن المطلوب. اربط الحساب من جديد ووافق على الأذونات المطلوبة.',
  no_refresh_token: 'لم تُكمل Google الربط. ألغِ إذن التطبيق من حساب Google ثم حاول مرة أخرى.',
  quota: 'مساحة Google Drive ممتلئة. حرّر مساحة ثم حاول مرة أخرى.',
  loopback: 'تعذّر إتمام الربط على هذا الجهاز. حاول مرة أخرى.',
  upload_no_session: 'تعذّر بدء رفع النسخة إلى Google Drive. حاول مرة أخرى.',
  db_check_failed: 'تعذّر التحقق من سلامة البيانات، فلم تُرفع نسخة ولم يُحذف شيء من Google Drive.',
  verify_missing: 'لم تظهر النسخة المرفوعة على Google Drive، فلم تُحذف أي نسخة سابقة. ستُعاد المحاولة تلقائيًا.',
  verify_size: 'حجم النسخة على Google Drive مختلف عن الأصل، فلم تُحذف أي نسخة سابقة. ستُعاد المحاولة تلقائيًا.',
  verify_header: 'النسخة على Google Drive غير مطابقة للأصل، فلم تُحذف أي نسخة سابقة. ستُعاد المحاولة تلقائيًا.',
  no_download: 'قراءة نسخ الهاتف من Google Drive غير متاحة في هذا الإصدار.',
};
export function cloudText(code: string, _extra?: string): string {
  // The code and any provider detail stay in the log (CloudError.code); the customer reads one plain sentence.
  return TEXT[code] ?? 'تعذّر الاتصال بـ Google Drive. تحقق من الإنترنت وحاول مرة أخرى.';
}
export const cloudError = (code: string, extra?: string): CloudError => new CloudError(code, cloudText(code, extra));
