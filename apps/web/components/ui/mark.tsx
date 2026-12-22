/** Two squares make the eight-pointed star of old doors and amulets; the keyhole is in the middle. */
export const Mark = ({ className }: { className?: string }) => (
  <svg viewBox="0 0 32 32" className={className} aria-hidden="true">
    <g fill="currentColor">
      <rect x="6" y="6" width="20" height="20" rx="2" />
      <rect x="6" y="6" width="20" height="20" rx="2" transform="rotate(45 16 16)" />
    </g>
    <path d="M16 10.6a3.4 3.4 0 0 1 1.7 6.35l.9 4.45h-5.2l.9-4.45A3.4 3.4 0 0 1 16 10.6Z" fill="var(--brand)" />
  </svg>
);
