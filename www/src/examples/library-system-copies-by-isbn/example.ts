import { copy } from "./entities";

const { data, cursor } = await copy.query
  .copies({ isbn: "9783453435773" })
  .go();
