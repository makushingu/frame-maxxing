// Tests never write to the user's ~/.framemaxxing (experience, soundtracks): every run gets its own home.
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
process.env.FM_HOME = mkdtempSync(join(tmpdir(), 'fm-home-'));
