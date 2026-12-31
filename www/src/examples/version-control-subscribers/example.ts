import { store } from "./service";
import { NoTicketNumber } from "./types";

export async function getSubscribed(
  repoOwner: string,
  repoName: string,
  ticketNumber: number = NoTicketNumber,
) {
  return store.collections
    .subscribers({ repoOwner, repoName, ticketNumber })
    .go();
}

await getSubscribed("tywalch", "electrodb");
