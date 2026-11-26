import { describe, expect, it } from 'vitest';
import { buildLabelHtml, labelNumberSize, LABEL_H_MM, LABEL_W_MM } from '../src/lib/deviceLabel';

describe('the device sticker', () => {
  it('prints the number the owner types (DV-0025 → 25) with the full code under it', () => {
    const html = buildLabelHtml('DV-0025');
    expect(html).toContain('<div class="n">25</div>');
    expect(html).toContain('<div class="c">DV-0025</div>');
    expect(html).toContain(`size: ${LABEL_W_MM}mm ${LABEL_H_MM}mm`);
  });
  it('shows the optional caption, escaped and cut to 40 characters', () => {
    expect(buildLabelHtml('DV-0007', '<b>A15</b>')).toContain('&lt;b&gt;A15&lt;/b&gt;');
    expect(buildLabelHtml('DV-0007', 'x'.repeat(80)).match(/x{10,}/)?.[0].length).toBe(40);
    expect(buildLabelHtml('DV-0007')).not.toContain('class="m"');
  });
  it('shrinks the number as it gets longer, so it never overflows the 38 mm label', () => {
    expect(labelNumberSize(2, false)).toBeGreaterThan(labelNumberSize(4, false));
    expect(labelNumberSize(4, false)).toBeGreaterThan(labelNumberSize(6, false));
    expect(labelNumberSize(3, true)).toBeLessThan(labelNumberSize(3, false));
  });
});
