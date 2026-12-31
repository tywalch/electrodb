import { AccountService } from "./service";

export type CreateEmployeeOptions = {
  organizationId: string;
  teamId: string;
  employeeId: string;
  name: string;
};

export function createEmployee(options: CreateEmployeeOptions) {
  const { organizationId, employeeId, name, teamId } = options;

  return AccountService.transaction
    .write(({ Employee, OrganizationItemCounter, GlobalCounter, TeamCounter }) => [
      // the team is stored on the employee so that removal can verify it
      Employee.create({ organizationId, employeeId, name, teamId }).commit(),

      GlobalCounter.upsert({}).add({ count: 1 }).commit(),
      TeamCounter.upsert({ organizationId, teamId }).add({ count: 1 }).commit(),
      OrganizationItemCounter.upsert({ organizationId, kind: "employee" })
        .add({ count: 1 })
        .commit(),
    ])
    .go();
}

export type RemoveEmployeeOptions = {
  organizationId: string;
  teamId: string;
  employeeId: string;
};

export function removeEmployee(options: RemoveEmployeeOptions) {
  const { organizationId, employeeId, teamId } = options;

  return AccountService.transaction
    .write(({ Employee, OrganizationItemCounter, GlobalCounter, TeamCounter }) => [
      // Only remove the employee if they belong to the team being
      // decremented, otherwise the team's counter would drift.
      Employee.remove({ organizationId, employeeId })
        .where((attr, op) => op.eq(attr.teamId, teamId))
        .commit(),
      // Decrements use `patch` (the counter must already exist) and never
      // take a count below zero. If any condition fails, nothing is written.
      GlobalCounter.patch({})
        .subtract({ count: 1 })
        .where((attr, op) => op.gt(attr.count, 0))
        .commit(),
      TeamCounter.patch({ organizationId, teamId })
        .subtract({ count: 1 })
        .where((attr, op) => op.gt(attr.count, 0))
        .commit(),
      OrganizationItemCounter.patch({ organizationId, kind: "employee" })
        .subtract({ count: 1 })
        .where((attr, op) => op.gt(attr.count, 0))
        .commit(),
    ])
    .go();
}

await createEmployee({
  organizationId: "acme-corp",
  teamId: "engineering",
  employeeId: "emp-001",
  name: "Jane Smith",
});
