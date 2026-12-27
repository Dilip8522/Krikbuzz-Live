import type { Metadata, Viewport } from 'next';
import './globals.css';
import { AuthProvider } from '@/lib/auth-context';
import { Navbar } from '@/components/Navbar';
import { ServiceWorkerRegistrar } from '@/components/ServiceWorkerRegistrar';

export const metadata: Metadata = {
  title: 'Krikbuzz Live — Real-Time AI Cricket Match Centre',
  description:
    'Live ball-by-ball cricket scoreboard, lossless reconnect feed, over predictions, moderated fan chat, AI commentary and grounded Ask the Match Q&A.',
  manifest: '/manifest.json',
};

export const viewport: Viewport = {
  themeColor: '#10b981',
  width: 'device-width',
  initialScale: 1,
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className="dark">
      <body className="min-h-screen bg-stadium-950 font-sans text-slate-100">
        <AuthProvider>
          <ServiceWorkerRegistrar />
          <Navbar />
          <main className="mx-auto max-w-7xl px-3 pb-24 pt-4 sm:px-4 md:pb-8">{children}</main>
        </AuthProvider>
      </body>
    </html>
  );
}
