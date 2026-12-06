import React from 'react';

interface PlayingBarsProps {
  className?: string;
  size?: 'sm' | 'md';
}

export const PlayingBars: React.FC<PlayingBarsProps> = ({ className = '', size = 'sm' }) => {
  const heightClass = size === 'md' ? 'h-4' : 'h-3.5';
  const barWidth = size === 'md' ? 'w-[3px]' : 'w-[2.5px]';

  return (
    <span
      className={`inline-flex items-end gap-[2px] ${heightClass} ${className}`}
      aria-hidden="true"
    >
      <span className={`${barWidth} rounded-full bg-sc-accent sc-eq-bar sc-eq-bar-1`} />
      <span className={`${barWidth} rounded-full bg-sc-accent sc-eq-bar sc-eq-bar-2`} />
      <span className={`${barWidth} rounded-full bg-sc-accent sc-eq-bar sc-eq-bar-3`} />
      <span className={`${barWidth} rounded-full bg-sc-accent sc-eq-bar sc-eq-bar-4`} />
    </span>
  );
};
