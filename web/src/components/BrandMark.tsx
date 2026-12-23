export function BrandMark({
  size = 28,
  variant = 'solid',
}: {
  size?: number;
  variant?: 'solid' | 'subtle';
}) {
  const bg = variant === 'solid' ? 'var(--accent)' : 'var(--accent-soft)';
  const stroke = variant === 'solid' ? '#ffffff' : 'var(--accent)';
  const endNode = variant === 'solid' ? '#c2d4ff' : 'var(--accent)';

  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 64 64"
      fill="none"
      aria-hidden="true"
      style={{ display: 'block', flexShrink: 0 }}
    >
      <rect width="64" height="64" rx="18" fill={bg} />
      <path
        d="M17 44C22.5 44 25.5 20 34.5 20C39.5 20 42.5 29.5 47 29.5"
        stroke={stroke}
        strokeWidth="5.2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <circle cx="17" cy="44" r="5.2" fill={stroke} />
      <circle cx="47" cy="29.5" r="5.2" fill={endNode} />
    </svg>
  );
}
