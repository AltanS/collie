// The local door's default (ADR 0181), in one place: the config loader (bridge/config.ts) and the config
// schema (bridge/config-schema.ts) both read it.

/**
 * Whether the local door is on when `COLLIE_DOOR` is unset. The owner decides the default before the door
 * leaves Edge; `COLLIE_DOOR=on` or `COLLIE_DOOR=off` in the instance's `.env` decides it for one instance,
 * and a restart applies it.
 */
export const DOOR_DEFAULT = true;
