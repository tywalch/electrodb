/* istanbul ignore file */
import { v4 as uuid } from "uuid";
import { faker } from "@faker-js/faker";
import { Entity, CreateEntityItem, EntityItem } from "../../../";
import { table, client } from "../../common";

// the "book" entity holds the details of a published work, identified by its
// isbn. There is one book item per work, no matter how many copies the library
// owns (see the "copy" entity).
export const Book = new Entity(
  {
    model: {
      entity: "book",
      version: "1",
      service: "library",
    },
    attributes: {
      isbn: {
        type: "string",
        required: true,
      },
      bookTitle: {
        type: "string",
        required: true,
      },
      description: {
        type: "string",
        required: true,
      },
      publisher: {
        type: "string",
        required: true,
      },
      releaseDate: {
        type: "string",
        required: true,
        validate: /^\d{4}-\d{2}-\d{2}$/,
      },
      authorFirstName: {
        type: "string",
        required: true,
      },
      authorLastName: {
        type: "string",
        required: true,
      },
    },
    indexes: {
      book: {
        collection: ["detail"],
        pk: {
          field: "pk",
          composite: ["isbn"],
        },
        sk: {
          field: "sk",
          composite: [],
        },
      },
      author: {
        collection: ["works"],
        index: "gsi2pk-gsi2sk-index",
        pk: {
          field: "gsi2pk",
          composite: ["authorLastName", "authorFirstName"],
        },
        sk: {
          field: "gsi2sk",
          composite: ["releaseDate"],
        },
      },
      releases: {
        collection: ["titles"],
        index: "gsi3pk-gsi3sk-index",
        pk: {
          field: "gsi3pk",
          composite: ["bookTitle"],
        },
        sk: {
          field: "gsi3sk",
          composite: ["releaseDate"],
        },
      },
    },
  },
  { table, client },
);

export type CreateBookItem = CreateEntityItem<typeof Book>;

export type BookItem = EntityItem<typeof Book>;

export function createMockBook(
  overrides?: Partial<CreateBookItem>,
): CreateBookItem {
  return {
    bookTitle: faker.music.songName(),
    isbn: uuid(), // really? no isbn in fakerjs?
    description: faker.lorem.paragraph(),
    publisher: faker.company.name(),
    releaseDate: faker.date.past().toISOString().slice(0, 10),
    authorLastName: faker.person.lastName(),
    authorFirstName: faker.person.firstName(),
    ...overrides,
  };
}
