// Copies the demo media (docs/demo) into public/media for the site. The
// clips are recorded from the example app on a real device; they are not
// committed to the site folder so there is one source of truth.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));

const copy = (fromRel, toRel, label) => {
  const from = path.resolve(here, '..', '..', ...fromRel);
  const to = path.resolve(here, '..', 'public', ...toRel);
  fs.rmSync(to, { recursive: true, force: true });
  fs.mkdirSync(to, { recursive: true });
  if (fs.existsSync(from)) {
    fs.cpSync(from, to, { recursive: true });
    console.log(`${label}: copied ${from} to ${to}`);
  } else {
    console.log(`${label}: ${from} not found, nothing copied`);
  }
};

// The demo clips and stills.
copy(['docs', 'demo'], ['media'], 'media');
// The architecture diagrams the guides embed.
copy(['docs', 'diagrams', 'svg'], ['diagrams'], 'diagrams');
