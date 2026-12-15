import React, { useId } from 'react';

interface TakoLogoProps {
  className?: string;
}

export const TakoLogo: React.FC<TakoLogoProps> = ({ className = 'w-5 h-5' }) => {
  const maskId = useId();
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 100 100"
      aria-label="Tako"
      className={`select-none shrink-0 ${className}`}
    >
      <defs>
        <mask id={maskId} maskUnits="userSpaceOnUse" x="0" y="0" width="100" height="100">
          <rect width="100" height="100" fill="white" />
          <rect x="35" y="36" width="8" height="15" rx="4" fill="black" />
          <rect x="57" y="36" width="8" height="15" rx="4" fill="black" />
        </mask>
      </defs>
      <g mask={`url(#${maskId})`}>
        <g
          fill="#FF5418"
          stroke="#FF5418"
          strokeWidth="9"
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <path
            fill="none"
            d="M34 49 Q30 65 18 60 L13 55 M66 49 Q70 65 82 60 L87 55 M39 57 Q39 76 25 77 M61 57 Q61 76 75 77 M50 59 V84"
          />
          <circle cx="13" cy="55" r="4.5" />
          <circle cx="87" cy="55" r="4.5" />
          <circle cx="25" cy="77" r="5" />
          <circle cx="75" cy="77" r="5" />
          <circle cx="50" cy="84" r="5" />
        </g>
        <path
          fill="#FF5418"
          fillRule="evenodd"
          d="M50 9 C30 9 18 22 18 39 C18 57 30 67 50 67 C70 67 82 57 82 39 C82 22 70 9 50 9Z"
        />
      </g>
    </svg>
  );
};
