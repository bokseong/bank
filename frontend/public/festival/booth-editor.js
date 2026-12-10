// The map and the dedicated management page use the same form and payload.
export function createBoothForm(container) {
  container.innerHTML = `<form id="booth-form" hidden><h3>부스 정보</h3><div class="booth-id-field">
    <div class="booth-id-heading"><label for="booth-id">부스 ID</label>
      <button type="button" class="booth-id-help-button" aria-label="부스 ID 규칙" aria-controls="booth-id-help" aria-expanded="false">?</button>
    </div>
    <input id="booth-id" name="id" required pattern="[A-Za-z0-9_\\-]+">
    <div id="booth-id-help" class="booth-id-help" hidden>
      <p><strong>이 칸에 입력하는 부스 ID</strong>는 첫 글자를 영문 또는 숫자로 시작해 1~80자로 적습니다. 이후에는 영문, 숫자, 하이픈(-), 밑줄(_)을 쓸 수 있습니다. 예시는 <code>class-2-8</code>입니다.</p>
      <p><strong>정산 계정 ID</strong>는 선택한 장소로 자동 생성됩니다. 교실은 <code>booth-층수·건물·학년·반</code> 순서이고, 건물 번호는 본관 1, 후관 2, 복성관 3입니다. 3층 본관 2학년 8반은 <code>booth-3128</code>입니다.</p>
      <p>특수실은 층수와 건물 번호 뒤에 같은 층·건물의 특수실을 세로 지도 위쪽(서쪽)부터 0~9로 번호를 붙입니다. 1층 후관 시청각실은 <code>booth-120</code>입니다.</p>
    </div>
  </div><div id="admin-fields"><label>장소 <select name="room"></select></label><label class="booth-check"><input type="checkbox" name="visible"> 지도에 공개</label></div><label>부스 이름 <input name="name" maxlength="60" required></label><label>카테고리 <select name="category"><option value="">미분류</option></select></label><label>부스 바로가기 링크 (선택)<input type="url" name="shortcutUrl" maxlength="2048" placeholder="https://example.com"></label><label>소개 <textarea name="description" maxlength="500"></textarea></label><fieldset class="booth-catalog"><legend>판매 상품</legend><div data-products></div><button type="button" data-add-product>상품 추가</button></fieldset><label>한 번에 입장·처리하는 팀 수<input type="number" name="batchSize" min="1" step="1" value="1" required aria-describedby="batch-help"></label><p id="batch-help">한 번에 5팀을 받으면 앞에 5팀이 남았을 때 대기 알림을 보냅니다.</p><label class="booth-check"><input type="checkbox" name="breakActive"> 휴식 중 (새 예약 중지)</label><label class="booth-check"><input type="checkbox" name="acceptIssuedQr"> 휴식·품절 전에 발급한 유효한 QR 결제 받기</label><p id="form-message" role="status" aria-live="polite"></p><button type="submit">저장</button></form>`;
  const form = container.querySelector('form');
  const helpButton = form.querySelector('.booth-id-help-button');
  const help = form.querySelector('#booth-id-help');
  helpButton.onclick = () => {
    const show = help.hidden;
    help.hidden = !show;
    helpButton.setAttribute('aria-expanded', String(show));
  };
  form.querySelector('[data-add-product]').onclick = () => {
    const row = appendProduct(form, {});
    row.querySelector('input').focus();
  };
  return form;
}

function appendProduct(form, product) {
  const list = form.querySelector('[data-products]');
  const add = form.querySelector('[data-add-product]');
  const row = document.createElement('div');
  row.className = 'booth-product-row';
  row.innerHTML = `<label>상품명<input name="productName" required maxlength="60"></label>
    <label>가격(원)<input name="productPrice" type="number" inputmode="numeric" required min="0" max="1000000" step="1"></label>
    <label>상품 소개 (선택)<input name="productDescription" maxlength="200"></label>
    <button type="button">상품 삭제</button>`;
  row.querySelector('[name="productName"]').value = product.name ?? '';
  row.querySelector('[name="productPrice"]').value = product.price ?? '';
  row.querySelector('[name="productDescription"]').value = product.description ?? '';
  row.querySelector('button').onclick = () => {
    row.remove();
    add.disabled = false;
    add.focus();
  };
  list.append(row);
  add.disabled = list.children.length >= 30;
  return row;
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
  form.elements.name.value = b.name || ''; form.elements.description.value = b.description || '';
  form.querySelector('[data-products]').replaceChildren();
  form.querySelector('[data-add-product]').disabled = false;
  for (const product of b.products || []) appendProduct(form, product);
  form.elements.breakActive.checked = !!b.breakActive; form.elements.visible.checked = !!b.visible;
  if (b.roomId && b.floor) form.elements.room.value = `${b.floor}:${(b.floor === 5 && b.roomId === 'math2' ? 'math1' : b.roomId)}`;
  else form.elements.room.selectedIndex = 0;
  form.querySelector('#form-message').textContent = '';
}

export function boothValues(f) {
  const [selectedFloor,roomId] = f.elements.room.value.split(':');
  const products = Array.from(f.querySelectorAll('.booth-product-row'), row => ({
    name: row.querySelector('[name="productName"]').value.trim(),
    price: row.querySelector('[name="productPrice"]').valueAsNumber,
    description: row.querySelector('[name="productDescription"]').value.trim(),
  }));
  return { id:f.elements.id.value, name:f.elements.name.value, category:f.elements.category.value, shortcutUrl:f.elements.shortcutUrl.value.trim(), description:f.elements.description.value, products, acceptIssuedQr:f.elements.acceptIssuedQr.checked, batchSize:f.elements.batchSize.valueAsNumber, breakActive:f.elements.breakActive.checked, floor:Number(selectedFloor), roomId, visible:f.elements.visible.checked };
}
