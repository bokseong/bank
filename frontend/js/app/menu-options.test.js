import { describe, expect, it } from 'vitest';
import { emptyChoices, isSingleFree, lineKey, lineName, linePrice, missingRequired, startsFrom, toggleChoice } from './menu-options.js';
import { normalizeOptionGroups, priceLine } from '../../../functions/bank/booth-products.js';

const tteok = {
  name: '떡볶이', price: 2000, optionGroups: [
    { name: '맵기', multi: false, required: true, options: [{ name: '순한맛', extra: 0 }, { name: '보통맛', extra: 0 }] },
    { name: '토핑 추가', multi: true, required: false, options: [{ name: '치즈', extra: 500 }, { name: '어묵', extra: 300 }] },
  ],
};

describe('메뉴 옵션', () => {
  it('객관식은 하나만, 체크박스는 여러 개 고르고 추가금을 더한다', () => {
    let choices = emptyChoices(tteok);
    expect(missingRequired(tteok, choices)).toEqual(['맵기']);
    choices = toggleChoice(tteok, choices, 0, 0);
    choices = toggleChoice(tteok, choices, 0, 1);
    expect(choices[0]).toEqual([1]);
    choices = toggleChoice(tteok, choices, 1, 1);
    choices = toggleChoice(tteok, choices, 1, 0);
    expect(choices[1]).toEqual([0, 1]);
    expect(linePrice(tteok, choices)).toBe(2800);
    expect(lineName(tteok, choices)).toBe('떡볶이 (보통맛, 치즈, 어묵)');
    expect(lineKey(3, choices)).toBe(lineKey(3, [[1], [1, 0]]));
    expect(startsFrom(tteok)).toBe(true);
  });

  it('화면과 서버가 같은 가격·이름을 계산한다', () => {
    const server = priceLine(tteok, [[1], [1, 0]]);
    expect(server).toMatchObject({ price: 2800, name: '떡볶이 (보통맛, 치즈, 어묵)' });
  });

  it('서버는 필수 미선택, 객관식 여러 개, 없는 항목을 거절한다', () => {
    expect(() => priceLine(tteok, [])).toThrow();
    expect(() => priceLine(tteok, [[0, 1]])).toThrow();
    expect(() => priceLine(tteok, [[0], [5]])).toThrow();
    expect(() => priceLine(tteok, [[0], [0, 0]])).toThrow();
    expect(priceLine({ name: '어묵', price: 1000 }, undefined)).toMatchObject({ price: 1000, name: '어묵' });
  });

  it('옵션 저장 값을 검사한다', () => {
    expect(normalizeOptionGroups([{ name: ' 맵기 ', multi: false, required: true, options: [{ name: '순한맛', extra: 0 }] }]))
      .toEqual([{ name: '맵기', multi: false, required: true, options: [{ name: '순한맛', extra: 0 }] }]);
    expect(() => normalizeOptionGroups([{ name: '토핑', options: [{ name: '치즈', extra: -1 }] }])).toThrow();
    expect(() => normalizeOptionGroups([{ name: '토핑', options: [] }])).toThrow();
  });

  it('옵션 없는 0원 상품은 선택만 한다', () => {
    expect(isSingleFree({ name: '입장권', price: 0 })).toBe(true);
    expect(isSingleFree({ name: '떡볶이', price: 2000 })).toBe(false);
  });
});
