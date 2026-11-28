import type { StatementLine } from "../../../../../packages/contracts/src/accounting";
import type { Locale } from "../../projectData";
import { Badge } from "../../ui";
import {
  statementLineMoney,
  statementLineStatus,
  statementLineVatRate,
} from "../billing/account-statement";

export function AccountStatementLines({
  lines,
  locale,
}: {
  lines: StatementLine[];
  locale: Locale;
}) {
  const ru = locale === "ru";
  return (
    <ul className="account-statement-lines">
      {lines.map((line, index) => (
        <li key={line.externalId ?? `${index}-${line.service}`}>
          <div className="account-statement-line-heading">
            <h4>{line.service}</h4>
            <strong>
              {statementLineMoney(line.amount, line.currency, locale)}
            </strong>
          </div>
          <dl className="account-statement-line-facts">
            <div>
              <dt>{ru ? "Статус в учёте" : "Accounting status"}</dt>
              <dd>
                <Badge tone="neutral">
                  {statementLineStatus(line.status, locale)}
                </Badge>
              </dd>
            </div>
            {line.vatRate != null && (
              <div>
                <dt>{ru ? "Ставка НДС" : "VAT rate"}</dt>
                <dd>{statementLineVatRate(line.vatRate, locale)}</dd>
              </div>
            )}
            {line.vatAmount != null && (
              <div>
                <dt>{ru ? "НДС" : "VAT"}</dt>
                <dd className="account-statement-line-money">
                  {statementLineMoney(line.vatAmount, line.currency, locale)}
                </dd>
              </div>
            )}
            {line.vatRate == null && line.vatAmount == null && (
              <div>
                <dt>{ru ? "НДС" : "VAT"}</dt>
                <dd>{ru ? "Не передан" : "Not provided"}</dd>
              </div>
            )}
          </dl>
        </li>
      ))}
    </ul>
  );
}
