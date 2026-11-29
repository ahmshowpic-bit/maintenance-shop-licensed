import { describe, expect, it } from 'vitest';
import { targetInfo, wizardKeyAction, type KeyInfo, type TargetInfo } from '../src/lib/wizardKeys';

const enter: KeyInfo = { key: 'Enter', code: 'Enter' };
const text: TargetInfo = { tagName: 'INPUT', type: 'text' };
const act = (e: Partial<KeyInfo>, t: TargetInfo, last = false) => wizardKeyAction({ ...enter, ...e }, t, last);

describe('Enter = Next, Enter on the last step = save', () => {
  it('moves on from every kind of text field and from the dialog itself', () => {
    for (const t of [text, { tagName: 'INPUT', type: 'tel' }, { tagName: 'INPUT', type: 'number' }, { tagName: 'INPUT' }, { tagName: 'SELECT' }, { tagName: 'DIV' }, {}] as TargetInfo[])
      expect(act({}, t)).toBe('next');
  });
  it('saves on the last step', () => {
    expect(act({}, text, true)).toBe('save');
    expect(act({}, {}, true)).toBe('save');
    expect(act({ code: 'NumpadEnter', key: 'Enter' }, text, true)).toBe('save');
  });
  it('does nothing for other keys', () => {
    expect(act({ key: 'a', code: 'KeyA' }, text)).toBe('none');
    expect(act({ key: 'Tab', code: 'Tab' }, text, true)).toBe('none');
  });
});

describe('Enter keeps its own job where it has one', () => {
  it('textarea (new line), buttons, links, chips, radios, checkboxes, summary', () => {
    for (const t of [
      { tagName: 'TEXTAREA' }, { tagName: 'BUTTON' }, { tagName: 'A' }, { tagName: 'SUMMARY' },
      { tagName: 'INPUT', type: 'checkbox' }, { tagName: 'INPUT', type: 'radio' }, { tagName: 'INPUT', type: 'submit' }, { tagName: 'INPUT', type: 'file' },
      { tagName: 'DIV', role: 'radio' }, { tagName: 'SPAN', role: 'button' }, { tagName: 'DIV', role: 'option' },
      { tagName: 'DIV', isContentEditable: true },
    ] as TargetInfo[]) {
      expect(act({}, t)).toBe('none');
      expect(act({}, t, true)).toBe('none');          // not even on the last step: the review's «+ add note» button, chips...
    }
  });
  it('a field that marks itself as own-Enter (the box that adds a model)', () => {
    expect(act({}, { ...text, own: true })).toBe('none');
  });
  it('lower-case tag names are handled the same', () => { expect(act({}, { tagName: 'textarea' })).toBe('none'); expect(act({}, { tagName: 'button' }, true)).toBe('none'); });
});

describe('chipsNext (wizards: Enter on a chip = Next, Space/click toggles)', () => {
  const chip: TargetInfo = { tagName: 'BUTTON', chip: true };
  const k = (t: TargetInfo, last = false, e: Partial<KeyInfo> = {}) => wizardKeyAction({ ...enter, ...e }, t, last, true);
  it('chip: Enter = Next, or save on the last step', () => { expect(k(chip)).toBe('next'); expect(k(chip, true)).toBe('save'); });
  it('chip held down: swallowed, no advance', () => { expect(k(chip, false, { repeat: true })).toBe('swallow'); });
  it('a chip that keeps its own Enter stays alone', () => { expect(k({ ...chip, own: true })).toBe('none'); });
  it('an ordinary button is still left alone', () => { expect(k({ tagName: 'BUTTON' })).toBe('none'); });
  it('without chipsNext a chip keeps its old behaviour', () => { expect(wizardKeyAction(enter, chip, false)).toBe('none'); });
});
describe('plain textarea (notes of the customer / supplier wizards): Enter = Next / save, Shift+Enter = new line', () => {
  const notes: TargetInfo = { tagName: 'TEXTAREA', plain: true };
  it('Enter saves on the last step, goes Next otherwise', () => { expect(act({}, notes, true)).toBe('save'); expect(act({}, notes, false)).toBe('next'); });
  it('Shift+Enter stays a new line', () => { expect(act({ shiftKey: true }, notes, true)).toBe('none'); });
  it('held-down Enter is swallowed; an ordinary textarea is still left alone', () => { expect(act({ repeat: true }, notes, true)).toBe('swallow'); expect(act({}, { tagName: 'TEXTAREA' }, true)).toBe('none'); });
});
describe('IME composition, modifiers and key repeat', () => {
  it('Enter that confirms IME text is not a Next', () => {
    expect(act({ isComposing: true }, text)).toBe('none');
    expect(act({ keyCode: 229 }, text, true)).toBe('none');
    expect(act({ isComposing: true, ctrlKey: true }, text, true)).toBe('none');
  });
  it('Shift+Enter and Alt+Enter are left alone', () => {
    expect(act({ shiftKey: true }, text)).toBe('none');
    expect(act({ altKey: true }, text, true)).toBe('none');
    expect(act({ ctrlKey: true, shiftKey: true }, text, true)).toBe('none');
  });
  it('a held-down Enter never advances or saves (it is swallowed on a field, ignored on a button)', () => {
    expect(act({ repeat: true }, text)).toBe('swallow');
    expect(act({ repeat: true }, text, true)).toBe('swallow');
    expect(act({ repeat: true }, { tagName: 'TEXTAREA' }, true)).toBe('none');
    expect(act({ repeat: true, ctrlKey: true }, text, true)).toBe('swallow');
  });
});

describe('Ctrl+Enter (old behaviour kept)', () => {
  it('saves on the last step wherever the focus is, including a textarea', () => {
    expect(act({ ctrlKey: true }, text, true)).toBe('save');
    expect(act({ ctrlKey: true }, { tagName: 'TEXTAREA' }, true)).toBe('save');
    expect(act({ metaKey: true }, { tagName: 'BUTTON' }, true)).toBe('save');
    expect(act({ ctrlKey: true }, {}, true)).toBe('save');
  });
  it('is swallowed (never saves) on earlier steps', () => {
    expect(act({ ctrlKey: true }, text, false)).toBe('swallow');
    expect(act({ ctrlKey: true }, { tagName: 'TEXTAREA' }, false)).toBe('swallow');
  });
});

describe('targetInfo', () => {
  it('reads a DOM-like element and tolerates null / non-elements', () => {
    expect(targetInfo(null)).toEqual({});
    expect(targetInfo({} as EventTarget)).toEqual({});
    const el = { tagName: 'INPUT', type: 'text', isContentEditable: false, getAttribute: (n: string) => (n === 'role' ? 'combobox' : null), dataset: { wizardEnter: 'own' } };
    expect(targetInfo(el as unknown as EventTarget)).toEqual({ tagName: 'INPUT', type: 'text', role: 'combobox', isContentEditable: false, chip: false, own: true, plain: false });
    const own2 = (v: string) => targetInfo({ tagName: 'INPUT', type: 'text', value: v, isContentEditable: false, getAttribute: () => null, dataset: { wizardEnter: 'own-if-text' } } as unknown as EventTarget);
    expect(own2('').own).toBe(false); expect(own2('  ').own).toBe(false); expect(own2('x').own).toBe(true);
    expect(targetInfo({ tagName: 'BUTTON', isContentEditable: false, getAttribute: (n: string) => (n === 'aria-pressed' ? 'false' : null), dataset: {} } as unknown as EventTarget).chip).toBe(true);
  });
});

describe('Ctrl+S', () => {
  const ctrlS = { key: 's', code: 'KeyS', ctrlKey: true };
  it('saves on the last step only, like Ctrl+Enter', () => {
    expect(wizardKeyAction(ctrlS, { tagName: 'INPUT', type: 'text' }, true)).toBe('save');
    expect(wizardKeyAction(ctrlS, { tagName: 'INPUT', type: 'text' }, false)).toBe('swallow');
    expect(wizardKeyAction(ctrlS, { tagName: 'TEXTAREA' }, true)).toBe('save');
  });
  it('a held key does not save twice; Shift/Alt+S are not the shortcut; plain S is untouched', () => {
    expect(wizardKeyAction({ ...ctrlS, repeat: true }, {}, true)).toBe('swallow');
    expect(wizardKeyAction({ ...ctrlS, shiftKey: true }, {}, true)).toBe('none');
    expect(wizardKeyAction({ ...ctrlS, altKey: true }, {}, true)).toBe('none');
    expect(wizardKeyAction({ key: 's', code: 'KeyS' }, {}, true)).toBe('none');
  });
});
