/**
 * CLO Obsidian Instrument 品牌铭牌：
 * 4px 锐利仪器外框 + 复利折线 + 琥珀金目标节点。
 */
export function BrandMark({ size = 30, className }: { size?: number; className?: string }) {
  return (
    <svg
      className={className ? `clo-mark ${className}` : 'clo-mark'}
      width={size}
      height={size}
      viewBox="0 0 32 32"
      fill="none"
      aria-hidden="true"
      focusable="false"
    >
      <rect x="0.75" y="0.75" width="30.5" height="30.5" rx="4.5" fill="var(--color-panel2)" stroke="var(--color-line)" strokeWidth="1.5" />
      <path d="M7.5 23.5h17" stroke="var(--color-ink-faint)" strokeOpacity="0.4" strokeWidth="1.4" strokeLinecap="square" />
      <path
        d="M8 20.5L13.5 17.5L18.5 14L24 9.5"
        stroke="var(--color-accent)"
        strokeWidth="2.1"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <rect x="21.8" y="7.3" width="4.4" height="4.4" rx="1" fill="var(--color-accent)" />
    </svg>
  )
}
