import { describe, expect, it } from 'vitest';
import { signedParts } from '../src/lib/money';

describe('signedParts', () => {
  it('splits the sign from the amount, and gives zero no sign', () => {
    expect(signedParts(22500)).toEqual({ sign: '+', abs: 22500 });
    expect(signedParts(-3000)).toEqual({ sign: '−', abs: 3000 });
    expect(signedParts(0)).toEqual({ sign: '', abs: 0 });
  });
});
