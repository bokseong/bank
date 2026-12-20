const pattern = /^[0-9]{0,4}$/;

// Reject an oversized paste instead of silently changing a 5-digit ID into another student's ID.
export function StudentIdInput({ value, onChange, ...props }) {
  return <input {...props} inputMode="numeric" pattern="[0-9]{4}" maxLength={4}
    placeholder="숫자 4자리" title="학번은 숫자 4자리로 입력해 주세요." value={value}
    onPaste={event => {
      const {value, selectionStart, selectionEnd} = event.currentTarget;
      const next = value.slice(0, selectionStart) + event.clipboardData.getData("text") + value.slice(selectionEnd);
      if (!pattern.test(next)) event.preventDefault();
    }}
    onChange={event => {
      if (pattern.test(event.target.value)) onChange(event.target.value);
    }} />;
}
