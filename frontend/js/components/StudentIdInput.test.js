import { expect, it, vi } from 'vitest';
import { StudentIdInput } from './StudentIdInput';

it('학번은 숫자 4자리만 허용하고 긴 붙여넣기를 잘라 저장하지 않는다', () => {
  const onChange = vi.fn();
  const {props} = StudentIdInput({value:'', onChange, required:true});
  expect(props.maxLength).toBe(4);
  expect(props.pattern).toBe('[0-9]{4}');
  for (const value of ['10101','12x4']) props.onChange({target:{value}});
  expect(onChange).not.toHaveBeenCalled();
  props.onChange({target:{value:'1101'}});
  expect(onChange).toHaveBeenCalledWith('1101');
  const preventDefault = vi.fn();
  const paste = text => props.onPaste({currentTarget:{value:'1101', selectionStart:0, selectionEnd:4},
    clipboardData:{getData:()=>text},preventDefault});
  paste('10101');
  paste('1101');
  expect(preventDefault).toHaveBeenCalledTimes(1);
});
