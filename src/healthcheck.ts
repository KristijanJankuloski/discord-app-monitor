import { join } from 'node:path';
import { heartbeatFresh } from './shared/heartbeat.ts';

const dataDir: string = process.env['DATA_DIR'] ?? './data';
process.exit(heartbeatFresh(join(dataDir, 'heartbeat'), 180_000, Date.now()) ? 0 : 1);
