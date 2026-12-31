import { Service } from "electrodb";
import { author, book, copy, genre, member } from "./entities";

export const library = new Service({
  author,
  book,
  copy,
  genre,
  member,
});
