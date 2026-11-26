import { describe, expect, it } from 'vitest';
import { buildLabelHtml, labelNumberSize, normalizeLabelOptions, LABEL_H_MM, LABEL_W_MM } from '../src/lib/deviceLabel';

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
  it('a short sticker is printed as ONE row (number beside the code), never stacked over two stickers', () => {
    const html = buildLabelHtml('DV-0135', 'A17', { widthMm: 38, heightMm: 12 });
    expect(html).toContain('size: 38mm 12mm');
    expect(html).toContain('flex-direction: row');
    expect(html).toContain('<div class="t">');
    expect(html).toContain('>A17<');
    expect(buildLabelHtml('DV-0135', 'A17', { layout: 'row' })).toContain('flex-direction: row');
  });
  it('the page is a hair smaller than the label so rounding cannot add a second page', () => {
    expect(buildLabelHtml('DV-0135', null, { heightMm: 25 })).toContain('height: 24.6mm');
  });
  it('«number only» and «number + code» leave the model out', () => {
    expect(buildLabelHtml('DV-0135', 'A17', { layout: 'number', heightMm: 25 })).not.toContain('A17');
    expect(buildLabelHtml('DV-0135', 'A17', { layout: 'number', heightMm: 25 })).not.toContain('class="c"');
    expect(buildLabelHtml('DV-0135', 'A17', { layout: 'code', heightMm: 25 })).not.toContain('A17');
    expect(buildLabelHtml('DV-0135', 'A17', { layout: 'code', heightMm: 25 })).toContain('<div class="c">DV-0135</div>');
  });
  it('an invalid saved size or layout falls back to the default', () => {
    expect(normalizeLabelOptions({ widthMm: 3, heightMm: NaN, layout: 'x' as never })).toEqual({ widthMm: 38, heightMm: 12, layout: 'row', showCustomer: false });
    expect(normalizeLabelOptions(null)).toEqual({ widthMm: 38, heightMm: 12, layout: 'row', showCustomer: false });
  });
  it('prints the customer name under the number only when asked, escaped and cut to 30 characters', () => {
    expect(buildLabelHtml('DV-0135', 'A17', {}, 'احمد سيد')).not.toContain('احمد');
    const html = buildLabelHtml('DV-0135', 'A17', { showCustomer: true, layout: 'full', heightMm: 25 }, 'احمد سيد');
    expect(html).toContain('<div class="w">احمد سيد</div>');
    expect(html.indexOf('class="n"')).toBeLessThan(html.indexOf('class="w"'));
    expect(html.indexOf('class="w"')).toBeLessThan(html.indexOf('class="c"'));
    expect(buildLabelHtml('DV-1', null, { showCustomer: true }, '<b>x</b>')).toContain('&lt;b&gt;x&lt;/b&gt;');
    expect(buildLabelHtml('DV-1', null, { showCustomer: true }, 'ب'.repeat(80)).match(/ب{5,}/)?.[0].length).toBe(30);
    expect(buildLabelHtml('DV-1', null, { showCustomer: true, heightMm: 12 }, 'احمد')).toContain('class="w"');
    expect(buildLabelHtml('DV-1', null, { showCustomer: true })).not.toContain('class="w"');
  });
});
