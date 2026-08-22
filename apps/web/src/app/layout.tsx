import type { Metadata } from 'next';
import './globals.css';

export const metadata: Metadata = {
  title: 'UfuqAudit — SEO, AEO, GEO & Performance Audit',
  description:
    'Technical SEO, Answer Engine Optimization, Generative Engine Optimization, performance and security — scored in one number.',
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body className="min-h-screen antialiased">{children}</body>
    </html>
  );
}
