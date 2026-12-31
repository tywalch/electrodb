import { DocumentClient } from "../..";
import { LockItem, LockManager, createLockManager } from "./LockManager";
import { Key, Lock, LockStatus } from "./types";

type GetTimeToExpirationOptions = {
  expiresAt: number;
};

function getTimeToExpiration(options: GetTimeToExpirationOptions) {
  const { expiresAt } = options;

  // clamp to zero for simplicity
  return Math.max(expiresAt - Date.now(), 0);
}

export type GetKeyOptions = {
  defaultTtl: number;
  lockManager: LockManager;
  acquiredLock: LockItem;
};

// LockManager depenedency injection makes it much easier to test this function
export function getKey(options: GetKeyOptions): Key {
  const { lockManager, acquiredLock, defaultTtl } = options;
  const { keyId, targetId, fencingToken } = acquiredLock;

  // We encapsulate a little bit of state here to save us uncessary calls to the database.
  // Note: the time remaining is judged by this process's clock (see `fencingToken`).
  let released = false;
  let expiresAt = acquiredLock.expiresAt;
  return {
    fencingToken,
    extend: async (ttl: number = defaultTtl) => {
      if (released) {
        return false;
      }
      const extendedTo = await lockManager.extendLockItem({
        keyId,
        targetId,
        ttl,
      });
      if (extendedTo === null) {
        return false;
      }
      expiresAt = extendedTo;
      return true;
    },
    release: async () => {
      if (!released || getTimeToExpiration({ expiresAt }) === 0) {
        released = await lockManager.removeLockItem({ keyId, targetId });
      }
      return released;
    },
    remaining: () => {
      if (released) {
        return 0;
      }
      return getTimeToExpiration({ expiresAt });
    },
  };
}

export type GetLockOptions = {
  defaultTtl: number;
  lockManager: LockManager;
};

// LockManager depenedency injection makes it much easier to test this function
export function getLock(options: GetLockOptions): Lock {
  const { lockManager, defaultTtl } = options;

  return {
    acquire: async (id: string, ttl: number = defaultTtl) => {
      const acquiredLock = await lockManager.createLockItem({
        targetId: id,
        ttl,
      });
      if (!acquiredLock) {
        return null;
      }
      return getKey({ lockManager, acquiredLock, defaultTtl });
    },
    check: async (id: string): Promise<LockStatus> => {
      const item = await lockManager.getLockItem({ targetId: id });
      // a lock is held when it exists and has not yet expired
      const held =
        !!item && getTimeToExpiration({ expiresAt: item.expiresAt }) > 0;

      if (!held) {
        return {
          held: false,
        };
      }

      return {
        held: true,
        expiresAt: item.expiresAt,
      };
    },
  };
}

export type CreateLockOptions = {
  defaultTtl: number;
  table: string;
  client: DocumentClient;
};

// Another shallow function for glueing together the dependencies
export function createLock(options: CreateLockOptions) {
  const { defaultTtl, table, client } = options;
  const lockManager = createLockManager({ client, table });

  return getLock({ lockManager, defaultTtl });
}
