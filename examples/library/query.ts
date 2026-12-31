/* istanbul ignore file */
import {
  library,
  Author,
  Book,
  Copy,
  Genre,
  Member,
  COPY_IS_AVAILABLE,
} from "./models";

// get all books by an author's full name, ordered by release date

type GetBooksByAuthorOptions = {
  authorFirstName: string;
  authorLastName: string;
  cursor?: string | null;
};

async function getBooksByAuthor(options: GetBooksByAuthorOptions) {
  const { authorFirstName, authorLastName, cursor } = options;
  return Book.query.author({ authorFirstName, authorLastName }).go({ cursor });
}

// get all authors by last name and a partial first name

type GetAuthorsByNameOptions = {
  fullLastName: string;
  partialFirstName?: string;
  cursor?: string | null;
};

async function getAuthorsByName(options: GetAuthorsByNameOptions) {
  const { fullLastName, partialFirstName, cursor } = options;
  return Author.query
    .writer({ authorLastName: fullLastName })
    .begins({ authorFirstName: partialFirstName })
    .go({ cursor });
}

// get all authors by the full name of the writer

type GetAuthorsByFullNameOptions = {
  authorFirstName: string;
  authorLastName: string;
  cursor?: string | null;
};

async function getAuthorsByFullName(options: GetAuthorsByFullNameOptions) {
  const { authorLastName, authorFirstName, cursor } = options;
  return Author.query
    .writer({
      authorLastName,
      authorFirstName,
    })
    .go({ cursor });
}

// get author details, books, and genres
// retrieves author details, books, and genres by author full name
// you can then create your own structure using all the returned records

type GetAuthorsBodyOfWorkOptions = {
  authorFirstName: string;
  authorLastName: string;
  cursor?: string | null;
};

async function getAuthorsBodyOfWork(options: GetAuthorsBodyOfWorkOptions) {
  const { authorLastName, authorFirstName, cursor } = options;
  const bodyOfWork = await library.collections
    .works({ authorLastName, authorFirstName })
    .go({ cursor });

  const [writer] = bodyOfWork.data.author;
  const books = bodyOfWork.data.book;
  const genres = bodyOfWork.data.genre;

  return {
    data: {
      writer,
      books,
      genres,
    },
    cursor: bodyOfWork.cursor,
  };
}

// get all copies of a book by isbn

async function getCopiesByIsbn(isbn: string) {
  return Copy.query.copies({ isbn }).go();
}

// get all the copies on loan to a specific member

async function getCopiesOnLoan(memberId: string) {
  return Copy.query.loans({ memberId }).go();
}

// get all overdue copies by memberId
// a loan is overdue when its due date is before today

async function getOverdueCopies(memberId: string) {
  const today = new Date().toISOString().slice(0, 10);
  return Copy.query.loans({ memberId }).lt({ loanEndDate: today }).go();
}

// get number of copies checked out by a member
// `pages: "all"` follows the cursor until every loan has been read

async function getCheckedOutCount(memberId: string) {
  const loaned = await Copy.query.loans({ memberId }).go({ pages: "all" });
  return loaned.data.length;
}

// get member information and their checked out copies

async function getAccountInfo(memberId: string) {
  const account = await library.collections.account({ memberId }).go();
  const [member] = account.data.member;
  const copies = account.data.copy;
  return {
    member,
    copies,
  };
}

// get all copies of a book that are available to be checked out
// our loanEndDate property either holds the date the copy is due or the text 'AVAILABLE'

async function getAvailableCopies(isbn: string) {
  return Copy.query
    .availability({
      isbn,
      loanEndDate: COPY_IS_AVAILABLE,
    })
    .go();
}

// get all copies of a book that are NOT available to be checked out
// if a copy is checked out the loanEndDate value will be a date value
// date values have a format: YYYY-MM-DD which will sort _before_ 'AVAILABLE',
// so any copy with a loanEndDate < 'AVAILABLE' will be checked out

async function getLoanedCopies(isbn: string) {
  return Copy.query
    .availability({ isbn })
    .lt({ loanEndDate: COPY_IS_AVAILABLE })
    .go();
}

// get books by title

async function getBooksByTitle(bookTitle: string) {
  return Book.query.releases({ bookTitle }).go();
}

// get books by title and release date
// queries can be provided partially like just the year, the year and month, etc.

async function getEditions(
  bookTitle: string,
  earliestReleaseDate: string,
  latestReleaseDate?: string,
) {
  if (latestReleaseDate) {
    return Book.query
      .releases({ bookTitle })
      .between(
        { releaseDate: earliestReleaseDate },
        { releaseDate: latestReleaseDate },
      )
      .go();
  } else {
    return Book.query
      .releases({ bookTitle })
      .gte({ releaseDate: earliestReleaseDate })
      .go();
  }
}

// get a book, its copies, and its genres by isbn
// or the books and genres that share a title

type GetBookDetailsOptions =
  | {
      isbn: string;
    }
  | {
      bookTitle: string;
    };

async function getBookDetails(options: GetBookDetailsOptions) {
  if ("isbn" in options) {
    return library.collections.detail({ isbn: options.isbn }).go();
  } else {
    return library.collections.titles({ bookTitle: options.bookTitle }).go();
  }
}

// get books within a genre
// each genre record identifies its book (by isbn) and carries the book's title
// and author, so the books in a genre can be listed without further queries

type GetBooksByGenreOptions = {
  genre: string;
  subgenre?: string;
  cursor?: string | null;
};

async function getBooksByGenre(options: GetBooksByGenreOptions) {
  const { genre, subgenre, cursor } = options;
  return Genre.query.categories({ genre, subgenre }).go({ cursor });
}

// get the full book records for an author within a genre
// the genre records supply the keys (isbn) for a single batch get

type GetBooksByAuthorAndGenreOptions = {
  authorFirstName: string;
  authorLastName: string;
  genre: string;
  subgenre?: string;
  cursor?: string | null;
};

async function getBooksByAuthorAndGenre(
  options: GetBooksByAuthorAndGenreOptions,
) {
  const { cursor, genre, authorLastName, authorFirstName, subgenre } = options;
  const bookGenres = await Genre.query
    .author({
      authorFirstName,
      authorLastName,
      genre,
      subgenre,
    })
    .go({ cursor });

  // a book can appear once per subgenre, so only request each book once
  const isbns = Array.from(new Set(bookGenres.data.map(({ isbn }) => isbn)));
  const { data } = await Book.get(isbns.map((isbn) => ({ isbn }))).go();

  return {
    data,
    cursor: bookGenres.cursor,
  };
}

// get member information by memberId

async function getMember(memberId: string) {
  return Member.get({ memberId }).go();
}
