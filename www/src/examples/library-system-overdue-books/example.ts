import { copy } from "./entities";

const today = "2022-07-30";

// a loan is overdue when its due date is before today
const { data, cursor } = await copy.query
  .loans({ memberId: "0000001" })
  .lt({ loanEndDate: today })
  .go();
