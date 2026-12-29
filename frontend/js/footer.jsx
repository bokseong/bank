const base = import.meta.env.BASE_URL;

export default function SiteFooter() {
  return (
    <footer className="site-footer">
      <p>© 2026. 순천 복성고 학생회 &amp; 축제 준비 위원회 | All rights reserved.</p>
      <p>
        Designed by{" "}
        <a
          className="designer-link"
          href="https://github.com/jw-astro09/"
          target="_blank"
          rel="noreferrer"
        >
          jw-astro09
        </a>
        , &nbsp;
        <a
          className="designer-link"
          href="https://github.com/kimdduramy"
          target="_blank"
          rel="noreferrer"
        >
          kimdduramy
        </a>
      </p>
      <a className="about-button" href={`${base}about.html`}>
        이 사이트에 대해 알아보기
      </a>
    </footer>
  );
}
