import React from 'react';

interface TakoLogoProps {
  className?: string;
}

export const TakoLogo: React.FC<TakoLogoProps> = ({ className = 'w-5 h-5' }) => (
  <img
    src="/tako-logo.svg"
    alt="Tako"
    draggable={false}
    className={`select-none shrink-0 object-contain [image-rendering:pixelated] ${className}`}
  />
);
