import type { Rubric } from "./types";
import { escalationRubric } from "./escalation";
import { handbackRubric } from "./handback";
import { contextRubric } from "./context";

/** Every flow's rubric. Add new ones here so the structure test and eval runner pick them up. */
export const rubrics: Rubric[] = [handbackRubric, escalationRubric, contextRubric];

export * from "./types";
export { contextRubric, escalationRubric, handbackRubric };
