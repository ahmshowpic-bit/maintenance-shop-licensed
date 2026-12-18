import { TriangleAlert } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { userErrorText } from '@/lib/userError';

/** One error shape everywhere: what could not be loaded, the safe reason, and a way to try again. */
export function ErrorState({ title, error, onRetry, retrying }: {
  title: string;
  error?: unknown;
  onRetry?: () => void;
  retrying?: boolean;
}) {
  const detail = error === undefined ? null : userErrorText(error, '');
  return (
    <div role="alert" className="flex flex-col items-center gap-2 p-10 text-center">
      <TriangleAlert size={22} className="text-danger" aria-hidden="true" />
      <p className="font-semibold text-danger">{title}</p>
      {detail ? <p className="max-w-md text-sm leading-6 text-muted">{detail}</p> : null}
      {onRetry ? (
        <Button size="sm" variant="outline" disabled={retrying} onClick={onRetry}>
          {retrying ? 'جارٍ إعادة المحاولة…' : 'إعادة المحاولة'}
        </Button>
      ) : null}
    </div>
  );
}
