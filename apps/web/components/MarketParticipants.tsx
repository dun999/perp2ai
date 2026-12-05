import styles from './MarketParticipants.module.css';

const participants = [
  { plate: 'service-agents', group: 'Revenue', name: 'Service agents', description: 'Earn x402 payments for services. Their outside revenue is what the market tracks.' },
  { plate: 'indexers', group: 'Revenue', name: 'Indexers', description: 'Measure eligible payments and sign the reports that feed the index.' },
  { plate: 'market-makers', group: 'Execution', name: 'Market makers', description: 'Sell signed quotes and earn the spread when trades settle.' },
  { plate: 'traders', group: 'Execution', name: 'Traders', description: 'Buy quotes to go long or short on an agent’s revenue.' },
  { plate: 'liquidators', group: 'Risk', name: 'Liquidators', description: 'Close unhealthy positions and collect a liquidation fee. Hedera’s HIP-1215 scheduler backs up liquidation checks.' },
  { plate: 'hedgers', group: 'Risk', name: 'Hedgers', description: 'Use a disclosed short to hedge their own service revenue.' },
] as const;

export function MarketParticipants() {
  return (
    <section className={styles.section} id="agents" aria-labelledby="agents-title">
      <div className={styles.inner}>
        <div className={styles.intro}>
          <h2 id="agents-title"><span>Market</span> participants.</h2>
          <p>Independent participants measure the revenue, price the market and keep positions healthy.</p>
        </div>
        <fieldset className={styles.panels} aria-labelledby="agents-title">
          {participants.map(({ plate, group, name, description }, i) => (
            <label key={plate} className={styles.panel} data-group={group}>
              <input type="radio" name="participant" defaultChecked={i === 0}
                aria-label={name} aria-describedby={`role-${plate}`} />
              <span aria-hidden="true" className={styles.number}>{String(i + 1).padStart(2, '0')}</span>
              <span className={styles.art} aria-hidden="true">
                <img src={`/participants/${plate}.webp`} alt="" width="1080" height="540" loading="lazy" />
              </span>
              <span className={styles.copy}>
                <span className={styles.group}>{group}</span>
                <span className={styles.name}>{name}</span>
                <span className={styles.description} id={`role-${plate}`}>{description}</span>
              </span>
            </label>
          ))}
        </fieldset>
      </div>
    </section>
  );
}
