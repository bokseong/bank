// A single repository filename, never a URL or a relative path.
export function bannerPath(name) {
  return typeof name==='string' && !name.includes('..') &&
    /^[\p{L}\p{N}_-][\p{L}\p{N} ._()-]{0,119}\.(?:png|jpe?g|webp)$/iu.test(name)
    ? 'posters/'+encodeURIComponent(name) : '';
}
