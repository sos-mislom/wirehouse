import { OperationsData, date } from "./shared";
import "../tenants/personal-mobile.css";

const rub = (value: number) =>
  new Intl.NumberFormat("ru-RU", {
    style: "currency",
    currency: "RUB",
    maximumFractionDigits: Number.isInteger(value) ? 0 : 2,
  }).format(value);
/** "от 12 000 ₽", "1 500 ₽ / ч" or both; a zero part is not a price. */
const servicePrice = (base: number, hourly: number) =>
  [base > 0 ? `от ${rub(base)}` : "", hourly > 0 ? `${rub(hourly)} / ч` : ""]
    .filter(Boolean)
    .join(" · ") || "Стоимость по смете";
export function TenantServices({ data }: { data: OperationsData | null }) {
  if (!data) return null;
  const news = data.news.filter((item) => item.published);
  // The same service published for two buildings showed up twice.
  const services = data.services
    .filter((item) => item.active)
    .filter(
      (item, index, all) =>
        all.findIndex(
          (other) =>
            other.name === item.name &&
            other.paid === item.paid &&
            other.basePrice === item.basePrice &&
            other.hourlyRate === item.hourlyRate,
        ) === index,
    );
  return (
    <article className="personal-services">
      <h3>Объявления</h3>
      <div className="personal-news-list">
        {news.map((n) => (
          <article
            className={`notification-card notification-card--${n.tone}`}
            key={n.id}
          >
            <div className="notification-card-top">
              <span className="notification-dot" />
              <h4>{n.name}</h4>
            </div>
            <p className="preserve-lines">{n.content}</p>
            <small>{date(n.createdAt)}</small>
          </article>
        ))}
        {!news.length && (
          <p className="personal-empty">Новых объявлений пока нет</p>
        )}
      </div>
      <h3>Услуги</h3>
      <div className="personal-service-list">
        {services.map((s) => (
          <article key={s.id}>
            <h4>{s.name}</h4>
            <p>{s.description}</p>
            <small>
              {s.paid ? servicePrice(s.basePrice, s.hourlyRate) : "Бесплатно"}
            </small>
          </article>
        ))}
      </div>
      {!services.length && (
        <p className="personal-empty">
          Доступные услуги появятся после публикации управляющей компанией
        </p>
      )}
    </article>
  );
}
