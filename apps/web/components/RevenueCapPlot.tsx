export function RevenueCapPlot() {
  return (
    <svg viewBox="0 0 420 216" role="img" aria-label="As a position grows from zero to one week of revenue, the illustrative gain from adding a payment rises from zero to the payment amount.">
      <defs>
        <linearGradient id="cap-area" x1="0" y1="0" x2="0" y2="1">
          <stop stopColor="#b565ff" stopOpacity=".20" />
          <stop offset="1" stopColor="#b565ff" stopOpacity=".015" />
        </linearGradient>
      </defs>
      <path d="M20 169 321 41V169Z" fill="url(#cap-area)" />
      <g fill="none" stroke="#8a847d" strokeWidth=".8">
        <path d="M20 26V169H395" />
        <path d="M20 41H321V169" strokeDasharray="2 5" />
      </g>
      <path d="M20 169 321 41" fill="none" stroke="#b565ff" strokeWidth="2" />
      <circle cx="321" cy="41" r="4" fill="#d3fb12" />
      <g fill="#bdb6ad" fontSize="12" fontFamily="inherit">
        <text x="20" y="15">Illustrative gain</text>
        <text x="321" y="25" textAnchor="middle">Payment amount</text>
        <text x="20" y="193">Position size</text>
        <text x="321" y="193" textAnchor="middle">Weekly revenue cap</text>
      </g>
    </svg>
  );
}
