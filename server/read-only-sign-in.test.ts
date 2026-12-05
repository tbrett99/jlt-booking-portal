import { beforeEach, describe, expect, it, vi } from "vitest";
import { MySqlDialect } from "drizzle-orm/mysql-core";
const mocks = vi.hoisted(() => ({
  getDb: vi.fn(),
  update: vi.fn(),
  set: vi.fn(),
  where: vi.fn(),
  insert: vi.fn(),
  remove: vi.fn(),
}));
vi.mock("./db", () => ({ getDb: mocks.getDb }));
import { updateReadOnlyLastSignIn } from "./read-only-sign-in";

beforeEach(() => {
  vi.clearAllMocks();
  mocks.getDb.mockResolvedValue({
    update: mocks.update,
    insert: mocks.insert,
    delete: mocks.remove,
  });
  mocks.update.mockReturnValue({ set: mocks.set });
  mocks.set.mockReturnValue({ where: mocks.where });
  mocks.where.mockResolvedValue(undefined);
});
describe("read-only sign-in audit", () => {
  it("updates only lastSignedIn using the existing numeric identity and OAuth openId fence", async () => {
    const date = new Date(0);
    await updateReadOnlyLastSignIn(7001, "agent_synthetic_readonly", date);
    expect(mocks.set).toHaveBeenCalledWith({ lastSignedIn: date });
    const query = new MySqlDialect().sqlToQuery(mocks.where.mock.calls[0][0]);
    expect(query.params).toEqual([7001, "agent_synthetic_readonly"]);
    expect(mocks.insert).not.toHaveBeenCalled();
    expect(mocks.remove).not.toHaveBeenCalled();
  });
  it("does not create a user or execute any write when the database is unavailable", async () => {
    mocks.getDb.mockResolvedValue(null);
    await updateReadOnlyLastSignIn(
      7001,
      "agent_synthetic_readonly",
      new Date(0)
    );
    expect(mocks.update).not.toHaveBeenCalled();
    expect(mocks.insert).not.toHaveBeenCalled();
  });
});
