export function ZhuotonLogo({ size = 32 }: { size?: number }) {
  return (
    <svg
      viewBox="120 120 302 272"
      xmlns="http://www.w3.org/2000/svg"
      width={size}
      height={size}
    >
      <g transform="translate(256,256)">
        <circle cx="88" cy="0" r="58" fill="#8A9A86" />
        <circle cx="0" cy="0" r="116" fill="#3D443B" />
        <circle cx="0" cy="0" r="86" fill="#2B302A" />
        <circle cx="0" cy="0" r="72" fill="#C87A65" />
        <circle cx="0" cy="0" r="44" fill="none" stroke="#E6E2DA" strokeWidth="7" opacity="0.35" />
      </g>
    </svg>
  );
}