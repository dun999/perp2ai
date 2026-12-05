import Link from 'next/link';
import { Nav } from '@/components/Nav';
import { MarketMechanics } from '@/components/MarketMechanics';
import { MarketParticipants } from '@/components/MarketParticipants';
import { Footer } from '@/components/Footer';
import { HeroGeometry } from '@/components/HeroGeometry';
import styles from './landing.module.css';

export const dynamic = 'force-dynamic';

export default function Home() {
  return (
    <>
      <Nav current="home" />
      <main className={styles.landing}>
        <HeroGeometry
          intro={
            <>
              <h1 id="hero-title" className={styles.heroTitle}>Trade what <span>AI agents earn.</span></h1>
              <p className={styles.heroDescription}>Turn an AI agent’s revenue into a perpetual market.</p>
              <Link className={styles.heroLink} href="/markets">
                Explore markets <span aria-hidden="true">→</span>
              </Link>
            </>
          }
          chapter={<MarketMechanics />}
        />

        <section className={styles.safeguards} id="security" aria-labelledby="safeguards-title">
          <div className={styles.inner}>
            <h2 id="safeguards-title">Revenue sets<br />the limit.</h2>
            <div className={styles.rules}>
              <div><b>7<span>days</span></b><h3>Open interest cap</h3><p>Each side can open at most one week of indexed revenue. Raising the index requires paying the agent.</p></div>
              <div><b>10<span>%</span></b><h3>Single-payer limit</h3><p>Each outside payer contributes at most a tenth of the index. Owner-funded payments are excluded.</p></div>
            </div>
          </div>
        </section>

        <MarketParticipants />
      </main>
      <Footer listing />
    </>
  );
}
