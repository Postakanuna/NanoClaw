/**
 * Tooltip + HintIcon
 *
 * Usage:
 *   <Tooltip text="Explanation here">any content</Tooltip>
 *   <HintIcon text="Explanation here" />
 *
 * position: 'top' (default) | 'bottom' | 'left' | 'right'
 */

import './Tooltip.css';

interface TooltipProps {
  text: string;
  children: React.ReactNode;
  position?: 'top' | 'bottom' | 'left' | 'right';
}

export function Tooltip({ text, children, position = 'top' }: TooltipProps) {
  return (
    <span className={`tt-wrap tt-${position}`}>
      {children}
      <span className="tt-box" role="tooltip">{text}</span>
    </span>
  );
}

export function HintIcon({ text, position }: { text: string; position?: TooltipProps['position'] }) {
  return (
    <Tooltip text={text} position={position}>
      <span className="hint-icon" aria-label={text}>?</span>
    </Tooltip>
  );
}
