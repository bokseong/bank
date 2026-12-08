// The map and the dedicated management page use the same form and payload.
export function createBoothForm(container) {
  container.innerHTML = `<form id="booth-form" hidden><h3>부스 정보</h3><label>부스 ID <input name="id" required pattern="[A-Za-z0-9_\\-]+"></label><div id="admin-fields"><label>장소 <select name="room"></select></label><label><input type="checkbox" name="visible"> 지도에 공개</label></div><label>부스 이름 <input name="name" maxlength="60" required></label><label>카테고리 <select name="category"><option value="">미분류</option></select></label><label>부스 바로가기 링크 (선택)<input type="url" name="shortcutUrl" maxlength="2048" placeholder="https://example.com"></label><label>소개 <textarea name="description" maxlength="500"></textarea></label><label>상품 (한 줄에 상품명 | 가격 | 소개) <textarea name="products" rows="5" placeholder="떡볶이 | 3000 | 매콤한 떡볶이"></textarea></label><label>한 번에 입장·처리하는 팀 수<input type="number" name="batchSize" min="1" step="1" value="1" required aria-describedby="batch-help"></label><p id="batch-help">한 번에 5팀을 받으면 앞에 5팀이 남았을 때 대기 알림을 보냅니다.</p><label><input type="checkbox" name="breakActive"> 휴식 중 (새 예약 중지)</label><label><input type="checkbox" name="acceptIssuedQr"> 휴식·품절 전에 발급한 유효한 QR 결제 받기</label><p id="form-message" role="status" aria-live="polite"></p><button type="submit">저장</button></form>`;
  return container.querySelector('form');
}

export function fillBoothForm(form, b, admin) {
  form.hidden = false;
  form.elements.id.value = b.id || '';
  form.elements.id.readOnly = Boolean(b.id) || !admin;
  form.querySelector('#admin-fields').hidden = !admin;
  form.elements.shortcutUrl.value = b.shortcutUrl || '';
  form.elements.acceptIssuedQr.checked = b.acceptIssuedQr !== false;
  form.elements.batchSize.value = b.batchSize ?? 1;
  form.elements.category.value = b.category || '';
  form.elements.name.value = b.name || ''; form.elements.description.value = b.description || ''; form.elements.products.value = (b.products || []).map(p => `${p.name} | ${p.price} | ${p.description || ''}`).join('\n');
  form.elements.breakActive.checked = !!b.breakActive; form.elements.visible.checked = !!b.visible;
  if (b.roomId && b.floor) form.elements.room.value = `${b.floor}:${(b.floor === 5 && b.roomId === 'math2' ? 'math1' : b.roomId)}`;
  else form.elements.room.selectedIndex = 0;
  form.querySelector('#form-message').textContent = '';
}

export function boothValues(f) {
  const [selectedFloor,roomId] = f.elements.room.value.split(':');
  const products = f.elements.products.value.split('\n').map(s => s.trim()).filter(Boolean).map(line => { const [name,price,description=''] = line.split('|').map(x=>x.trim()); return {name,price:Number(price),description}; });
  return { id:f.elements.id.value, name:f.elements.name.value, category:f.elements.category.value, shortcutUrl:f.elements.shortcutUrl.value.trim(), description:f.elements.description.value, products, acceptIssuedQr:f.elements.acceptIssuedQr.checked, batchSize:f.elements.batchSize.valueAsNumber, breakActive:f.elements.breakActive.checked, floor:Number(selectedFloor), roomId, visible:f.elements.visible.checked };
}
