import { store } from "./service";
import { NotYetViewed } from "./types";

export async function getUnreadComments(user: string) {
  // `replyViewed` leads the sort key, so unread replies are a single
  // contiguous range within the user's inbox, ordered by `updatedAt`.
  const unread = { replyTo: user, replyViewed: NotYetViewed };

  const [issues, pullRequests] = await Promise.all([
    store.entities.issueComments.query.replies(unread).go(),
    store.entities.pullRequestComments.query.replies(unread).go(),
  ]);

  return {
    issues,
    pullRequests,
  };
}

await getUnreadComments("tywalch");
