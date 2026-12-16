/** What the cloud backup needs from a cloud drive. electron/gdrive.ts is the Google implementation; tests use a fake. */
export interface CloudFile { id: string; name: string; createdTime: string; size: number; appProperties: Record<string, string> }
/** Bytes handed to Google so far; the card turns this into a percentage. Optional: a drive that cannot report it just omits the call. */
export interface UploadProgress { sent: number; total: number }
export interface CloudDrive {
  /** Opens the browser, waits for the owner's consent and returns the refresh token. Throws CloudError. */
  authorize(): Promise<string>;
  /** The id_token from the same consent, when the drive can provide one: that is what signs the queue in. */
  lastIdToken?(): string | null;
  upload(refreshToken: string, name: string, filePath: string, props: Record<string, string>, onProgress?: (p: UploadProgress) => void): Promise<void>;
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
 * body: only fixed text and Google's own error codes (invalid_grant, accessNotConfigured ...). Safe for the toast and the log.
 */
export class CloudError extends Error {
  constructor(readonly code: string, message: string) { super(message); this.name = 'CloudError'; }
}

const TEXT: Record<string, string> = {
  no_secret: 'نسخة البرنامج دي اتبنت من غير GOOGLE_OAUTH_CLIENT_SECRET. أضفه في GitHub Actions (وفي الـworkflow) وابنِ نسخة جديدة',
  secret_is_client_id: 'النسخة دي اتبنت بالـClient ID مكان الـClient Secret (قيمة GOOGLE_OAUTH_CLIENT_SECRET في GitHub غلط). حط الـSecret اللي بيبدأ بـ GOCSPX- وابنِ نسخة جديدة',
  invalid_client: 'Google رفض بيانات التطبيق (Client ID أو Client Secret غير صحيح أو لا يخص نفس العميل)',
  invalid_grant: 'Google رفض الكود أو انتهت صلاحية الربط. اربط الحساب من جديد',
  redirect_uri_mismatch: 'عنوان الرجوع المحلي مرفوض من Google (لازم العميل يكون من نوع Desktop app)',
  access_denied: 'تم رفض الإذن أو إلغاؤه في صفحة Google',
  state_mismatch: 'رد غير متوقع في صفحة الربط (state). جرّب مرة تانية',
  timeout: 'انتهت مهلة الربط (5 دقائق) من غير رد من المتصفح',
  network: 'تعذّر الاتصال بـ Google. افحص الإنترنت وجرّب تاني',
  seal_unavailable: 'تشفير ويندوز (DPAPI) غير متاح، فمقدرناش نحفظ الربط بأمان',
  api_disabled: 'Google Drive API غير مفعّل في مشروع Google Cloud',
  insufficient_scope: 'لم يتم منح إذن drive.appdata. اربط تاني ووافق على كل الصلاحيات المطلوبة',
  no_refresh_token: 'Google لم يرسل توكن دائم. شيل صلاحية التطبيق من حساب Google وجرّب تاني',
  quota: 'مساحة Google Drive ممتلئة',
  loopback: 'تعذّر تشغيل المستقبل المحلي لرد Google (127.0.0.1)',
  upload_no_session: 'Google لم يفتح جلسة رفع للنسخة. جرّب مرة تانية',
  db_check_failed: 'قاعدة البيانات فيها مشكلة، فمارفعناش نسخة ومامسحنا حاجة من Drive. اتأكد من سلامة البيانات الأول',
  verify_missing: 'النسخة اترفعت لكن مش ظاهرة على Drive، فمامسحنا أي نسخة قديمة. هنجرّب تاني تلقائي',
  verify_size: 'النسخة اللي على Drive حجمها مختلف عن الأصل، فمامسحنا أي نسخة قديمة. هنجرّب تاني تلقائي',
  verify_header: 'النسخة اللي على Drive مش مطابقة للأصل، فمامسحنا أي نسخة قديمة. هنجرّب تاني تلقائي',
  no_download: 'قراءة نسخ الأندرويد من Drive غير متاحة في هذا الإصدار',
};
export function cloudText(code: string, extra?: string): string {
  const base = TEXT[code] ?? 'تعذّر الاتصال بـ Google Drive';
  return `${base} [${code}${extra ? ` | ${extra}` : ''}]`;     // the bracket is for the support chat: our code, then HTTP status / Google's error name
}
export const cloudError = (code: string, extra?: string): CloudError => new CloudError(code, cloudText(code, extra));
