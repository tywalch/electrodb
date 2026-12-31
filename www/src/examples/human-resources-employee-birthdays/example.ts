import { EmployeeApp } from "./service";
import { Employee } from "./entities";

// month and day ("MM-DD"), so the match is not tied to a single year
const startDate = "03-01";
const endDate = "04-01";

// on the service
await EmployeeApp.entities.employees.query
  .coworkers({ office: "gw zoo" })
  .where(
    ({ birthdayMonthDay, anniversary }, { between }) => `
        ${between(anniversary, startDate, endDate)} OR
        ${between(birthdayMonthDay, startDate, endDate)}
    `,
  )
  .go();

// on the entity
await Employee.query
  .coworkers({ office: "gw zoo" })
  .where(
    ({ birthdayMonthDay, anniversary }, { between }) => `
        ${between(anniversary, startDate, endDate)} OR
        ${between(birthdayMonthDay, startDate, endDate)}
    `,
  )
  .go();
