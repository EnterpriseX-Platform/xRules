import type { Metadata } from 'next';
import { Providers } from '@/components/Providers';
import './globals.css';

export const metadata: Metadata = {
  title: 'xRules',
  description: 'Design, manage, and execute business rules with powerful visual tools',
};

// Script to prevent flash of wrong theme
// One look (Carbon g10) until every screen reads colour tokens: a half-dark page was worse than none.
const themeScript = `document.documentElement.setAttribute('data-theme', 'light');`;

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="en" suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: themeScript }} />
      </head>
      <body className="font-sans antialiased">
        <Providers>{children}</Providers>
      </body>
    </html>
  );
}
