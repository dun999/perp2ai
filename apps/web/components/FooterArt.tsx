'use client';

import Image from 'next/image';
import { useEffect, useRef } from 'react';

export function FooterArt() {
  const artwork = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const element = artwork.current;
    if (!element || !('IntersectionObserver' in window)) return;
    if (element.getBoundingClientRect().top < window.innerHeight) return;

    element.dataset.revealed = 'false';
    const observer = new IntersectionObserver(([entry]) => {
      if (!entry.isIntersecting) return;
      element.dataset.revealed = 'true';
      observer.disconnect();
    }, { threshold: 0.15 });

    observer.observe(element);
    return () => {
      observer.disconnect();
      delete element.dataset.revealed;
    };
  }, []);

  return (
    <div className="footer-art" ref={artwork}>
      <Image
        src="/ledger-plates.webp"
        alt=""
        width={2172}
        height={724}
        sizes="(min-width: 1340px) 1240px, calc(100vw - 2 * clamp(16px, 4vw, 52px))"
      />
    </div>
  );
}
