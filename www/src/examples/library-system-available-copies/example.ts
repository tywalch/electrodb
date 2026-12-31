import { copy, COPY_IS_AVAILABLE } from "./entities";

const { data, cursor } = await copy.query
  .availability({
    isbn: "9783453435773",
    loanEndDate: COPY_IS_AVAILABLE,
  })
  .go();
