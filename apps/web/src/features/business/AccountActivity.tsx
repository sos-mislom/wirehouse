import type { PersonalAccount } from "../../../../../packages/contracts/src/accounting";
import type { ReadingSubmission } from "../../../../../packages/contracts/src/business-workflows";
import {
  meterMeasurementLabel,
  type MeterMeasurementUnit,
} from "../../../../../packages/contracts/src/meter-measurements";
import { useWorkspace } from "../../app/WorkspaceContext";
import type { Ticket } from "../../shared/types";
import { Button } from "../../ui";
import { Feedback, Register, useResource } from "./shared";

type Readings = {
  meters: {
    id: string;
    name: string;
    measurementUnit?: MeterMeasurementUnit | null;
  }[];
  submissions: ReadingSubmission[];
};

export function AccountActivity({
  account,
  onNavigate,
}: {
  account: PersonalAccount;
  onNavigate: () => void;
}) {
  const { session, t, locale, openTicketDetail, setReadingNotification } =
    useWorkspace();
  const tickets = useResource<{ items: Ticket[] }>(
    session.token,
    "/api/tickets",
    { items: [] },
  );
  const readings = useResource<Readings>(session.token, "/api/readings", {
    meters: [],
    submissions: [],
  });
  const linked = tickets.data.items.filter(
    (ticket) => ticket.personalAccountId === account.id,
  );
  // Only explicitly unassigned work belongs to the room. An absent account
  // field can mean restricted access on a current server or an older server.
  const room = tickets.data.items.filter(
    (ticket) =>
      ticket.personalAccountId === null &&
      account.unitId &&
      ticket.unitId === account.unitId &&
      (!ticket.leaseId || ticket.leaseId === account.leaseId),
  );
  const ticketColumns = [
    {
      key: "number",
      label: "Заявка",
      render: (row: Ticket) => (
        <Button
          variant="text"
          onClick={() => {
            onNavigate();
            openTicketDetail(row.id);
          }}
        >
          {row.number} · {row.title}
        </Button>
      ),
    },
    {
      key: "status",
      label: "Статус",
      render: (row: Ticket) =>
        t.ticketStatuses[row.status as keyof typeof t.ticketStatuses],
    },
  ];
  const meterById = new Map(readings.data.meters.map((m) => [m.id, m]));
  return (
    <div className="business-stack">
      <Feedback error={tickets.error || readings.error} />
      <Register
        title="Заявки по лицевому счёту"
        rows={linked}
        loading={tickets.loading}
        searchable={false}
        searchText={(row) => row.title}
        columns={ticketColumns}
        empty="Заявок по этому счёту пока нет."
      />
      {room.length > 0 && (
        <Register
          title="Заявки помещения без привязки к ЛС"
          rows={room}
          searchable={false}
          searchText={(row) => row.title}
          columns={ticketColumns}
        />
      )}
      <Register
        title="Показания по лицевому счёту"
        rows={readings.data.submissions.filter(
          (s) => s.accountId === account.id,
        )}
        loading={readings.loading}
        searchable={false}
        searchText={(row) => row.id}
        empty="Показаний по этому счёту пока нет."
        columns={[
          {
            key: "meter",
            label: "Прибор",
            render: (row) => (
              <Button
                variant="text"
                onClick={() => {
                  onNavigate();
                  setReadingNotification({
                    id: row.id,
                    requestId: crypto.randomUUID(),
                  });
                }}
              >
                {meterById.get(row.meterId)?.name ?? "Показание"}
              </Button>
            ),
          },
          {
            key: "value",
            label: "Показание",
            render: (row) =>
              `${row.value.toLocaleString(locale)} ${meterMeasurementLabel(meterById.get(row.meterId)?.measurementUnit)}`,
          },
          {
            key: "date",
            label: "Подано",
            render: (row) => new Date(row.createdAt).toLocaleDateString(locale),
          },
        ]}
      />
    </div>
  );
}
