// A native modal makes the entire document inert, including fixed navigation
// and any dialog underneath it. Each request releases only its own lock.
const pending = new Map();
let modal;
function createModal() {
  const dialog = document.createElement('dialog');
  dialog.className = 'bank-progress';
  dialog.setAttribute('aria-labelledby', 'bank-progress-label');
  dialog.setAttribute('closedby', 'none');
  dialog.addEventListener('cancel', event => event.preventDefault());
  dialog.addEventListener('keydown', event => event.stopPropagation());
  dialog.innerHTML = `
    <style>
      html:has(dialog.bank-progress[open]) {overflow:hidden;overscroll-behavior:none}
      dialog.bank-progress[open] {
        --progress-blue:#185bd5;--progress-track:#dce9ff;--progress-text:#172e52;--progress-bg:#fff;
        box-sizing:border-box;display:grid;justify-items:center;gap:12px;
        position:fixed;inset:0;margin:auto;padding:28px 18px;width:min(82vw,300px);
        height:fit-content;border:0;border-radius:22px;background:var(--progress-bg);
        box-shadow:0 14px 48px #0c234d38;color:var(--progress-text);
        font:inherit;text-align:center;word-break:keep-all;touch-action:none;outline:none;
      }
      dialog.bank-progress::backdrop {background:rgb(10 28 59 / 52%);touch-action:none}
      .bank-progress [role=status] {font-size:17px;font-weight:800;line-height:1.55}
      .bank-progress .bank-progress-ring {
        width:34px;height:34px;border:4px solid var(--progress-track);border-top-color:var(--progress-blue);
        border-radius:50%;animation:bank-progress-spin .8s linear infinite;
      }
      @keyframes bank-progress-spin {to {transform:rotate(360deg)}}
      @media (prefers-reduced-motion:reduce) {.bank-progress .bank-progress-ring {animation:none}}
    </style>
    <div class="bank-progress-ring" aria-hidden="true"></div>
    <div id="bank-progress-label" role="status" aria-live="polite"></div>`;
  document.body.append(dialog);
  return dialog;
}

export function beginProgress(label) {
  const key = Symbol();
  if (!modal) modal = createModal();
  pending.set(key,label);
  modal.lastElementChild.textContent = label;
  if (!modal.open) modal.showModal();
  return () => {
    if (!pending.delete(key)) return;
    if (pending.size) {
      modal.lastElementChild.textContent = Array.from(pending.values()).pop();
      return;
    }
    modal.close();
    modal.remove();
    modal = null;
  };
}

export async function withProgress(label, action) {
  const finish = beginProgress(label);
  try { return await action(); }
  finally { finish(); }
}
