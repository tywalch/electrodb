import { copy } from "./entities";

const { data, cursor } = await copy.query.loans({ memberId: "0000001" }).go();
