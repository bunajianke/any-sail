import React from 'react';

export function SailLogo({ size = 24 }: { size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 32 32"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      aria-hidden="true"
    >
      <defs>
        <linearGradient id="anysail-bg" x1="0" y1="0" x2="32" y2="32" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#2563eb" />
          <stop offset="100%" stopColor="#0ea5e9" />
        </linearGradient>
      </defs>
      <rect x="1.5" y="1.5" width="29" height="29" rx="8" fill="url(#anysail-bg)" />
      <path d="M15.8 6.5L24.5 21.3H15.8V6.5Z" fill="#ffffff" />
      <path d="M13.8 10L7.8 21.3H13.8V10Z" fill="#e0f2fe" fillOpacity="0.88" />
      <path d="M7.2 23.2H24.8L22.6 25.4H9.4L7.2 23.2Z" fill="#f0f9ff" />
    </svg>
  );
}
