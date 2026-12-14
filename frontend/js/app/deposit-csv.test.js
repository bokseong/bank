import {expect,test} from 'vitest';
import {depositCsv} from './deposit-csv';

test('KST, corrections, spreadsheet formula neutralization, no extra fields',()=>{
  const csv=depositCsv([{sender:'hidden-label',reason:' =SUM(2,3)"\n',amount:4900,createdAt:Date.UTC(2026,11,28,16),
    credited:5000,corrected:500,state:'paid',signature:'secret'}]);
  expect(csv.charCodeAt(0)).toBe(0xfeff);
  expect(csv.split('\r\n')).toHaveLength(2);
  expect(csv).toContain('2026-12-29 01:00:00');
  expect(csv).toContain("' =SUM(2,3)");
  expect(csv).toContain('"5000","500","4500"');
  expect(csv).not.toMatch(/secret|hidden-label|입금자/);
});
