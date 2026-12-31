import type { EntityItem } from "electrodb";
import { issues, pullRequests, repositories, users } from "./entities";
import { store } from "./service";

type OwnedItems = {
  issues: EntityItem<typeof issues>[];
  pullRequests: EntityItem<typeof pullRequests>[];
  repositories: EntityItem<typeof repositories>[];
  users: EntityItem<typeof users>[];
};

type OwnedPage = {
  data: OwnedItems;
  cursor: string | null;
};

export async function getOwnedItems(username: string) {
  const results: OwnedItems = {
    issues: [],
    pullRequests: [],
    repositories: [],
    users: [],
  };

  let cursor: string | null = null;

  do {
    // pass the cursor from the previous page to continue where it left off
    const page: OwnedPage = await store.collections
      .owned({ username })
      .go({ cursor });
    results.issues = results.issues.concat(page.data.issues);
    results.pullRequests = results.pullRequests.concat(page.data.pullRequests);
    results.repositories = results.repositories.concat(page.data.repositories);
    results.users = results.users.concat(page.data.users);
    cursor = page.cursor;
  } while (cursor !== null);

  return results;
}

await getOwnedItems("tywalch");
