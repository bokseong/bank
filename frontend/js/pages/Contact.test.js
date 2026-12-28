import { expect, it } from "vitest";
import { topics } from "./contactTopics";
import { contactsFor, codeTopics } from "../app/contactRouting";
import { codes } from "../../../functions/bank/bs-codes";

const names = id => contactsFor(id).map(person => person.name);
const linked = id => contactsFor(id).filter(person => person.href).map(person => person.name);

it("배정표 232개 상황과 기타 문의를 구분하고 모든 BS 코드의 담당자를 찾는다", () => {
  const ids = topics.flatMap(topic => topic.issues.map(([id]) => id));
  expect(topics).toHaveLength(10);
  expect(ids).toHaveLength(233);
  expect(new Set(ids).size).toBe(ids.length);
  expect(ids.filter(id => !names(id).length)).toEqual(["07-11"]);
  expect(Object.keys(codeTopics).sort()).toEqual(Object.keys(codes).sort());
  for (const id of Object.values(codeTopics)) expect(ids).toContain(id);
  expect(linked(codeTopics["PAY-51"])).toEqual(["김도영"]);
  expect(linked(codeTopics["SEC-60"])).toEqual(["김도영", "이정우"]);
});

it("공동 담당자는 모두 표시하고 연락 수단이 지정된 사람만 연결한다", () => {
  expect(names("06-16")).toEqual(["학생회", "김도영"]);
  expect(linked("06-16")).toEqual(["김도영"]);
  expect(names("05-09")).toEqual(["이정우", "각 부스 대표"]);
  expect(linked("05-09")).toEqual(["이정우"]);
  expect(linked("other")).toEqual(["김도영", "이정우"]);
  for (const id of ["07-11", "06-14", "07-04", "04-06", "unknown"]) expect(linked(id)).toEqual([]);
});

it("모든 문의 상황과 BS 코드에 대처 방법이 있다", () => {
  const advice = new Map(topics.flatMap(topic => topic.issues.map(([id, , tip]) => [id, tip])));
  for (const tip of advice.values()) expect(tip).toMatch(/\S/);
  for (const [, , tip] of Object.values(codes)) expect(tip).toMatch(/\S/);
  expect(advice.get("03-06")).toContain("다시 송금하지");
  expect(advice.get("04-13")).toContain("재결제하지");
});
