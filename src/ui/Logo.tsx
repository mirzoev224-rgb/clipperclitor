/**
 * ClipperClitor mark: a play/clip tile cut by a scissor slash, 1:1 with src/assets/logo.svg
 * (the same source generates icon.png / icon.ico).
 */
export function Logo({ className = 'logo' }: { className?: string }) {
  return (
    <svg
      className={className}
      width="40"
      height="40"
      viewBox="0 0 64 64"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      aria-hidden="true"
      focusable="false"
    >
      <defs>
        <linearGradient id="cc-logo-tile" x1="8" y1="4" x2="56" y2="60" gradientUnits="userSpaceOnUse">
          <stop stopColor="var(--logo-grad-1)" />
          <stop offset="0.55" stopColor="var(--logo-grad-2)" />
          <stop offset="1" stopColor="var(--logo-grad-3)" />
        </linearGradient>
        <mask id="cc-logo-cut">
          <rect width="64" height="64" fill="white" />
          <path d="M45.5 9.5 L19.5 52" stroke="black" strokeWidth="4.6" strokeLinecap="round" />
          <circle cx="49.5" cy="13.5" r="4.4" fill="none" stroke="black" strokeWidth="3.4" />
        </mask>
      </defs>
      <rect width="64" height="64" rx="19" fill="url(#cc-logo-tile)" />
      <g mask="url(#cc-logo-cut)">
        <path
          d="M21.5 18.2 C21.5 15.2 24.7 13.4 27.3 15 L49.2 29.1 C51.9 30.8 51.9 33.2 49.2 34.9 L27.3 49 C24.7 50.6 21.5 48.8 21.5 45.8 Z"
          fill="var(--logo-ink)"
        />
      </g>
      <circle cx="49.5" cy="13.5" r="4.4" fill="none" stroke="var(--logo-ink)" strokeWidth="3.4" />
    </svg>
  );
}
