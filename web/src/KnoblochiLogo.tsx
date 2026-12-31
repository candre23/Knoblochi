import React from 'react';

interface KnoblochiLogoProps {
  size?: number;
}

export const KnoblochiLogo: React.FC<KnoblochiLogoProps> = ({ size = 24 }) => (
  <svg
    xmlns="http://www.w3.org/2000/svg"
    viewBox="0 0 64 64"
    width={size}
    height={size}
    aria-hidden="true"
    style={{ display: 'block', flexShrink: 0 }}
  >
    <defs>
      <linearGradient id="knb-bg" x1="0" y1="0" x2="1" y2="1">
        <stop offset="0%" stopColor="#162033" />
        <stop offset="100%" stopColor="#0b101b" />
      </linearGradient>
      <linearGradient id="knb-camel" x1="0" y1="0" x2="0.8" y2="1">
        <stop offset="0%" stopColor="#f6c177" />
        <stop offset="100%" stopColor="#d98a3c" />
      </linearGradient>
    </defs>
    <rect x="2" y="2" width="60" height="60" rx="14" fill="url(#knb-bg)" stroke="#2b3a55" strokeWidth="2.2" />
    <path
      fill="url(#knb-camel)"
      d="M11.5 34.5
         C10.2 35.8 9.8 39.2 10.6 41.2
         C11.3 41.2 12.1 40.2 12.4 38.4
         L13.6 38.6
         L12.8 51.8
         C12.7 52.8 13.5 53.5 14.5 53.5
         C15.5 53.5 16.2 52.7 16.3 51.6
         L17.4 42.6
         L20.1 42.6
         L19.4 51.8
         C19.3 52.8 20.1 53.5 21.1 53.5
         C22.1 53.5 22.8 52.7 22.9 51.6
         L23.8 41.6
         C27.2 42.4 33.4 42.4 37.2 41.2
         L38.0 51.6
         C38.1 52.7 38.8 53.5 39.8 53.5
         C40.8 53.5 41.6 52.8 41.5 51.8
         L41.0 42.4
         L43.6 42.2
         L44.8 51.6
         C44.9 52.7 45.7 53.5 46.7 53.5
         C47.7 53.5 48.5 52.8 48.4 51.8
         L47.3 39.0
         C49.8 37.0 51.2 34.4 51.8 31.2
         L53.8 24.4
         C55.6 24.0 57.6 23.2 58.2 21.8
         C58.6 20.8 57.8 19.6 56.4 19.4
         L53.5 19.0
         C53.2 17.7 52.2 17.0 51.2 17.2
         C50.4 17.4 49.9 18.2 49.8 19.2
         L47.8 25.4
         C46.8 28.4 45.4 29.6 43.8 29.6
         C42.2 29.6 41.2 26.8 40.0 23.2
         C38.6 19.0 36.6 15.8 34.0 15.8
         C31.2 15.8 29.4 20.0 28.2 23.8
         C27.4 26.2 26.6 26.6 25.8 24.0
         C24.5 19.8 22.8 16.4 20.0 16.4
         C16.8 16.4 14.5 21.2 13.0 27.6
         C12.3 30.6 12.1 33.4 11.5 34.5 Z"
    />
  </svg>
);
