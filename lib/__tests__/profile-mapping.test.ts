import { describe, expect, it } from "vitest"
import { completionSocialIdempotencyKey, tasksToTodos, todosToTaskData } from "../profile-mapping"
import type { Todo } from "../types"

describe("task mapping roundtrip", () => {
  const todo: Todo = {
    id: 1721900000000,
    text: "Prep slides for standup",
    completed: false,
    xp: 10,
    category: "Work",
    difficulty: "Easy",
    assignedCharacterId: 2,
    recurrence: "none",
    dueDate: "2026-07-15",
    createdAt: "2026-07-14T21:10:00.000Z",
    createdVia: "nudge",
    visibility: "public",
    socialPostId: "post-123",
  }

  it("persists createdVia through TaskData and back", () => {
    const [data] = todosToTaskData([todo])
    expect(data.created_via).toBe("nudge")
    const [back] = tasksToTodos([data])
    expect(back.createdVia).toBe("nudge")
    expect(back.text).toBe(todo.text)
    expect(back.createdAt).toBe(todo.createdAt)
  })

  it("leaves createdVia undefined for organic tasks", () => {
    const [data] = todosToTaskData([{ ...todo, createdVia: undefined }])
    expect(data.created_via).toBeUndefined()
    const [back] = tasksToTodos([data])
    expect(back.createdVia).toBeUndefined()
  })

  it("persists dueDate through TaskData and back", () => {
    const [data] = todosToTaskData([todo])
    expect(data.due_date).toBe("2026-07-15")
    const [back] = tasksToTodos([data])
    expect(back.dueDate).toBe(todo.dueDate)
  })

  it("leaves dueDate undefined for legacy tasks", () => {
    const [data] = todosToTaskData([{ ...todo, dueDate: undefined }])
    expect(data.due_date).toBeUndefined()
    const [back] = tasksToTodos([data])
    expect(back.dueDate).toBeUndefined()
  })

  it("persists task privacy and social post ids", () => {
    const [data] = todosToTaskData([todo])
    expect(data.visibility).toBe("public")
    expect(data.social_post_id).toBe("post-123")

    const [back] = tasksToTodos([data])
    expect(back.visibility).toBe("public")
    expect(back.socialPostId).toBe("post-123")
  })

  it("defaults legacy tasks to private", () => {
    const [back] = tasksToTodos([
      {
        task_id: "legacy-1",
        name: "Keep this private",
        category: "Personal",
        xp_value: 10,
        status: "pending",
        created_at: "2026-07-14T21:10:00.000Z",
      },
    ])

    expect(back.visibility).toBe("private")
    expect(todosToTaskData([{ ...todo, visibility: undefined }])[0].visibility).toBe("private")
  })

  it("keys social posts by recurring completion instance", () => {
    const first = completionSocialIdempotencyKey(
      { id: todo.id, completedAt: "2026-07-14T21:10:00.000Z" },
      "unused",
    )
    const retry = completionSocialIdempotencyKey(
      { id: todo.id, completedAt: "2026-07-14T21:10:00.000Z" },
      "unused-again",
    )
    const nextOccurrence = completionSocialIdempotencyKey(
      { id: todo.id, completedAt: "2026-07-15T21:10:00.000Z" },
      "unused",
    )

    expect(retry).toBe(first)
    expect(nextOccurrence).not.toBe(first)
  })
})
