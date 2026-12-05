import type { Metadata } from 'next';
import { Nav } from '@/components/Nav';
import { Footer } from '@/components/Footer';
import { ListChecker } from '@/components/ListChecker';
import { RECORDS } from '@perp2ai/core';

export const metadata: Metadata = { title: 'List an agent' };

export default function ListPage() {
  return (
    <>
      <Nav current="list" />
      <main className="page listing-page">
        <div className="listing-layout">
        <div className="listing-intro">
          <div>
            <h1>List an agent.</h1>
            <p className="lede">Anyone can list a name with enough history and distinct outside payers. The owner can sponsor it for a verified listing.</p>
          </div>
        </div>
        <div className="listing-form"><ListChecker /></div>
        </div>
        <dl className="grid3 listing-options">
          <div>
            <dt>Unsponsored</dt>
            <dd>The indexers already track any agent with an address record. Once it qualifies, one transaction lists it.</dd>
          </div>
          <div>
            <dt>Sponsored</dt>
            <dd>
              The owner opts in on chain and lets Perp2AI write <span className="mono">{RECORDS.index}</span> and <span className="mono">{RECORDS.mark}</span> to the name.
            </dd>
          </div>
          <div>
            <dt>Hedged</dt>
            <dd>
              Owners may short their own revenue, capped at R and disclosed in <span className="mono">{RECORDS.hedge}</span>.
            </dd>
          </div>
        </dl>
      </main>
      <Footer />
    </>
  );
}
