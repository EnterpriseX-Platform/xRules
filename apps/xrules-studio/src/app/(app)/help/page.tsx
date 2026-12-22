// Help: docs/user-guide.md, read once while the Studio is built and kept in the page, so the server needs no file later.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Guide } from '@/components/help/Guide';

export const dynamic = 'force-static';

export default function HelpPage() {
  // a build without the file stops here instead of shipping an empty page
  return <Guide text={readFileSync(join(process.cwd(), '../../docs/user-guide.md'), 'utf8')} />;
}
