// Plugin settings + key management.
//
// One format: Aegires v2 (Argon2id master key, 64 MiB, slow; per-message HKDF keys bound to
// (channel, author); AES-128/192/256-GCM presets). The older v1 format (PBKDF2-SHA1 key,
// AES-256-GCM) is no longer read or sent, and any v1 keys left in storage are deleted on start.
// The master key is derived ONCE when you type the password and only the derived key is stored
// (hex); the password itself is never saved. The derived key is still a secret: anyone who can
// read this plugin's storage can read your chats.
import { storage } from "@vendetta/plugin";
import { deriveMasterKey } from "./crypto/kdf2.ts";
import { fromHex, toHex } from "./crypto/hex.ts";
import { AES128, AES256, PRESETS, presetFromIndex, type Preset } from "./crypto/v2.ts";
import { FORCED_CHANNELS } from "./forced.ts";
import { diag } from "./diag.ts";

interface ChannelConfig {
  keyV2?: string; // channel key; falls back to the global key
  enabled?: boolean; // encrypt outgoing messages here? (falls back to encryptByDefault)
}

/** v1 keys and the v1 format switch of older versions: no longer used, so delete them. */
function purgeV1(): void {
  try {
    delete storage.globalKeyHex;
    delete storage.format;
    for (const id of Object.keys(storage.channels ?? {})) delete storage.channels[id]?.keyHex;
  } catch (e) {
    console.log("[aegires-e2ee] could not delete old v1 keys", e);
  }
}

export function initStorage(): void {
  storage.keyV2 ??= "";
  storage.preset ??= AES256.index;
  storage.padme ??= true;
  storage.channels ??= {};
  storage.encryptByDefault ??= false;
  storage.showLock ??= true;
  storage.attachments ??= true;
  storage.debug ??= false;
  purgeV1();
}

/** Shown in front of decrypted messages (if enabled). */
export const LOCK = "🔒 ";

const keyCache = new Map<string, Uint8Array>();

function keyFromHex(hex: string | undefined): Uint8Array | null {
  if (!hex) return null;
  const hit = keyCache.get(hex);
  if (hit) return hit;
  const parsed = fromHex(hex);
  if (parsed && parsed.length === 32) {
    keyCache.set(hex, parsed);
    return parsed;
  }
  return null;
}

function cfg(channelId: string): ChannelConfig | undefined {
  return storage.channels?.[channelId];
}

// ------------------------------------------------------------------ forced (built-in) channels

/** Aegires channels with a built-in key (ForcedKeys.java): always encrypted, v2, AES-128. */
export function isForced(channelId: string | undefined): boolean {
  return !!channelId && Object.prototype.hasOwnProperty.call(FORCED_CHANNELS, channelId);
}

function forcedKey(channelId: string | undefined): Uint8Array | null {
  return channelId && isForced(channelId) ? keyFromHex(FORCED_CHANNELS[channelId].keyHex) : null;
}

// ------------------------------------------------------------------------------- keys

function collect(...ks: Array<Uint8Array | null>): Uint8Array[] {
  const out: Uint8Array[] = [];
  for (const k of ks) if (k && out.indexOf(k) < 0) out.push(k);
  return out;
}

/** Master key we ENCRYPT with: built-in (forced) > channel key > global key. */
export function getSendKeyV2(channelId: string): Uint8Array | null {
  return forcedKey(channelId) ?? keyFromHex(cfg(channelId)?.keyV2) ?? keyFromHex(storage.keyV2);
}

/** Master keys worth trying when DECRYPTING in this channel, most specific first. */
export function getReceiveKeysV2(channelId: string | undefined): Uint8Array[] {
  return collect(forcedKey(channelId), channelId ? keyFromHex(cfg(channelId)?.keyV2) : null, keyFromHex(storage.keyV2));
}

export function hasGlobalKey(): boolean {
  return !!keyFromHex(storage.keyV2);
}

// ------------------------------------------------------------------------ AES preset

export function getPreset(): Preset {
  return presetFromIndex(Number(storage.preset)) ?? AES256;
}

/** v2 preset for OUTGOING messages. Built-in channels are always AES-128 (like Aegires). */
export function getSendPreset(channelId: string): Preset {
  return isForced(channelId) ? AES128 : getPreset();
}

export function setPreset(index: number): void {
  if (presetFromIndex(index)) storage.preset = index;
}

export { PRESETS };

/** True when a key to send with exists for this channel. */
export function canSend(channelId: string): boolean {
  return !!getSendKeyV2(channelId);
}

// ------------------------------------------------------------------------ on / off

/** Should outgoing messages in this channel be encrypted? Built-in channels: always. */
export function isEncryptionOn(channelId: string): boolean {
  if (isForced(channelId)) return true;
  const c = cfg(channelId);
  if (c && typeof c.enabled === "boolean") return c.enabled;
  return !!storage.encryptByDefault;
}

export function setChannelEnabled(channelId: string, enabled: boolean): void {
  storage.channels[channelId] = { ...(storage.channels[channelId] ?? {}), enabled };
}

// ------------------------------------------------------------------------ password -> keys

/** Same limits as the Aegires app, so any password that works there works here. */
export function checkPassword(password: string): string | null {
  if (password.length < 8) return "Use at least 8 characters";
  if (password.length > 256) return "Password too long (max 256)";
  return null;
}

let deriving = false;

export function isDeriving(): boolean {
  return deriving;
}

/** Derives the master key (hex) for a password. Argon2id is the slow part (progress 0..1). */
async function derive(password: string, onProgress?: (fraction: number) => void): Promise<string> {
  const problem = checkPassword(password);
  if (problem) throw new Error(problem);
  if (deriving) throw new Error("A key is already being derived - wait for it to finish");
  deriving = true;
  const t0 = Date.now();
  try {
    const key = toHex(await deriveMasterKey(password, { onProgress }));
    diag.lastKdfMs = Date.now() - t0;
    return key;
  } finally {
    deriving = false;
  }
}

export async function setGlobalPassword(password: string, onProgress?: (fraction: number) => void): Promise<void> {
  storage.keyV2 = await derive(password, onProgress);
}

export function clearGlobalKey(): void {
  storage.keyV2 = "";
}

export async function setChannelPassword(channelId: string, password: string, onProgress?: (fraction: number) => void): Promise<void> {
  const k = await derive(password, onProgress);
  storage.channels[channelId] = { ...(storage.channels[channelId] ?? {}), keyV2: k };
}

export function removeChannelConfig(channelId: string): void {
  delete storage.channels[channelId];
}

export function listChannelConfigs(): Array<{ id: string; hasKey: boolean; enabled: boolean | undefined }> {
  const out: Array<{ id: string; hasKey: boolean; enabled: boolean | undefined }> = [];
  for (const id of Object.keys(storage.channels ?? {})) {
    const c = storage.channels[id] as ChannelConfig;
    out.push({ id, hasKey: !!c?.keyV2, enabled: c?.enabled });
  }
  return out;
}
