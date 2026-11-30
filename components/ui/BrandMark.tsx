import type { SVGProps } from 'react';

export function BrandMark({ className = 'h-7 w-7', ...props }: SVGProps<SVGSVGElement>) {
  return (
    <svg
      viewBox="0 0 32 32"
      fill="none"
      aria-hidden="true"
      className={className}
      {...props}
    >
      {/* Outer compass / rhythm ring adapts to light & night ink */}
      <circle cx="16" cy="16" r="13.5" stroke="currentColor" strokeWidth="2.2" />
      <path
        d="M16 2.5V6.5M16 25.5V29.5M2.5 16H6.5M25.5 16H29.5"
        stroke="currentColor"
        strokeWidth="2.2"
        strokeLinecap="round"
      />
      <circle cx="16" cy="16" r="6.2" stroke="var(--accent-primary)" strokeWidth="2.2" />
      <circle cx="16" cy="16" r="2.3" fill="var(--accent-map)" />
    </svg>
  );
}
