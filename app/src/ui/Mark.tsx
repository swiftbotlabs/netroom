/** The mark: three debts on the left, one payment on the right. */
export function Mark({ size = 26 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 26 26" aria-hidden="true">
      <rect width="26" height="26" rx="6" fill="#12161c" />
      <path d="M4.5 6.5c5.5 0 5.5 6.5 10.5 6.5M4.5 13H15M4.5 19.5c5.5 0 5.5-6.5 10.5-6.5" stroke="#ffcf24" strokeWidth="2.2" strokeLinecap="round" fill="none" />
      <path d="M15 13h6" stroke="#fff" strokeWidth="4" strokeLinecap="round" />
    </svg>
  );
}
