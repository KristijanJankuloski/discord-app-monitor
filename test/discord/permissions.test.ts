import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isAuthorized } from '../../src/discord/permissions.ts';

const CFG = { guildId: '111111111111111111', allowedRoleIds: ['222222222222222222', '333333333333333333'] };

test('authorized when guild matches and one role matches', () => {
  assert.equal(isAuthorized({ guildId: CFG.guildId, roleIds: ['999999999999999999', '333333333333333333'] }, CFG), true);
});

test('denied in another guild', () => {
  assert.equal(isAuthorized({ guildId: '444444444444444444', roleIds: ['222222222222222222'] }, CFG), false);
});

test('denied in a DM (guildId null)', () => {
  assert.equal(isAuthorized({ guildId: null, roleIds: ['222222222222222222'] }, CFG), false);
});

test('denied with no matching role', () => {
  assert.equal(isAuthorized({ guildId: CFG.guildId, roleIds: ['999999999999999999'] }, CFG), false);
  assert.equal(isAuthorized({ guildId: CFG.guildId, roleIds: [] }, CFG), false);
});
