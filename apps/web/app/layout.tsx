import type { Metadata, Viewport } from 'next';
import { Google_Sans_Code, Google_Sans_Flex } from 'next/font/google';
import { WalletProvider } from '@/components/Wallet';
import { publicConfig } from '@/lib/server';
import './globals.css';

// Google Sans Flex is the closest open match to the wordmark's letters; its width axis lets headings run wide like the logo.
const sans = Google_Sans_Flex({ subsets: ['latin'], axes: ['wdth', 'opsz'], variable: '--font-sans', adjustFontFallback: false, fallback: ['system-ui', 'sans-serif'] });
const mono = Google_Sans_Code({ subsets: ['latin'], variable: '--font-mono', adjustFontFallback: false, fallback: ['ui-monospace', 'monospace'] });

export const metadata: Metadata = {
  title: { default: 'Perp2AI', template: '%s · Perp2AI' },
  description: "Turn any AI agent's revenue into a perpetual market. Settled on Hedera, found through ENS, quoted over x402.",
};

export const viewport: Viewport = { themeColor: '#000000', width: 'device-width', initialScale: 1 };

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={`${sans.variable} ${mono.variable}`}>
      <body>
        <WalletProvider cfg={publicConfig()}>{children}</WalletProvider>
      </body>
    </html>
  );
}
