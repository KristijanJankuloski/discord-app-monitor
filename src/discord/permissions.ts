// Discord's own "default member permissions" can be changed by server admins, so every command is
// also checked here against the configured guild and role allowlist.
export function isAuthorized(
  input: { guildId: string | null; roleIds: string[] },
  cfg: { guildId: string; allowedRoleIds: string[] },
): boolean {
  if (input.guildId === null || input.guildId !== cfg.guildId) return false;
  return input.roleIds.some((id: string) => cfg.allowedRoleIds.includes(id));
}
