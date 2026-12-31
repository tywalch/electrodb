import { StoreLocations } from "./entity";

let cityId = "Atlanta1";
let mallId = "EastPointe";
let buildingId = "BuildingA1";
let storeId = "LatteLarrys";
let stores = await StoreLocations.query
  .stores({ cityId, mallId, buildingId, storeId })
  .go();
