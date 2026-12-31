import { store } from "./service";

export type FollowRepositoryResult =
  | { following: true; newFollower: boolean }
  | { following: false; reason: "repository-not-found" };

export async function followRepository(
  repoOwner: string,
  repoName: string,
  follower: string,
): Promise<FollowRepositoryResult> {
  const { canceled, data } = await store.transaction
    .write(({ subscriptions, repositories }) => [
      // `create` is rejected if `follower` already follows this repository
      subscriptions
        .create({ repoOwner, repoName, username: follower })
        .commit(),
      // `patch` is rejected if the repository does not exist
      repositories
        .patch({ repoOwner, repoName })
        .add({ followerCount: 1 })
        .commit(),
    ])
    .go();

  if (!canceled) {
    return { following: true, newFollower: true };
  }

  const [, repository] = data;
  if (repository.rejected) {
    return { following: false, reason: "repository-not-found" };
  }

  // the subscription already existed: nothing was written, nothing to undo
  return { following: true, newFollower: false };
}

await followRepository("tywalch", "electrodb", "sparky");
