import { expect, test, vi } from "vitest";
import { nameParts } from "../../../functions/bank/member-search.js";
import { userSearchConstraints } from "./useUserList";

vi.mock("../firestoreClient", () => ({ db: {} }));
vi.mock("./shared", () => ({ isRootUid: () => false }));
vi.mock("firebase/firestore", () => ({ where: (...args) => args }));

test("성, 이름 일부와 전체 이름을 같은 필드로 검색한다", () => {
  const parts = nameParts("남궁민수");
  for (const part of ["남궁", "민수", "민", "궁민", "남궁민수"]) {
    expect(parts).toContain(part);
    expect(userSearchConstraints(part)).toEqual([["nameParts", "array-contains", part]]);
  }
  expect(nameParts("김김")).toEqual(["김", "김김"]);
  expect(userSearchConstraints(" A B ")).toEqual([["nameParts", "array-contains", "ab"]]);
  expect(userSearchConstraints(" ")).toBeNull();
  expect(userSearchConstraints("12")).toEqual([["studentId", ">=", "12"], ["studentId", "<=", "12\uf8ff"]]);
});
