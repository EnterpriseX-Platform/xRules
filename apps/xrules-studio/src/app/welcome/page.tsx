import type { Metadata } from 'next';
import { Welcome } from '@/components/welcome/Welcome';

export const metadata: Metadata = { title: 'xRules — decisions your business team can change' };

export default function WelcomePage() {
  return <Welcome />;
}
