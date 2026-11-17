import { memo } from 'react';
import type { Pose } from './story';

/**
 * «فيكس»: a small boxy repair robot on treads with big binocular eyes (the face does all the acting, like a silent-film character).
 * One SVG; the pose is a data attribute and every move lives in CSS (index.css, `.lm-bot`), so it costs no JS per frame.
 * The sprite faces right; the stage flips it with scaleX(-1).
 */
export const Mascot = memo(function Mascot({ pose, hasPhone, hasBroom }: { pose: Pose; hasPhone: boolean; hasBroom: boolean }) {
  return (
    <svg className="lm-bot" viewBox="0 0 100 110" data-pose={pose} aria-hidden="true">
      <defs>
        <clipPath id="lm-eyeL"><rect x="22" y="14" width="26" height="28" rx="13" /></clipPath>
        <clipPath id="lm-eyeR"><rect x="52" y="14" width="26" height="28" rx="13" /></clipPath>
      </defs>
      <ellipse cx="50" cy="106" rx="32" ry="4" fill="#000" opacity="0.3" />
      <g className="lm-body">
        {/* treads */}
        <rect x="14" y="90" width="28" height="15" rx="7.5" fill="#2a2f5a" />
        <rect x="58" y="90" width="28" height="15" rx="7.5" fill="#2a2f5a" />
        <line className="lm-dash" x1="21" y1="97.5" x2="35" y2="97.5" stroke="#8b93b8" strokeWidth="3" strokeLinecap="round" />
        <line className="lm-dash" x1="65" y1="97.5" x2="79" y2="97.5" stroke="#8b93b8" strokeWidth="3" strokeLinecap="round" />
        {/* torso */}
        <rect x="20" y="50" width="60" height="44" rx="11" fill="#6366f1" />
        <rect x="32" y="60" width="36" height="26" rx="6" fill="#4f46e5" />
        <circle className="lm-led" cx="50" cy="73" r="6" fill="#fbbf24" />
        <path d="M47 76 L53 70 M52.5 69.5 L55 72" stroke="#4f46e5" strokeWidth="1.8" strokeLinecap="round" fill="none" />
        {/* left arm */}
        <g className="lm-armL">
          <line x1="22" y1="62" x2="10" y2="74" stroke="#6366f1" strokeWidth="8" strokeLinecap="round" />
          <circle cx="9" cy="76" r="5" fill="#fbbf24" />
        </g>
        {/* right arm (+ tool, broom) */}
        <g className="lm-armR">
          <line x1="78" y1="62" x2="90" y2="74" stroke="#6366f1" strokeWidth="8" strokeLinecap="round" />
          <circle cx="91" cy="76" r="5" fill="#fbbf24" />
          <g className="lm-tool">
            <line x1="91" y1="76" x2="100" y2="58" stroke="#cbd5e1" strokeWidth="3" strokeLinecap="round" />
            <circle cx="101.5" cy="55" r="4" fill="none" stroke="#cbd5e1" strokeWidth="2.5" />
          </g>
          {hasBroom && (
            <g className="lm-broom">
              <line x1="91" y1="76" x2="99" y2="106" stroke="#b08968" strokeWidth="3" strokeLinecap="round" />
              <path d="M91 100 L108 100 L110 108 L90 108 Z" fill="#d4a017" />
            </g>
          )}
        </g>
        {hasPhone && (
          <g className="lm-phone">
            <rect x="43" y="68" width="14" height="22" rx="3" fill="#161d3f" stroke="#a5b4fc" strokeWidth="1.5" />
            <rect x="46" y="72" width="8" height="14" rx="1.5" fill="#22c55e" />
          </g>
        )}
        {/* neck + head */}
        <rect className="lm-neck" x="46" y="38" width="8" height="14" rx="3" fill="#4f46e5" />
        <g className="lm-head">
          <line x1="50" y1="14" x2="50" y2="6" stroke="#a5b4fc" strokeWidth="2" strokeLinecap="round" />
          <circle cx="50" cy="4" r="3" fill="#fbbf24" />
          <rect x="22" y="14" width="26" height="28" rx="13" fill="#eef0ff" stroke="#2a2f5a" strokeWidth="2" />
          <rect x="52" y="14" width="26" height="28" rx="13" fill="#eef0ff" stroke="#2a2f5a" strokeWidth="2" />
          <g clipPath="url(#lm-eyeL)">
            <g className="lm-pupil"><circle cx="35" cy="29" r="8.5" fill="#1b1f3b" /><circle cx="35" cy="29" r="5.5" fill="none" stroke="#5eead4" strokeWidth="1.4" /><circle cx="32" cy="25.5" r="2.6" fill="#fff" /></g>
            <rect className="lm-lid" x="20" y="12" width="30" height="32" fill="#4f46e5" />
          </g>
          <g clipPath="url(#lm-eyeR)">
            <g className="lm-pupil"><circle cx="65" cy="29" r="8.5" fill="#1b1f3b" /><circle cx="65" cy="29" r="5.5" fill="none" stroke="#5eead4" strokeWidth="1.4" /><circle cx="62" cy="25.5" r="2.6" fill="#fff" /></g>
            <rect className="lm-lid" x="50" y="12" width="30" height="32" fill="#4f46e5" />
          </g>
        </g>
        <rect x="22" y="14" width="26" height="28" rx="13" fill="none" stroke="#2a2f5a" strokeWidth="2" />
        <rect x="52" y="14" width="26" height="28" rx="13" fill="none" stroke="#2a2f5a" strokeWidth="2" />
        <path className="lm-lash" d="M25 31 q10 5 20 0 M55 31 q10 5 20 0" fill="none" stroke="#2a2f5a" strokeWidth="1.6" strokeLinecap="round" />
        {/* effects tied to poses */}
        <g className="lm-spark"><circle cx="106" cy="62" r="2.2" fill="#fbbf24" /><circle cx="111" cy="54" r="1.6" fill="#fde68a" /><circle cx="103" cy="49" r="1.8" fill="#fbbf24" /></g>
        <g className="lm-sweat"><path d="M84 22 q3 5 0 8 q-3 -3 0 -8z" fill="#7dd3fc" /><path d="M14 26 q3 5 0 8 q-3 -3 0 -8z" fill="#7dd3fc" /></g>
        <g className="lm-z" fill="none" stroke="#a5b4fc" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round">
          <polyline className="lm-z1" points="76,16 84,16 76,24 84,24" />
          <polyline className="lm-z2" points="86,6 91,6 86,12 91,12" />
        </g>
      </g>
    </svg>
  );
});
