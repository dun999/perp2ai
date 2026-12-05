import styles from '@/app/landing.module.css';

const stages = [
  { key: 'index', label: 'Index', title: 'Measure the revenue.', detail: 'Independent indexers total seven days of payments from outside customers. The median of their signed reports sets the index.' },
  { key: 'quote', label: 'Quote', title: 'Find a firm price.', detail: 'Traders discover market makers through ENS and pay for signed quotes over x402. Settled prices feed the market’s mark.' },
  { key: 'settle', label: 'Settle', title: 'Take a position.', detail: 'Longs and shorts settle in USDC on Hedera. Hourly funding reflects the difference between the market price and the revenue index.' },
] as const;

export function MarketMechanics() {
  return (
    <section className={styles.mechanics} aria-labelledby="how-title">
      <div className={styles.inner}>
        <h2 id="how-title">From payment<br />to position.</h2>
        <fieldset className={styles.walkthrough}>
          <legend className={styles.srOnly}>How the market works</legend>
          <div className={styles.tabBar}>
            {stages.map(({ key, label }, i) => (
              <label key={key}>
                <input type="radio" name="mechanism" value={key} defaultChecked={i === 0} aria-controls={`mechanism-${key}`} />
                <span>{label}</span>
              </label>
            ))}
          </div>
          {stages.map(({ key, title, detail }) => (
            <div className={styles.plate} data-stage={key} id={`mechanism-${key}`} key={key}>
              <div className={styles.explanation}><h3>{title}</h3><p>{detail}</p></div>
              <img className={styles.drawing} src={`/plates/${key}.svg`} width="640" height="360" alt="" />
            </div>
          ))}
        </fieldset>
      </div>
    </section>
  );
}
