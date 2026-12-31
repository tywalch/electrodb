/* istanbul ignore file */
import moment from "moment";
import { v4 as uuid } from "uuid";
import { faker } from "@faker-js/faker";
import {
  Entity,
  CreateEntityItem,
  CustomAttributeType,
  EntityItem,
} from "../../../";
import {
  NotYetViewed,
  TicketTypes,
  PullRequestTicket,
  StatusTypes,
  toStatusString,
  toStatusCode,
} from "./types";
import { table, client } from "../../common";

export type PullRequestReviewer = {
  approved: boolean;
  updatedAt: string;
};

export type PullRequestReviews = Record<string, PullRequestReviewer>;

export const PullRequest = new Entity(
  {
    model: {
      entity: "pull-request",
      service: "version-control",
      version: "1",
    },
    attributes: {
      pullRequestNumber: {
        type: "number",
        required: true,
        padding: {
          length: 7,
          char: "0",
        },
      },
      repoName: {
        type: "string",
        required: true,
      },
      repoOwner: {
        type: "string",
        required: true,
      },
      username: {
        type: "string",
        required: true,
      },
      ticketType: {
        type: TicketTypes,
        default: () => PullRequestTicket,
        set: () => PullRequestTicket,
        readOnly: true,
      },
      ticketNumber: {
        type: "number",
        padding: {
          length: 7,
          char: "0",
        },
        readOnly: true,
        watch: ["pullRequestNumber"],
        set: (_, { pullRequestNumber }) => pullRequestNumber,
      },
      status: {
        type: StatusTypes,
        default: "Open",
        set: (val) => toStatusCode(val),
        get: (val) => toStatusString(val),
      },
      reviewers: {
        type: CustomAttributeType<PullRequestReviews>("any"),
      },
      createdAt: {
        type: "string",
        set: () => moment.utc().format(),
        default: () => moment.utc().format(),
        readOnly: true,
      },
      updatedAt: {
        type: "string",
        watch: "*",
        set: () => moment.utc().format(),
        readOnly: true,
      },
    },
    indexes: {
      pullRequest: {
        collection: "PRReview",
        pk: {
          composite: ["repoOwner", "repoName", "pullRequestNumber"],
          field: "pk",
        },
        sk: {
          composite: [],
          field: "sk",
        },
      },
      created: {
        collection: ["owned", "managed"],
        index: "gsi1pk-gsi1sk-index",
        pk: {
          field: "gsi1pk",
          composite: ["username"],
        },
        sk: {
          field: "gsi1sk",
          composite: ["status", "createdAt"],
        },
      },
      enhancements: {
        collection: "activity",
        index: "gsi2pk-gsi2sk-index",
        pk: {
          field: "gsi2pk",
          composite: ["repoOwner", "repoName"],
        },
        sk: {
          field: "gsi2sk",
          composite: ["status", "createdAt"],
        },
      },
      _: {
        collection: "subscribers",
        index: "gsi4pk-gsi4sk-index",
        pk: {
          composite: ["repoOwner", "repoName", "ticketNumber"],
          field: "gsi4pk",
        },
        sk: {
          composite: [],
          field: "gsi4sk",
        },
      },
    },
  },
  { table, client },
);

export const PullRequestComment = new Entity(
  {
    model: {
      entity: "pull-request-comment",
      service: "version-control",
      version: "1",
    },
    attributes: {
      repoName: {
        type: "string",
      },
      username: {
        type: "string",
      },
      repoOwner: {
        type: "string",
      },
      pullRequestNumber: {
        type: "number",
        padding: {
          length: 7,
          char: "0",
        },
      },
      commentId: {
        type: "string",
      },
      replyTo: {
        type: "string",
      },
      body: {
        type: "string",
      },
      replyViewed: {
        type: "string",
        default: NotYetViewed,
        get: (replyViewed) => {
          if (replyViewed !== NotYetViewed) {
            return replyViewed;
          }
        },
        set: (replyViewed) => {
          if (replyViewed === undefined) {
            return NotYetViewed;
          }
          return replyViewed;
        },
      },
      createdAt: {
        type: "string",
        set: () => moment.utc().format(),
        default: () => moment.utc().format(),
        readOnly: true,
      },
      updatedAt: {
        type: "string",
        watch: "*",
        set: () => moment.utc().format(),
        readOnly: true,
      },
    },
    indexes: {
      comments: {
        collection: "PRReview",
        pk: {
          composite: ["repoOwner", "repoName", "pullRequestNumber"],
          field: "pk",
        },
        sk: {
          composite: ["commentId"],
          field: "sk",
        },
      },
      created: {
        collection: "conversations",
        index: "gsi1pk-gsi1sk-index",
        pk: {
          field: "gsi1pk",
          composite: ["username"],
        },
        sk: {
          field: "gsi1sk",
          composite: ["repoOwner", "repoName"],
        },
      },
      replies: {
        collection: "inbox",
        index: "gsi2pk-gsi2sk-index",
        pk: {
          composite: ["replyTo"],
          field: "gsi2pk",
        },
        sk: {
          composite: ["replyViewed", "updatedAt"],
          field: "gsi2sk",
        },
      },
    },
  },
  { table, client },
);

export type CreatePullRequestItem = CreateEntityItem<typeof PullRequest>;

export type PullRequestItem = EntityItem<typeof PullRequest>;

export function createMockPullRequest(
  overrides?: Partial<CreatePullRequestItem>,
): CreatePullRequestItem {
  return {
    pullRequestNumber: faker.number.int({ min: 1, max: 9000 }),
    repoName: `${faker.hacker.verb()}${faker.hacker.noun()}`,
    repoOwner: faker.internet.userName(),
    status: faker.helpers.arrayElement(["Open", "Closed"]),
    ticketType: faker.helpers.arrayElement(["Issue", "PullRequest"]),
    username: faker.internet.userName(),
    reviewers: {
      [faker.internet.userName()]: {
        approved: faker.helpers.arrayElement([true, false]),
        updatedAt: faker.date.recent().toISOString(),
      },
    },
    ...overrides,
  };
}

export type CreatePullRequestCommentItem = CreateEntityItem<
  typeof PullRequestComment
>;

export type PullRequestCommentItem = EntityItem<typeof PullRequestComment>;

export function createMockPullRequestComment(
  overrides?: Partial<CreatePullRequestCommentItem>,
): CreatePullRequestCommentItem {
  return {
    commentId: uuid(),
    replyTo: faker.internet.userName(),
    username: faker.internet.userName(),
    repoOwner: faker.internet.userName(),
    repoName: `${faker.hacker.verb()}${faker.hacker.noun()}`,
    body: faker.lorem.sentences({ min: 1, max: 3 }),
    pullRequestNumber: faker.number.int({ min: 1, max: 9000 }),
    ...overrides,
  };
}
