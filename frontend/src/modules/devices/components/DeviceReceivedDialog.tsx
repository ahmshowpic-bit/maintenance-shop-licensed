import { useEffect, useRef } from 'react';
import { Button } from '@/components/ui/button';
import { DialogShell } from '@/components/ui/dialog';
import { parseDeviceNumber } from '@/lib/deviceCode';
import { getAutoPrintLabel } from '@/lib/deviceLabel';
import { LabelPrintControls, printStickerWithToast } from './LabelPrintControls';

/**
 * Shown right after a device is received: the number it got, big, with a reminder to write it on the device.
 * That number is what the owner types later (F6) to find the device, so «DV-0025» is shown as «25».
 * Closing it (button, Esc or ✕) goes on to the repair's details, exactly as before.
 */
export function DeviceReceivedDialog({ deviceCode, model = null, customer = null, onClose }: { deviceCode: string | null; model?: string | null; customer?: string | null; onClose: () => void }) {
  const open = deviceCode !== null;
  const ok = useRef<HTMLButtonElement>(null);
  const number = deviceCode ? (parseDeviceNumber(deviceCode)?.number ?? deviceCode) : '';

  // Radix would focus the ✕ button; Enter should confirm instead
  useEffect(() => {
    if (!open) return;
    const t = setTimeout(() => ok.current?.focus(), 60);
    return () => clearTimeout(t);
  }, [open]);

  // «print automatically» (chosen in this dialog, remembered on this PC): the sticker goes out as soon as the device is received
  useEffect(() => {
    if (deviceCode && getAutoPrintLabel()) void printStickerWithToast(deviceCode, model, customer);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- print once per received device, not again when its model/name object changes
  }, [deviceCode]);

  return (
    <DialogShell
      open={open} onOpenChange={(o) => { if (!o) onClose(); }} size="md" title="تم استلام الجهاز"
      footer={<Button ref={ok} onClick={onClose}>تمام، كتبت الرقم على الجهاز</Button>}
    >
      <div className="space-y-4 text-center">
        <div>
          <div className="text-sm font-semibold text-muted">رقم الجهاز</div>
          <div className="text-7xl font-extrabold leading-tight text-primary" dir="ltr">{number}</div>
          <div className="text-sm text-muted" dir="ltr">{deviceCode}</div>
        </div>
        <p className="rounded-lg bg-warning-soft px-4 py-3 text-sm font-bold text-warning">
          اكتب الرقم ده على الجهاز (على بلاصق في الضهر) عشان تلاقيه بسرعة وقت التسليم.
        </p>
        {deviceCode && <LabelPrintControls code={deviceCode} caption={model} customer={customer} />}
      </div>
    </DialogShell>
  );
}
