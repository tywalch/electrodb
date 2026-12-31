export type LockStatusHeld = {
  held: true;
  expiresAt: number;
};

export type LockStatusFree = {
  held: false;
};

export type LockStatus = LockStatusHeld | LockStatusFree;

export interface Key {
  // Increases every time the lock is acquired. A lock that expires can be
  // acquired by another process while its previous holder is still working
  // (a long pause, a slow network call), and expiry is judged by each
  // process's own clock. Pass the token to whatever the lock protects and
  // have it reject writes that carry a token older than one it has seen.
  fencingToken: number;
  release: () => Promise<boolean>;
  // pushes the expiration out by `ttl`, if this key still holds the lock
  extend: (ttl?: number) => Promise<boolean>;
  remaining: () => number;
}

export interface Lock {
  acquire: (id: string, ttl?: number) => Promise<Key | null>;
  check: (id: string) => Promise<LockStatus>;
}
