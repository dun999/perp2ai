/* The Perp2AI wordmark, traced from the brand artwork. It is drawn for dark surfaces. */
export function Logo({ height = 26 }: { height?: number }) {
  return (
    // eslint-disable-next-line @next/next/no-img-element
    <img
      className="logo"
      src="/brand/perp2ai-wordmark.svg"
      alt="Perp2AI"
      width={Math.round((height * 1810) / 429)}
      height={height}
    />
  );
}
