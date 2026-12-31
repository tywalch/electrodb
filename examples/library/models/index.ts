/* istanbul ignore file */
import { Author } from "./author";
import { Book } from "./book";
import { Copy } from "./copy";
import { Genre } from "./genre";
import { Member } from "./member";
import { Service } from "../../..";
import { table, client } from "../../common";

export { createMockAuthor, AuthorItem } from "./author";
export { createMockGenre, GenreItem } from "./genre";
export { createMockMember, MemberItem } from "./member";
export { createMockBook, BookItem } from "./book";
export {
  createMockCopy,
  createMockLoan,
  COPY_IS_AVAILABLE,
  CopyItem,
} from "./copy";

export const library = new Service(
  {
    author: Author,
    book: Book,
    copy: Copy,
    genre: Genre,
    member: Member,
  },
  { table, client },
);

export { Author, Book, Copy, Genre, Member };
