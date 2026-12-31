/* istanbul ignore file */
// VersionControl (git) Service
// This example demonstrates more advanced modeling techniques using ElectroDB
import moment from "moment";

import {
  VersionControl,
  IssueIds,
  IssueCommentIds,
  PullRequestIds,
  PullRequestCommentIds,
  Status,
  NoTicketNumber,
  NotYetViewed,
  OwnedItems,
  isIssueCommentIds,
  isPullRequestCommentIds,
} from "./models";

// Get Public Repositories By Username
export async function getPublicRepository(username: string) {
  return VersionControl.entities.repository.query
    .created({
      username,
      isPrivate: false,
    })
    .go();
}

// Get PullRequest and Associated Comments -- newest comments first
export async function reviewPullRequest(options: {
  pr: PullRequestIds;
  cursor?: string;
}) {
  const { pr, cursor } = options;
  return VersionControl.collections
    .PRReview(pr)
    .go({ cursor, params: { ScanIndexForward: false } });
}

// Get Issue and Associated Comments -- newest comments first
export async function reviewIssue(options: {
  issue: IssueIds;
  cursor?: string;
}) {
  const { issue, cursor } = options;
  return VersionControl.collections
    .issueReview(issue)
    .go({ cursor, params: { ScanIndexForward: false } });
}

// Get PullRequests Created By User
export async function getUserPullRequests(options: {
  username: string;
  status?: Status;
  cursor?: string;
}) {
  const { username, status, cursor } = options;
  return VersionControl.entities.pullRequest.query
    .created({ username, status })
    .go({ cursor, params: { ScanIndexForward: false } });
}

// Close pull request -- guards: can only be performed by user who opened PR or the repo owner
export async function closePullRequest(user: string, pr: PullRequestIds) {
  return VersionControl.entities.pullRequest
    .update(pr)
    .set({ status: "Closed" })
    .where(
      ({ username, repoOwner }, { eq }) => `
            ${eq(username, user)} OR ${eq(repoOwner, user)}
        `,
    )
    .go();
}

type OwnedPage = {
  data: OwnedItems;
  cursor: string | null;
};

// Get all user info, repos, pull requests, and issues in one query
export async function getOwnedItems(username: string) {
  const results: OwnedItems = {
    issue: [],
    pullRequest: [],
    repository: [],
    user: [],
  };

  let cursor: string | null = null;

  do {
    // pass the cursor from the previous page to continue where it left off
    const page: OwnedPage = await VersionControl.collections
      .owned({ username })
      .go({ cursor });
    results.issue = results.issue.concat(page.data.issue);
    results.pullRequest = results.pullRequest.concat(page.data.pullRequest);
    results.repository = results.repository.concat(page.data.repository);
    results.user = results.user.concat(page.data.user);
    cursor = page.cursor;
  } while (cursor !== null);

  return results;
}

// Get Subscriptions for a given Repository, PullRequest, or Issue.
export async function getSubscribed(
  repoOwner: string,
  repoName: string,
  ticketNumber: number = NoTicketNumber,
) {
  return VersionControl.collections
    .subscribers({ repoOwner, repoName, ticketNumber })
    .go();
}

// Get unread comment replies
export async function getUnreadComments(user: string) {
  // `replyViewed` leads the sort key, so unread replies are a single
  // contiguous range within the user's inbox, ordered by `updatedAt`.
  const unread = { replyTo: user, replyViewed: NotYetViewed };

  const [issues, pullRequests] = await Promise.all([
    VersionControl.entities.issueComment.query.replies(unread).go(),
    VersionControl.entities.pullRequestComment.query.replies(unread).go(),
  ]);

  return {
    issues,
    pullRequests,
  };
}

// Mark comment reply as read -- guards: can only be done by the user who was being replied to
// Resolves `true` when the reply is marked as read, including when it had
// already been read. Resolves `false` only when the comment is not a reply to
// `user` (or does not exist). Any other failure throws.
export async function readReply(
  user: string,
  comment: IssueCommentIds,
): Promise<boolean>;
export async function readReply(
  user: string,
  comment: PullRequestCommentIds,
): Promise<boolean>;
export async function readReply(user: string, comment: any): Promise<boolean> {
  const replyViewed = moment.utc().format();
  if (isIssueCommentIds(comment)) {
    return await VersionControl.entities.issueComment
      .patch(comment)
      .set({ replyViewed })
      .where(({ replyTo }, { eq }) => eq(replyTo, user))
      .go({ returnOnConditionCheckFailure: true })
      .then(({ rejected }) => !rejected);
  } else if (isPullRequestCommentIds(comment)) {
    return await VersionControl.entities.pullRequestComment
      .patch(comment)
      .set({ replyViewed })
      .where(({ replyTo }, { eq }) => eq(replyTo, user))
      .go({ returnOnConditionCheckFailure: true })
      .then(({ rejected }) => !rejected);
  } else {
    return false;
  }
}

export async function approvePullRequest(
  repoOwner: string,
  repoName: string,
  pullRequestNumber: number,
  username: string,
) {
  return VersionControl.entities.pullRequest
    .patch({ repoOwner, repoName, pullRequestNumber })
    .data(({ reviewers }, { set }) =>
      set(reviewers[username], {
        approved: true,
        updatedAt: moment.utc().format(),
      }),
    )
    .where(({ reviewers }, { exists }) => exists(reviewers[username]))
    .go({ returnOnConditionCheckFailure: true })
    .then(({ rejected }) => !rejected);
}

export type FollowRepositoryResult =
  | { following: true; newFollower: boolean }
  | { following: false; reason: "repository-not-found" };

// Follow a repository. Followers are stored as subscription items (not as a
// set on the repository) so a popular repository cannot outgrow the item size
// limit; the repository only keeps a count.
export async function followRepository(
  repoOwner: string,
  repoName: string,
  follower: string,
): Promise<FollowRepositoryResult> {
  const { canceled, data } = await VersionControl.transaction
    .write(({ subscription, repository }) => [
      // `create` is rejected if `follower` already follows this repository
      subscription.create({ repoOwner, repoName, username: follower }).commit(),
      // `patch` is rejected if the repository does not exist
      repository
        .patch({ repoOwner, repoName })
        .add({ followerCount: 1 })
        .commit(),
    ])
    .go();

  if (!canceled) {
    return { following: true, newFollower: true };
  }

  const [, repositoryResult] = data;
  if (repositoryResult.rejected) {
    return { following: false, reason: "repository-not-found" };
  }

  // the subscription already existed: nothing was written, nothing to undo
  return { following: true, newFollower: false };
}

export type CreateIssueOptions = {
  repoOwner: string;
  repoName: string;
  username: string;
  subject: string;
  body: string;
};

// Create an issue with the next ticket number for its repository. Issues and
// pull requests share one sequence, so a number identifies exactly one ticket.
export async function createIssue(options: CreateIssueOptions) {
  const { repoOwner, repoName } = options;

  // The atomic `add` increments the counter and (with "all_new") returns the
  // new value, so concurrent callers can never receive the same number. `patch`
  // also asserts that the repository exists. If the `create` below fails the
  // number is skipped: a gap in the sequence, but never a duplicate.
  const repository = await VersionControl.entities.repository
    .patch({ repoOwner, repoName })
    .add({ ticketCount: 1 })
    .go({ response: "all_new" });

  return VersionControl.entities.issue
    .create({ ...options, issueNumber: repository.data.ticketCount })
    .go();
}
