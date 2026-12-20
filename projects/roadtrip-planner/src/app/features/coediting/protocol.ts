/** What the app and the server say to each other about a co-edited trip. Used by both. */

export interface Activity {
  /** ISO 8601, by the server's clock. */
  readonly at: string;
  /** What the editor calls themselves; anyone with the invite link can use any name. */
  readonly name: string;
  /** What changed, worked out by the server: "added Moab". */
  readonly text: string;
}

export interface SyncRequest {
  readonly name: string;
  /** Base64 Yjs state vector: what the sender already has. */
  readonly sv: string;
  /** Base64 Yjs update holding what the server may lack. */
  readonly update?: string;
  /** The last answer's, so that nothing is sent back when nothing is new. */
  readonly revision?: number;
}

export interface SyncResponse {
  readonly revision: number;
  readonly sv: string;
  readonly update: string;
  readonly activity: readonly Activity[];
}

export const MAX_EDITOR_NAME = 40;

export function toBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(binary);
}

export function fromBase64(text: string): Uint8Array {
  return Uint8Array.from(atob(text), (character) => character.charCodeAt(0));
}
