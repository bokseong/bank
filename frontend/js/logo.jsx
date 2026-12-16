const base = import.meta.env.BASE_URL;

export default function SchoolLogo({ className = "school-logo" }) {
  return <img className={className} src={`${base}icons/app-icon-192.png`} width="32" height="32" decoding="async" alt="순천 복성고 로고" />;
}
