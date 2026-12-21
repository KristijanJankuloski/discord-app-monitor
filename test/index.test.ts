import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startApp } from '../src/index.ts';

test('startApp rejects with a clear error and no secret when the config file is missing', async () => {
  const env = { DISCORD_TOKEN: 'super-secret-token', CONFIG_PATH: join(tmpdir(), 'definitely-missing', 'config.yaml') };
  await assert.rejects(
    () => startApp(env),
    (e: Error) => /config/i.test(e.message) && !e.message.includes('super-secret-token'),
  );
});

test('startApp rejects naming the missing variable when DISCORD_TOKEN is absent', async () => {
  const dir: string = mkdtempSync(join(tmpdir(), 'idx-'));
  writeFileSync(join(dir, 'config.yaml'), 'discord:\n  guildId: "111111111111111111"\n  allowedRoleIds: ["222222222222222222"]\n');
  await assert.rejects(() => startApp({ CONFIG_PATH: join(dir, 'config.yaml') }), /DISCORD_TOKEN/);
});
