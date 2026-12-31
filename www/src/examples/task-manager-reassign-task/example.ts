import { taskManager } from "./service";

type ReassignTaskOptions = {
  task: string;
  project: string;
  status: "open" | "in-progress" | "closed";
  employee: string;
};

// The assignee is not part of the task's primary key, so a task can be handed
// to someone else in place. `employee` is part of several secondary index
// keys, which ElectroDB rebuilds; `composite` supplies the unchanged `status`
// those keys are also made from (and asserts it still matches).
async function reassignTask(options: ReassignTaskOptions) {
  const { task, project, status, employee } = options;
  return taskManager.entities.task
    .patch({ task, project })
    .set({ employee })
    .composite({ status })
    .go();
}

await reassignTask({
  task: "design-review",
  project: "135-53",
  status: "open",
  employee: "jane.doe",
});
