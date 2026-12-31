import { copy } from "./entities";

// `pages: "all"` follows the cursor until every loan has been read
const count = await copy.query
  .loans({ memberId: "0000001" })
  .go({ pages: "all" })
  .then((loans) => loans.data.length);
