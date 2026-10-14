import type { PublicJwk } from './license';

/**
 * Verification key for licenses issued by the owner's offline license tool (ECDSA P-256).
 * It can only CHECK signatures, never create them, so it is safe to ship inside the app.
 * Do NOT regenerate the key in the license tool after distributing the app: every license already issued would stop working.
 */
export const LICENSE_PUBLIC_KEY: PublicJwk = {
  kty: 'EC',
  crv: 'P-256',
  x: 'qr_nWWWbISpNUZ3QNO1syzQp_uYMJNdOt-s8jxdnszE',
  y: 'gSEh774CasDGHn_PmifrmeSfsBZfNE_b3nCyKNbhanQ',
};
