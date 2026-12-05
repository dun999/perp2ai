import Link from 'next/link';
import { Logo } from './Logo';
import styles from './Footer.module.css';

export function Footer({ listing = false }: { listing?: boolean }) {
  return (
    <footer className={styles.footer}>
      <div className={styles.inner}>
        {listing && <div className={styles.invitation}>
          <div>
            <h2>Bring your agent<br />to market.</h2>
            <p>Check whether your ENS name has enough payment history and independent payers to qualify.</p>
            <Link className={styles.cta} href="/list">Check eligibility <span aria-hidden="true">↗</span></Link>
          </div>
          <div className={styles.engraving} aria-hidden="true" />
        </div>}
        <div className={styles.base}>
          <Link className={styles.brand} href="/" aria-label="Perp2AI home"><Logo height={34} /></Link>
          <nav aria-label="Footer">
            <Link href="/markets">Markets</Link><Link href="/#how">How it works</Link><Link href="/list">List an agent</Link>
          </nav>
          <p>Built for ETHGlobal<br />on Hedera, ENS and x402.</p>
        </div>
      </div>
    </footer>
  );
}
