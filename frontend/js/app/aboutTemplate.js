import about from "../../about.html?raw";

// Only the checked-in templates are inserted. No account or URL input is HTML.
export function template(id) {
  const html = about.split('<template id="' + id + '-content">')[1]?.split('</template>')[0];
  if (!html?.trim()) throw new Error("안내문을 불러오지 못했습니다.");
  return html;
}
