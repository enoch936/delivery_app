export const GROUP_CAPABILITIES = [
  "edit_info",
  "add_members",
  "remove_members",
  "approve_requests",
  "delete_messages",
  "pin_messages",
  "manage_channels",
  "manage_settings",
  "manage_permissions",
  "manage_roles",
  "manage_invites"
] as const;

export const CHANNEL_CAPABILITIES = [
  "edit_channel",
  "boost_channel",
  "delete_messages",
  "pin_messages",
  "manage_admins",
  "send_messages"
] as const;

export type GroupCapability = (typeof GROUP_CAPABILITIES)[number];
export type ChannelCapability = (typeof CHANNEL_CAPABILITIES)[number];
export type Capability = GroupCapability | ChannelCapability;
export type PermissionScope = "group" | "channel";

const GROUP_SET: ReadonlySet<string> = new Set(GROUP_CAPABILITIES);
const CHANNEL_SET: ReadonlySet<string> = new Set(CHANNEL_CAPABILITIES);

export function isCapabilityForScope(scope: PermissionScope, capability: string): capability is Capability {
  return scope === "group" ? GROUP_SET.has(capability) : CHANNEL_SET.has(capability);
}

export function capabilitiesForScope(scope: PermissionScope): readonly Capability[] {
  return scope === "group" ? GROUP_CAPABILITIES : CHANNEL_CAPABILITIES;
}

/**
 * Owner authority is implicit and cannot be delegated away. A delegated manager
 * may only grant or revoke capabilities they themselves hold, and only while
 * holding the scope's management capability. This is the Telegram-style
 * "cannot promote someone above yourself" rule, enforced on the server.
 */
export function canDelegate(
  scope: PermissionScope,
  capability: string,
  actor: Readonly<{ isOwner: boolean; isScopeOwner: boolean; capabilities: ReadonlySet<string> }>
): boolean {
  if (actor.isOwner || (scope === "channel" && actor.isScopeOwner)) return true;
  const managementCapability = scope === "group" ? "manage_permissions" : "manage_admins";
  if (!actor.capabilities.has(managementCapability)) return false;
  return isCapabilityForScope(scope, capability) && actor.capabilities.has(capability);
}

export function canPerform(
  capability: Capability,
  actor: Readonly<{ isOwner: boolean; isScopeOwner: boolean; capabilities: ReadonlySet<string> }>
): boolean {
  if (actor.isOwner || (capabilityIsChannel(capability) && actor.isScopeOwner)) return true;
  return actor.capabilities.has(capability);
}

function capabilityIsChannel(capability: Capability): capability is ChannelCapability {
  return CHANNEL_SET.has(capability);
}
