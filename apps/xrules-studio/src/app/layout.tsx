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

// The fonts are added after the page, not imported by the style sheet: where the address cannot be reached (a closed
// network) the page would wait for it before showing anything. Until they come, text shows in the system font.
const FONTS = 'https://fonts.googleapis.com/css2?family=Prompt:wght@300;400;500;600;700&family=IBM+Plex+Sans+Thai:wght@300;400;500;600;700&family=IBM+Plex+Sans:wght@300;400;500;600;700&family=IBM+Plex+Mono:wght@400;500&family=IBM+Plex+Serif:wght@400;500&display=swap';
const fontScript = `(function(){var l=document.createElement('link');l.rel='stylesheet';l.href='${FONTS}';document.head.appendChild(l)})()`;

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="en" suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: themeScript }} />
        <link rel="preconnect" href="https://fonts.gstatic.com" crossOrigin="anonymous" />
        <script dangerouslySetInnerHTML={{ __html: fontScript }} />
      </head>
      <body className="font-sans antialiased">
        <Providers>{children}</Providers>
      </body>
    </html>
  );
}
