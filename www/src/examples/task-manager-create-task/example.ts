import type { CreateEntityItem } from "electrodb";
import { taskManager } from "./service";
import { task } from "./entities";

type CreateTaskItem = CreateEntityItem<typeof task>;

// `create` only writes when no task with the same name exists in the project,
// so two callers can never silently overwrite one another.
async function createNewTask(item: CreateTaskItem) {
  const { rejected, data } = await taskManager.entities.task
    .create(item)
    .go({ returnOnConditionCheckFailure: true });

  return rejected
    ? { created: false as const }
    : { created: true as const, task: data };
}

const newTask = await createNewTask({
  task: "design-review",
  project: "135-53",
  employee: "tyler.walch",
  description: "Review the new component library designs",
  points: 5,
});
