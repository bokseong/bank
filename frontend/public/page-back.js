// 화면 내부에서 먼저 처리한 뒤로가기(예약 조회 등)는 그대로 둔다.
document.addEventListener('click', (event) => {
  const link = event.target.closest?.('a.top-bar-back, a.floating-back');
  if (!link || event.defaultPrevented || event.button !== 0 ||
      event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
  if (window.history.length > 1) {
    event.preventDefault();
    window.history.back();
  }
});
