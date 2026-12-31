/* istanbul ignore file */
import { faker } from "@faker-js/faker";
import {
  createMockAuthor,
  createMockMember,
  createMockBook,
  createMockCopy,
  createMockLoan,
  createMockGenre,
  Genre,
  Member,
  Author,
  Book,
  Copy,
  BookItem,
  CopyItem,
  MemberItem,
  GenreItem,
  AuthorItem,
} from "./models";
import {
  initializeTable,
  createItems,
  uniqueItems,
  dynamodb,
  tableDefinition,
} from "../common";

/**
 * ATTENTION READ FIRST:
 * It is recommended that you use the dynamodb-local docker image for this example. For more information on how to
 * download visit: https://hub.docker.com/r/amazon/dynamodb-local
 *
 * If you intend on running this example against your own aws account, modify the config in the
 * file `/examples/common/client.ts` to match your account. This includes *removing* the `endpoint` property
 * which is used when connecting to the local docker dynamo instance described above.
 **/

function createMockData() {
  const members = createItems(20, () => createMockMember());

  const authors = createItems(20, () => createMockAuthor());

  const books = authors.flatMap((author) => {
    const { authorLastName, authorFirstName } = author;
    const bookCount = faker.number.int({ min: 2, max: 22 });
    return createItems(bookCount, () => {
      return createMockBook({ authorFirstName, authorLastName });
    });
  });

  // the library owns a few copies of each book, some of which are on loan
  const copies = books.flatMap((book) => {
    const { isbn } = book;
    const copyCount = faker.number.int({ min: 1, max: 4 });
    return createItems(copyCount, () => {
      const isOnLoan = faker.datatype.boolean();
      const { memberId } = faker.helpers.arrayElement(members);
      return createMockCopy({
        isbn,
        ...(isOnLoan ? createMockLoan({ memberId }) : {}),
      });
    });
  });

  const genres = books.flatMap((book) => {
    const { authorLastName, authorFirstName, bookTitle, isbn } = book;

    const author = authors.find((author) => {
      return (
        author.authorLastName === authorLastName &&
        author.authorFirstName === authorFirstName
      );
    });

    const genreCount = faker.number.int({ min: 1, max: 2 });

    const genres = createItems(genreCount, () => {
      return createMockGenre({
        isbn,
        bookTitle,
        authorLastName,
        authorFirstName,
      });
    });

    const uniqueGenres = uniqueItems(genres, "isbn", "genre", "subgenre");

    if (author) {
      // an author's genres accumulate across all of their books
      author.genres = uniqueItems([
        ...(author.genres ?? []),
        ...uniqueGenres.map((items) => items.genre),
      ]);
    }

    return uniqueGenres;
  });

  return {
    members,
    authors,
    books,
    copies,
    genres,
  };
}

type LoadTableOptions = {
  books: BookItem[];
  copies: CopyItem[];
  authors: AuthorItem[];
  members: MemberItem[];
  genres: GenreItem[];
};

async function loadTable(options: LoadTableOptions) {
  const { books, copies, genres, members, authors } = options;
  await Genre.put(genres).go({ concurrent: 3 });
  await Member.put(members).go({ concurrent: 3 });
  await Author.put(authors).go({ concurrent: 3 });
  await Book.put(books).go({ concurrent: 3 });
  await Copy.put(copies).go({ concurrent: 3 });
}

async function main() {
  await initializeTable({
    definition: tableDefinition,
    dropOnExists: false,
    dynamodb,
  });
  const data = createMockData();
  await loadTable(data);
}

main().catch(console.error);
