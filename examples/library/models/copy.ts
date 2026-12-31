/* istanbul ignore file */
import { v4 as uuid } from "uuid";
import { faker } from "@faker-js/faker";
import { Entity, CreateEntityItem, EntityItem } from "../../../";
import { table, client } from "../../common";

// the "copy" entity represents a single physical copy of a book. It shares its
// partition key (isbn) with its book, so the "detail" collection returns a
// book, its copies, and its genres in one query.
// A copy is on loan when `loanEndDate` holds its due date, and on the shelf
// when it holds this value. Dates (YYYY-MM-DD) sort before "AVAILABLE".
export const COPY_IS_AVAILABLE = "AVAILABLE";

export const Copy = new Entity(
  {
    model: {
      entity: "copy",
      version: "1",
      service: "library",
    },
    attributes: {
      isbn: {
        type: "string",
        required: true,
      },
      copyId: {
        type: "string",
        required: true,
      },
      memberId: {
        type: "string",
      },
      loanStartDate: {
        type: "string",
        validate: /^\d{4}-\d{2}-\d{2}$/,
      },
      loanEndDate: {
        type: "string",
        default: COPY_IS_AVAILABLE,
        validate: /^(\d{4}-\d{2}-\d{2}|AVAILABLE)$/,
      },
    },
    indexes: {
      copies: {
        collection: ["detail"],
        pk: {
          field: "pk",
          composite: ["isbn"],
        },
        sk: {
          field: "sk",
          composite: ["copyId"],
        },
      },
      loans: {
        collection: ["account"],
        index: "gsi1pk-gsi1sk-index",
        pk: {
          field: "gsi1pk",
          composite: ["memberId"],
        },
        sk: {
          field: "gsi1sk",
          composite: ["loanEndDate"],
        },
      },
      availability: {
        index: "gsi2pk-gsi2sk-index",
        pk: {
          field: "gsi2pk",
          composite: ["isbn"],
        },
        sk: {
          field: "gsi2sk",
          composite: ["loanEndDate"],
        },
      },
    },
  },
  { table, client },
);

export type CreateCopyItem = CreateEntityItem<typeof Copy>;

export type CopyItem = EntityItem<typeof Copy>;

// A copy on the shelf: no `memberId` (which keeps it out of the "loans"
// index), and `loanEndDate` defaults to COPY_IS_AVAILABLE.
export function createMockCopy(
  overrides?: Partial<CreateCopyItem>,
): CreateCopyItem {
  return {
    isbn: uuid(),
    copyId: uuid(),
    ...overrides,
  };
}

export type CreateMockLoanOptions = {
  memberId: string;
};

// The attributes that put a copy on loan to a member
export function createMockLoan(options: CreateMockLoanOptions) {
  const { memberId } = options;
  return {
    memberId,
    loanStartDate: faker.date.recent().toISOString().slice(0, 10),
    loanEndDate: faker.date.soon().toISOString().slice(0, 10),
  };
}
