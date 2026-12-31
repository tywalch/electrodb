import { book } from "./entities";

// a partial date, like just the year, can be used as a sort key boundary
await book.query
  .releases({ bookTitle: "it" })
  .gte({ releaseDate: "1990" })
  .go();

await book.query
  .releases({ bookTitle: "it" })
  .between({ releaseDate: "1990-01-01" }, { releaseDate: "2019-12-31" })
  .go();
