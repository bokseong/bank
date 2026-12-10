import { useEffect, useRef, useState } from 'react';
import { httpsCallable } from 'firebase/functions';
import { base } from '../app/shared';
import { functions } from '../firebase';
import { friendlyError } from '../domain';

export function BoothEditor({boothId, onSaved}) {
  const container = useRef(null);
  const [message, setMessage] = useState('부스 정보를 불러오는 중입니다.');
  const [failed, setFailed] = useState(false);
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    let current = true;
    const host = container.current;
    async function load() {
      setFailed(false);
      setMessage('부스 정보를 불러오는 중입니다.');
      const [{data}, editor] = await Promise.all([
        httpsCallable(functions, 'listManagedFestivalBooths')(),
        import(/* @vite-ignore */ base + 'festival/booth-editor.js?v=20261210-id-rules')
      ]);
      const booth = data.booths.find(item => item.id === boothId);
      if (!current) return;
      if (!booth) throw new Error('이 부스의 관리 권한이 없습니다.');
      let rooms = [];
      if (data.admin) {
        const response = await fetch(base + 'festival/maps/rooms.json');
        if (!response.ok) throw new Error('부스 장소를 불러오지 못했습니다.');
        rooms = await response.json();
      }
      if (!current) return;
      const form = editor.createBoothForm(host);
      form.elements.category.replaceChildren(new Option('미분류',''), ...data.categories.map(name => new Option(name,name)));
      form.elements.room.replaceChildren(...rooms.map(r => new Option(r.floor+'층 '+r.name, r.floor+':'+r.id)));
      editor.fillBoothForm(form,booth,data.admin);
      // This page edits the selected booth. New IDs are registered from the map.
      form.elements.id.readOnly = true;
      setMessage('');
      form.onsubmit = async event => {
        event.preventDefault();
        const button = form.querySelector('[type="submit"]');
        if (button.disabled) return;
        button.disabled = true;
        const status = form.querySelector('#form-message');
        status.textContent = '저장 중입니다…';
        try {
          await httpsCallable(functions,'saveFestivalBooth',{limitedUseAppCheckTokens:true})(editor.boothValues(form));
          if (current) {
            status.textContent = '저장했습니다.';
            onSaved?.();
          }
        } catch (error) {
          if (current) status.textContent = friendlyError(error);
        } finally { if (current) button.disabled = false; }
      };
    }
    load().catch(error => { if (current) {setMessage(friendlyError(error)); setFailed(true);} });
    return () => { current = false; host.replaceChildren(); };
  }, [boothId, revision]);
  return <><div ref={container}/>{message && <p role="status">{message}</p>}
    {failed && <button type="button" onClick={() => setRevision(n => n+1)}>다시 불러오기</button>}</>;
}
